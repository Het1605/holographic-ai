import re
from collections.abc import AsyncIterator

from app.ai.port import AVATAR_EMOTIONS, AIStreamChunk

EMOTION_TAG_RE = re.compile(
    r"^\s*\[emotion\s*:\s*([a-zA-Z]+)(?:\s*\|\s*([0-9]*\.?[0-9]+))?\s*\]\s*",
    re.IGNORECASE,
)

EMOTION_ALIASES: dict[str, str] = {
    "joy": "happy",
    "excited": "happy",
    "cheerful": "happy",
    "calm": "relaxed",
    "friendly": "relaxed",
    "warm": "relaxed",
    "curious": "surprised",
    "amazed": "surprised",
    "sorry": "sad",
    "empathetic": "sad",
    "frustrated": "angry",
    "annoyed": "angry",
}


def normalize_emotion(raw_emotion: str, default: str = "neutral") -> str:
    """Map model emotion output onto valid M3 ExpressionController presets."""
    cleaned = raw_emotion.strip().lower()
    if cleaned in AVATAR_EMOTIONS:
        return cleaned
    if cleaned in EMOTION_ALIASES:
        return EMOTION_ALIASES[cleaned]
    return default if default in AVATAR_EMOTIONS else "neutral"


def clamp_intensity(value: float, default: float = 0.75) -> float:
    """Clamp facial expression intensity to a natural [0.1, 1.0] range."""
    if value != value:  # NaN guard
        return default
    if 1.0 < value <= 100.0:
        value = value / 100.0
    return min(1.0, max(0.1, value))


def infer_fallback_emotion(text: str, default: str = "relaxed") -> tuple[str, float]:
    """Lightweight heuristic used only if a model omits the leading [emotion:...] tag."""
    lowered = text.lower()
    if any(word in lowered for word in ("wow", "whoa", "incredible", "amazing", "surprising")):
        return ("surprised", 0.85)
    if any(word in lowered for word in ("sorry", "unfortunately", "apologize", "sadly", "tough")):
        return ("sad", 0.7)
    if any(
        word in lowered
        for word in ("glad", "happy", "wonderful", "awesome", "love", "hello", "hi!")
    ):
        return ("happy", 0.82)
    return (normalize_emotion(default, "neutral"), 0.72)


async def parse_emotion_stream(
    raw_deltas: AsyncIterator[str],
    default_emotion: str = "relaxed",
) -> AsyncIterator[AIStreamChunk]:
    """
    Extract leading `[emotion:NAME|INTENSITY]` metadata as soon as the prefix arrives
    during token streaming, emit an immediate emotion cue, and strip the tag before
    passing clean spoken text downstream.
    """
    resolved = False
    prefix_buffer = ""
    active_emotion = normalize_emotion(default_emotion, "neutral")
    active_intensity = 0.75
    need_leading_trim = False

    def resolve_prefix(raw: str) -> str:
        nonlocal active_emotion, active_intensity, need_leading_trim
        match = EMOTION_TAG_RE.match(raw)
        if match:
            active_emotion = normalize_emotion(match.group(1), default_emotion)
            if match.group(2) is not None:
                try:
                    active_intensity = clamp_intensity(float(match.group(2)))
                except ValueError:
                    active_intensity = 0.8
            else:
                active_intensity = 0.8
            remainder = raw[match.end() :]
            need_leading_trim = remainder == ""
            return remainder
        fallback_emotion, fallback_intensity = infer_fallback_emotion(raw, default_emotion)
        active_emotion = fallback_emotion
        active_intensity = fallback_intensity
        trimmed = raw.lstrip()
        need_leading_trim = trimmed == ""
        return trimmed

    def build_resolved_chunks(raw: str) -> list[AIStreamChunk]:
        clean_text = resolve_prefix(raw)
        out = [
            AIStreamChunk(
                delta="",
                is_final=False,
                emotion=active_emotion,
                intensity=active_intensity,
            )
        ]
        if clean_text:
            out.append(
                AIStreamChunk(
                    delta=clean_text,
                    is_final=False,
                    emotion=active_emotion,
                    intensity=active_intensity,
                )
            )
        return out

    async for delta in raw_deltas:
        if not delta:
            continue

        if resolved:
            out_delta = delta
            if need_leading_trim:
                out_delta = delta.lstrip()
                if not out_delta:
                    continue
                need_leading_trim = False
            yield AIStreamChunk(
                delta=out_delta,
                is_final=False,
                emotion=active_emotion,
                intensity=active_intensity,
            )
            continue

        prefix_buffer += delta
        stripped = prefix_buffer.lstrip()
        if not stripped:
            continue

        if not stripped.startswith("[") or "]" in stripped or len(stripped) >= 44:
            resolved = True
            for chunk in build_resolved_chunks(prefix_buffer):
                yield chunk
            prefix_buffer = ""

    if not resolved and prefix_buffer:
        for chunk in build_resolved_chunks(prefix_buffer):
            yield chunk

    yield AIStreamChunk(
        delta="",
        is_final=True,
        emotion=active_emotion,
        intensity=active_intensity,
    )
