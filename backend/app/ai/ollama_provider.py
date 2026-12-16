import asyncio
import json
import time
from collections.abc import AsyncIterator
from contextlib import suppress

import httpx

from app.ai.emotion_parser import parse_emotion_stream
from app.ai.port import (
    AIStreamChunk,
    ChatMessage,
    PersonaConfig,
    ToolCallRequest,
    ToolSchema,
)


class OllamaAIProvider:
    """
    Local LLM adapter backed by Ollama's `/api/chat` NDJSON streaming endpoint.
    Optimized for 16 GB Apple Silicon (bounded `num_ctx`, `think=False`, immediate stream abort).
    Supports native Ollama `tools` and `tool_calls` without LangChain model wrappers.
    """

    provider_id = "ollama"

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:11434",
        default_model: str = "qwen3.5:latest",
        num_ctx: int = 4096,
        keep_alive: str = "10m",
        think: bool = False,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.default_model = default_model
        self.num_ctx = num_ctx
        self.keep_alive = keep_alive
        self.think = think
        self._warmup_lock = asyncio.Lock()
        self._last_warmed_key: tuple[str, str, tuple[str, ...]] | None = None
        self._last_warmed_at: float = 0.0

    async def check_available(self) -> bool:
        try:
            async with httpx.AsyncClient(base_url=self.base_url, timeout=1.5) as client:
                resp = await client.get("/api/tags")
                return resp.status_code == 200
        except httpx.HTTPError:
            return False

    async def list_models(self) -> list[str]:
        try:
            async with httpx.AsyncClient(base_url=self.base_url, timeout=2.0) as client:
                resp = await client.get("/api/tags")
                if resp.status_code != 200:
                    return []
                payload = resp.json()
        except (httpx.HTTPError, ValueError):
            return []

        raw_models = payload.get("models", [])
        if not isinstance(raw_models, list):
            return []
        return [
            str(item["name"])
            for item in raw_models
            if isinstance(item, dict) and isinstance(item.get("name"), str)
        ]

    async def warmup(
        self,
        model: str | None = None,
        *,
        system_prompt: str | None = None,
        tools: list[ToolSchema] | None = None,
        cooldown_seconds: float = 120.0,
    ) -> bool:
        """
        Pre-load model weights cleanly and optionally pre-warm the `/api/chat` KV prefix
        (with `num_predict=1` and cooldown deduplication so reconnects do not spam Ollama).
        """
        target_model = model or self.default_model
        tool_names = tuple(t.name for t in (tools or []))
        warm_key = (target_model, system_prompt or "", tool_names)

        if self._warmup_lock.locked():
            return False

        async with self._warmup_lock:
            now = time.monotonic()
            if (
                self._last_warmed_key == warm_key
                and (now - self._last_warmed_at) < cooldown_seconds
            ):
                return True

            timeout = httpx.Timeout(connect=2.0, read=15.0, write=5.0, pool=2.0)
            try:
                async with httpx.AsyncClient(base_url=self.base_url, timeout=timeout) as client:
                    if system_prompt is not None or tools:
                        payload: dict[str, object] = {
                            "model": target_model,
                            "messages": [{"role": "system", "content": system_prompt or ""}],
                            "stream": False,
                            "think": self.think,
                            "keep_alive": self.keep_alive,
                            "options": {"num_ctx": self.num_ctx, "num_predict": 1},
                        }
                        serialized_tools = self._serialize_tools(tools)
                        if serialized_tools:
                            payload["tools"] = serialized_tools
                        resp = await client.post("/api/chat", json=payload)
                    else:
                        resp = await client.post(
                            "/api/generate",
                            json={
                                "model": target_model,
                                "prompt": "",
                                "stream": False,
                                "keep_alive": self.keep_alive,
                                "options": {"num_ctx": self.num_ctx},
                            },
                        )
                    if resp.status_code == 200:
                        self._last_warmed_key = warm_key
                        self._last_warmed_at = time.monotonic()
                        return True
                    return False
            except httpx.HTTPError:
                return False

    def _serialize_message(self, msg: ChatMessage) -> dict[str, object]:
        item: dict[str, object] = {"role": msg.role, "content": msg.content}
        if msg.role == "tool" and msg.tool_name:
            item["tool_name"] = msg.tool_name
        if msg.role == "assistant" and msg.tool_calls:
            item["tool_calls"] = [
                {
                    "id": tc.call_id,
                    "function": {"name": tc.name, "arguments": tc.arguments},
                }
                for tc in msg.tool_calls
            ]
        return item

    @staticmethod
    def _compact_serialized_message(item: dict[str, object], max_chars: int) -> dict[str, object]:
        content = item.get("content")
        if isinstance(content, str) and len(content) > max_chars:
            if item.get("role") == "tool":
                compact_json = json.dumps(
                    {
                        "compacted": True,
                        "summary": content[: max(64, max_chars - 48)] + "...",
                    },
                    ensure_ascii=False,
                    separators=(",", ":"),
                )
                return {**item, "content": compact_json}
            return {**item, "content": content[: max(64, max_chars - 16)] + "... [truncated]"}
        return item

    def _build_messages(
        self,
        messages: list[ChatMessage],
        persona: PersonaConfig,
    ) -> list[dict[str, object]]:
        filtered = [
            self._serialize_message(m)
            for m in messages
            if m.role != "system" and (m.content.strip() or m.tool_calls)
        ]

        limit = persona.max_history_messages
        last_user_idx: int | None = None
        if limit <= 0:
            bounded: list[dict[str, object]] = []
        else:
            # Preserve the active user prompt and its multi-hop tool chain atomically.
            last_user_idx = next(
                (
                    idx
                    for idx in range(len(filtered) - 1, -1, -1)
                    if filtered[idx]["role"] == "user"
                ),
                None,
            )
            if last_user_idx is not None:
                prior = filtered[:last_user_idx]
                active_turn = filtered[last_user_idx:]
                prior_budget = max(0, limit - len(active_turn))
                trimmed_prior = prior[-prior_budget:] if prior_budget > 0 else []
                while trimmed_prior and trimmed_prior[0].get("role") == "tool":
                    trimmed_prior.pop(0)
                bounded = [*trimmed_prior, *active_turn]
            else:
                bounded = filtered[-limit:]
                while bounded and bounded[0].get("role") == "tool":
                    bounded.pop(0)

        # Keep prompt safely compact inside 4096-token local context windows.
        compacted = [
            self._compact_serialized_message(
                msg,
                900 if msg.get("role") == "tool" else 1600,
            )
            for msg in bounded
        ]
        soft_char_budget = 10_500
        while (
            len(compacted) > 2
            and sum(len(str(m.get("content", ""))) for m in compacted) > soft_char_budget
            and compacted[0].get("role") != "user"
        ):
            compacted.pop(0)
        while (
            len(compacted) > 2
            and sum(len(str(m.get("content", ""))) for m in compacted) > soft_char_budget
        ):
            if last_user_idx is not None and compacted[0] == filtered[last_user_idx]:
                break
            compacted.pop(0)
            while compacted and compacted[0].get("role") == "tool":
                compacted.pop(0)

        return [{"role": "system", "content": persona.system_prompt}, *compacted]

    def _serialize_tools(self, tools: list[ToolSchema] | None) -> list[dict[str, object]] | None:
        if not tools:
            return None
        return [
            {
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.parameters,
                },
            }
            for t in tools
        ]

    @staticmethod
    def _parse_tool_calls(raw_calls: object) -> list[ToolCallRequest]:
        if not isinstance(raw_calls, list):
            return []
        parsed: list[ToolCallRequest] = []
        for idx, item in enumerate(raw_calls):
            if not isinstance(item, dict):
                continue
            fn = item.get("function")
            if not isinstance(fn, dict):
                continue
            name = str(fn.get("name", "")).strip()
            if not name:
                continue
            raw_args = fn.get("arguments")
            if isinstance(raw_args, str):
                try:
                    decoded = json.loads(raw_args)
                    args = decoded if isinstance(decoded, dict) else {}
                except ValueError:
                    args = {}
            elif isinstance(raw_args, dict):
                args = raw_args
            else:
                args = {}
            raw_id = str(item.get("id") or f"call_{idx}")
            parsed.append(ToolCallRequest(call_id=raw_id, name=name, arguments=args))
        return parsed

    async def stream_completion(
        self,
        messages: list[ChatMessage],
        persona: PersonaConfig,
        cancel_event: asyncio.Event,
        model: str | None = None,
        tools: list[ToolSchema] | None = None,
    ) -> AsyncIterator[AIStreamChunk]:
        target_model = model or self.default_model
        payload: dict[str, object] = {
            "model": target_model,
            "messages": self._build_messages(messages, persona),
            "stream": True,
            "think": self.think,
            "keep_alive": self.keep_alive,
            "options": {
                "num_ctx": self.num_ctx,
                "temperature": persona.temperature,
            },
        }
        serialized_tools = self._serialize_tools(tools)
        if serialized_tools:
            payload["tools"] = serialized_tools

        captured_tool_calls: list[ToolCallRequest] = []

        async def _raw_deltas() -> AsyncIterator[str]:
            timeout = httpx.Timeout(connect=3.0, read=60.0, write=10.0, pool=5.0)
            async with (
                httpx.AsyncClient(base_url=self.base_url, timeout=timeout) as client,
                client.stream("POST", "/api/chat", json=payload) as resp,
            ):
                if resp.status_code >= 400:
                    raw_body = (await resp.aread()).decode("utf-8", errors="replace").strip()
                    detail = raw_body
                    try:
                        parsed = json.loads(raw_body)
                        if isinstance(parsed, dict) and parsed.get("error"):
                            detail = str(parsed["error"])
                    except ValueError:
                        pass
                    raise RuntimeError(
                        f"Ollama model error ({target_model}, HTTP {resp.status_code}): {detail}"
                    )

                lines_iter = resp.aiter_lines().__aiter__()
                cancel_task = asyncio.create_task(cancel_event.wait())
                try:
                    while not cancel_event.is_set():
                        next_line_task = asyncio.create_task(anext(lines_iter))
                        done, _ = await asyncio.wait(
                            {next_line_task, cancel_task},
                            return_when=asyncio.FIRST_COMPLETED,
                        )

                        if cancel_task in done:
                            next_line_task.cancel()
                            with suppress(asyncio.CancelledError, StopAsyncIteration):
                                await next_line_task
                            break

                        try:
                            line = await next_line_task
                        except StopAsyncIteration:
                            break

                        if not line:
                            continue

                        chunk_obj = json.loads(line)
                        if isinstance(chunk_obj, dict) and chunk_obj.get("error"):
                            raise RuntimeError(f"Ollama stream error: {chunk_obj['error']}")

                        message = chunk_obj.get("message")
                        if isinstance(message, dict):
                            found_calls = self._parse_tool_calls(message.get("tool_calls"))
                            if found_calls:
                                captured_tool_calls.extend(found_calls)
                            content = message.get("content")
                            if (
                                isinstance(content, str)
                                and content
                                and not captured_tool_calls
                            ):
                                yield content

                        if chunk_obj.get("done") is True:
                            break
                finally:
                    cancel_task.cancel()
                    with suppress(asyncio.CancelledError):
                        await cancel_task

        async for chunk in parse_emotion_stream(
            _raw_deltas(),
            default_emotion=persona.default_emotion,
        ):
            if cancel_event.is_set():
                break
            if chunk.is_final and captured_tool_calls:
                yield AIStreamChunk(
                    delta="",
                    is_final=True,
                    emotion=chunk.emotion,
                    intensity=chunk.intensity,
                    tool_calls=tuple(captured_tool_calls),
                )
            elif not (captured_tool_calls and not chunk.delta):
                yield chunk
