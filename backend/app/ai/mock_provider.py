import asyncio
import json
from collections.abc import AsyncIterator

from app.ai.emotion_parser import parse_emotion_stream
from app.ai.port import (
    AIStreamChunk,
    ChatMessage,
    PersonaConfig,
    ToolCallRequest,
    ToolSchema,
)


class MockAIProvider:
    """Zero-cost deterministic AI provider & explicit dev/test mode with scripted tool support."""

    provider_id = "mock"

    async def check_available(self) -> bool:
        return True

    async def list_models(self) -> list[str]:
        return ["mock-holo-v1"]

    def _pick_tool_calls(
        self,
        messages: list[ChatMessage],
        tools: list[ToolSchema] | None,
    ) -> tuple[ToolCallRequest, ...]:
        if not tools:
            return ()
        available = {t.name for t in tools}

        # Only trigger a mock tool call immediately after a user prompt (avoid infinite loops)
        if not messages or messages[-1].role != "user":
            return ()

        lowered = messages[-1].content.strip().lower()
        if (
            "get_current_datetime" in available
            and any(k in lowered for k in ("what time", "current time", "today's date"))
        ):
            return (ToolCallRequest(call_id="call_0", name="get_current_datetime", arguments={}),)

        if "get_system_status" in available and "system status" in lowered:
            return (ToolCallRequest(call_id="call_0", name="get_system_status", arguments={}),)

        if (
            "create_session_note_action" in available
            and any(k in lowered for k in ("save note", "pin note", "create note"))
        ):
            return (
                ToolCallRequest(
                    call_id="call_0",
                    name="create_session_note_action",
                    arguments={"note": messages[-1].content.strip()},
                ),
            )
        return ()

    def _pick_scripted_reply(self, messages: list[ChatMessage], persona: PersonaConfig) -> str:
        # Handle tool execution / denial results cleanly when looping back
        if messages and messages[-1].role == "tool":
            try:
                parsed = json.loads(messages[-1].content)
            except ValueError:
                parsed = {"raw": messages[-1].content}

            if isinstance(parsed, dict) and parsed.get("denied"):
                return "[emotion:relaxed|0.72] Understood, I have cancelled that action for you."
            if isinstance(parsed, dict) and parsed.get("clarification_needed"):
                missing = parsed.get("missing_fields") or []
                detail = (
                    ", ".join(str(f) for f in missing) if isinstance(missing, list) else "details"
                )
                return (
                    f"[emotion:relaxed|0.74] Could you clarify what {detail or 'details'} "
                    "you would like me to use?"
                )
            if isinstance(parsed, dict) and parsed.get("loop_prevented"):
                return (
                    "[emotion:relaxed|0.70] I stopped retrying that identical tool step "
                    "automatically. Let me know how you would like to proceed."
                )
            if isinstance(parsed, dict) and parsed.get("uncertain"):
                return (
                    "[emotion:sad|0.65] That operation's status is uncertain after an "
                    "interruption, so I did not retry it automatically."
                )
            if isinstance(parsed, dict) and "formatted_time" in parsed:
                return f"[emotion:happy|0.82] The current local time is {parsed['formatted_time']}."
            if isinstance(parsed, dict) and "note" in parsed:
                return f"[emotion:happy|0.85] I have saved your session note: {parsed['note']}."
            return f"[emotion:relaxed|0.76] Here is what I found: {messages[-1].content}"

        user_prompt = next(
            (m.content for m in reversed(messages) if m.role == "user" and m.content.strip()),
            "hello",
        )
        text = user_prompt.strip().lower()
        if any(word in text for word in ("hello", "hi", "hey", "morning", "evening")):
            return (
                "[emotion:happy|0.85] Hello! I am HOLO, your holographic companion. "
                "All systems are online and ready to assist you today."
            )
        if any(word in text for word in ("wow", "amazing", "awesome", "great", "60 fps")):
            return (
                "[emotion:surprised|0.88] Whoa, that sounds incredible! "
                "I love seeing our holographic interface running smoothly."
            )
        if any(word in text for word in ("sorry", "error", "problem", "broken", "sad", "tired")):
            return (
                "[emotion:sad|0.72] I am sorry things ran into trouble. "
                "Tell me what happened and we will work through it together."
            )
        if any(word in text for word in ("angry", "annoyed", "frustrated")):
            return (
                "[emotion:angry|0.65] That does sound frustrating! "
                "Let us track down the issue step by step right now."
            )
        preview = user_prompt.strip() or "your message"
        return (
            f"[emotion:{persona.default_emotion}|0.78] "
            f"I heard you say {preview}. Everything in the LangGraph voice pipeline is responding."
        )

    async def stream_mock_reply(self, prompt: str) -> AsyncIterator[AIStreamChunk]:
        """Legacy Milestone 1 helper retained for compatibility."""
        reply = f"[HOLO MOCK] Received: {prompt}"
        for idx, word in enumerate(reply.split(" ")):
            prefix = "" if idx == 0 else " "
            yield AIStreamChunk(delta=f"{prefix}{word}", is_final=False, emotion="relaxed")
            await asyncio.sleep(0.03)
        yield AIStreamChunk(delta="", is_final=True, emotion="neutral")

    async def stream_completion(
        self,
        messages: list[ChatMessage],
        persona: PersonaConfig,
        cancel_event: asyncio.Event,
        model: str | None = None,
        tools: list[ToolSchema] | None = None,
    ) -> AsyncIterator[AIStreamChunk]:
        del model
        if cancel_event.is_set():
            return

        planned_calls = self._pick_tool_calls(messages, tools)
        if planned_calls:
            yield AIStreamChunk(
                delta="",
                is_final=True,
                emotion=persona.default_emotion,
                intensity=0.75,
                tool_calls=planned_calls,
            )
            return

        scripted = self._pick_scripted_reply(messages, persona)

        async def _raw_deltas() -> AsyncIterator[str]:
            words = scripted.split(" ")
            for idx, word in enumerate(words):
                if cancel_event.is_set():
                    break
                prefix = "" if idx == 0 else " "
                yield f"{prefix}{word}"
                await asyncio.sleep(0.025)

        async for chunk in parse_emotion_stream(
            _raw_deltas(),
            default_emotion=persona.default_emotion,
        ):
            if cancel_event.is_set():
                break
            yield chunk
