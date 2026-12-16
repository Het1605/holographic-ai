import asyncio
from collections.abc import AsyncIterator

import pytest

from app.ai.emotion_parser import parse_emotion_stream
from app.ai.mock_provider import MockAIProvider
from app.ai.ollama_provider import OllamaAIProvider
from app.ai.port import ChatMessage, PersonaConfig
from app.ai.registry import ModelUnavailableError, ProviderRegistry


async def _chunks_from_strings(parts: list[str]) -> AsyncIterator[str]:
    for part in parts:
        yield part


@pytest.mark.asyncio
async def test_emotion_stream_parser_emits_emotion_early_and_strips_tag() -> None:
    raw = _chunks_from_strings(["[emo", "tion:happy|0.90]", " Hello ", "world!"])
    chunks = [c async for c in parse_emotion_stream(raw, default_emotion="relaxed")]

    assert chunks[0].delta == ""
    assert chunks[0].emotion == "happy"
    assert chunks[0].intensity == pytest.approx(0.9)
    assert chunks[0].is_final is False

    full_text = "".join(c.delta for c in chunks)
    assert full_text == "Hello world!"
    assert chunks[-1].is_final is True
    assert chunks[-1].emotion == "happy"


@pytest.mark.asyncio
async def test_emotion_stream_parser_falls_back_when_no_tag_present() -> None:
    raw = _chunks_from_strings(["Whoa, ", "that holographic beam ", "is amazing!"])
    chunks = [c async for c in parse_emotion_stream(raw, default_emotion="neutral")]

    assert chunks[0].emotion == "surprised"
    assert "".join(c.delta for c in chunks) == "Whoa, that holographic beam is amazing!"
    assert chunks[-1].is_final is True


@pytest.mark.asyncio
async def test_mock_provider_streams_and_respects_cancel_event() -> None:
    provider = MockAIProvider()
    persona = PersonaConfig()
    cancel_event = asyncio.Event()

    received: list[str] = []
    seen_emotions: set[str] = set()
    async for chunk in provider.stream_completion(
        [ChatMessage(role="user", content="Hello Holo!")],
        persona,
        cancel_event,
    ):
        seen_emotions.add(chunk.emotion)
        if chunk.delta:
            received.append(chunk.delta)
            if len(received) >= 3:
                cancel_event.set()

    assert "happy" in seen_emotions
    assert 3 <= len(received) <= 4
    full = "".join(received)
    assert "[emotion:" not in full


@pytest.mark.asyncio
async def test_provider_registry_raises_when_ollama_offline_unless_mock_requested() -> None:
    registry = ProviderRegistry()
    registry.ollama = OllamaAIProvider(base_url="http://127.0.0.1:19999")
    registry.configure_active("ollama")

    with pytest.raises(ModelUnavailableError):
        await registry.resolve_provider()

    resolved_mock = await registry.resolve_provider("mock")
    assert resolved_mock.provider.provider_id == "mock"
    assert resolved_mock.used_fallback is False
    assert "mock" in registry.list_provider_ids()
    assert "openai" in registry.list_provider_ids()

    openai_stub = registry.get_provider("openai")
    assert openai_stub is not None
    assert await openai_stub.check_available() is False


@pytest.mark.asyncio
async def test_emotion_stream_parser_strips_midstream_emotion_tags_and_keeps_normal_brackets() -> (
    None
):
    raw = _chunks_from_strings(
        [
            "I am so sorry I confused you earlier! ",
            "[emo",
            "tion:sad|0.60]",
            " Let me explain ",
            "[note: ordinary brackets stay].",
        ]
    )
    chunks = [c async for c in parse_emotion_stream(raw, default_emotion="relaxed")]
    full_text = "".join(c.delta for c in chunks)
    assert "[emotion:" not in full_text
    assert (
        full_text
        == "I am so sorry I confused you earlier! Let me explain [note: ordinary brackets stay]."
    )
    assert any(c.emotion == "sad" and c.intensity == pytest.approx(0.6) for c in chunks)


@pytest.mark.asyncio
async def test_emotion_stream_parser_strips_emojis_and_markdown_symbols() -> None:
    raw = _chunks_from_strings(
        [
            "[emotion:happy|0.90] I love **pizza** ",
            "🍕",
            "✨! ",
            "Want some _today_ `now` 🌟?",
        ]
    )
    chunks = [c async for c in parse_emotion_stream(raw, default_emotion="relaxed")]
    full_text = "".join(c.delta for c in chunks).strip()
    assert "🍕" not in full_text
    assert "✨" not in full_text
    assert "🌟" not in full_text
    assert "*" not in full_text
    assert "_" not in full_text
    assert "`" not in full_text
    assert full_text == "I love pizza ! Want some today now ?" or "I love pizza" in full_text
    assert full_text.replace(" !", "!").replace(" ?", "?") == "I love pizza! Want some today now?"
