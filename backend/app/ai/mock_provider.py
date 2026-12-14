import asyncio
from collections.abc import AsyncIterator

from app.ai.emotion_parser import parse_emotion_stream
from app.ai.port import AIStreamChunk, ChatMessage, PersonaConfig


class MockAIProvider:
    """Zero-cost deterministic AI provider & offline development fallback."""

    provider_id = "mock"

    async def check_available(self) -> bool:
        return True

    async def list_models(self) -> list[str]:
        return ["mock-holo-v1"]

    def _pick_scripted_reply(self, user_prompt: str, persona: PersonaConfig) -> str:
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
            f"I heard you say {preview}. Right now I am running in offline mock mode, "
            "and everything in the voice and expression pipeline is responding."
        )

    async def stream_mock_reply(self, prompt: str) -> AsyncIterator[AIStreamChunk]:
        """Legacy Milestone 1 helper retained until ws_session migrates in Step 3."""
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
    ) -> AsyncIterator[AIStreamChunk]:
        del model
        latest_user = next(
            (m.content for m in reversed(messages) if m.role == "user" and m.content.strip()),
            "hello",
        )
        scripted = self._pick_scripted_reply(latest_user, persona)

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
