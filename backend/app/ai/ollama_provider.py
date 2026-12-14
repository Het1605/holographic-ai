import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import suppress

import httpx

from app.ai.emotion_parser import parse_emotion_stream
from app.ai.port import AIStreamChunk, ChatMessage, PersonaConfig


class OllamaAIProvider:
    """
    Local LLM adapter backed by Ollama's `/api/chat` NDJSON streaming endpoint.
    Optimized for 16 GB Apple Silicon (bounded `num_ctx`, `think=False`, immediate stream abort).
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

    async def warmup(self, model: str | None = None) -> bool:
        """Load model weights into unified memory cleanly without generating tokens."""
        target_model = model or self.default_model
        try:
            async with httpx.AsyncClient(base_url=self.base_url, timeout=30.0) as client:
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
                return resp.status_code == 200
        except httpx.HTTPError:
            return False

    def _build_messages(
        self,
        messages: list[ChatMessage],
        persona: PersonaConfig,
    ) -> list[dict[str, str]]:
        history = [
            {"role": m.role, "content": m.content}
            for m in messages
            if m.role != "system" and m.content.strip()
        ]
        limit = persona.max_history_messages
        bounded = history[-limit:] if limit > 0 else []
        return [{"role": "system", "content": persona.system_prompt}, *bounded]

    async def stream_completion(
        self,
        messages: list[ChatMessage],
        persona: PersonaConfig,
        cancel_event: asyncio.Event,
        model: str | None = None,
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
                            content = message.get("content")
                            if isinstance(content, str) and content:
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
            yield chunk
