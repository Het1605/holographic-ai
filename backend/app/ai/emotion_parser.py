import re
from collections.abc import AsyncIterator

from app.ai.port import AVATAR_EMOTIONS, AIStreamChunk

EMOTION_TAG_RE = re.compile(
    r"^\s*\[emotion\s*:\s*([a-zA-Z]+)(?:\s*\|\s*([0-9]*\.?[0-9]+))?\s*\]\s*",
    re.IGNORECASE,
)
INLINE_EMOTION_TAG_RE = re.compile(
    r"([ \t]*)\[emotion\s*:\s*([a-zA-Z]+)(?:\s*\|\s*([0-9]*\.?[0-9]+))?\s*\]([ \t]*)",
    re.IGNORECASE,
)
EMOJI_AND_SYMBOL_RE = re.compile(
    "["
    "\U0001F1E0-\U0001F1FF"  # flags
    "\U0001F300-\U0001F5FF"  # pictographs & symbols
    "\U0001F600-\U0001F64F"  # emoticons
    "\U0001F680-\U0001F6FF"  # transport & map symbols
    "\U0001F700-\U0001F77F"
    "\U0001F780-\U0001F7FF"
    "\U0001F800-\U0001F8FF"
    "\U0001F900-\U0001F9FF"  # supplemental pictographs
    "\U0001FA00-\U0001FAFF"  # extended pictographs
    "\u2190-\u21FF"          # arrows
    "\u2300-\u23FF"          # technical symbols
    "\u25A0-\u25FF"          # geometric bullets
    "\u2600-\u26FF"          # misc symbols
    "\u2700-\u27BF"          # dingbats
    "\u2B00-\u2BFF"          # stars & misc arrows
    "\uFE00-\uFE0F"          # variation selectors
    "\u200D\u20E3\u2022"     # ZWJ, keycap, bullet
    "]+",
    flags=re.UNICODE,
)
MARKDOWN_SYMBOL_RE = re.compile(r"[*`#~^]+|(?<!\w)_+|_+(?!\w)")
_EMOTION_PREFIX = "[emotion:"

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


def sanitize_spoken_text(text: str) -> str:
    """Strip emojis, pictographs, and markdown symbols while preserving natural speech words."""
    if not text:
        return ""
    stripped = EMOJI_AND_SYMBOL_RE.sub("", text)
    stripped = MARKDOWN_SYMBOL_RE.sub("", stripped)
    if stripped != text:
        stripped = re.sub(r"[ \t]{2,}", " ", stripped)
        stripped = re.sub(r" +([,.;!?])", r"\1", stripped)
    return stripped


def _strip_inline_emotion_tags(
    text: str,
    default_emotion: str,
    cur_emotion: str,
    cur_intensity: float,
) -> tuple[str, str, float]:
    """Strip any `[emotion:...]` tags anywhere in text while updating emotion state."""
    next_emotion = cur_emotion
    next_intensity = cur_intensity

    def _replace(match: re.Match[str]) -> str:
        nonlocal next_emotion, next_intensity
        next_emotion = normalize_emotion(match.group(2), default_emotion)
        if match.group(3) is not None:
            try:
                next_intensity = clamp_intensity(float(match.group(3)))
            except ValueError:
                next_intensity = 0.8
        else:
            next_intensity = 0.8

        start, end = match.span()
        had_space = bool(match.group(1) or match.group(4))
        if start > 0 and had_space and end < len(text) and text[end] not in ".,!?;:\n":
            return " "
        return ""

    cleaned = INLINE_EMOTION_TAG_RE.sub(_replace, text)
    return cleaned, next_emotion, next_intensity


def _split_potential_emotion_tail(text: str) -> tuple[str, str]:
    """
    Hold back only a partial `[emotion:...` suffix across stream chunks so
    mid-response emotion tags never leak into streamed tokens.
    """
    bracket_idx = text.rfind("[")
    if bracket_idx == -1:
        return text, ""
    tail = text[bracket_idx:]
    if "]" in tail or len(tail) >= 44:
        return text, ""
    lowered = tail.lower()
    if _EMOTION_PREFIX.startswith(lowered) or lowered.startswith(_EMOTION_PREFIX):
        return text[:bracket_idx], tail
    return text, ""


async def parse_emotion_stream(
    raw_deltas: AsyncIterator[str],
    default_emotion: str = "relaxed",
) -> AsyncIterator[AIStreamChunk]:
    """
    Extract leading and mid-stream `[emotion:NAME|INTENSITY]` metadata during token
    streaming, emit updated emotion cues, and strip all tags before passing clean
    spoken text downstream.
    """
    resolved = False
    prefix_buffer = ""
    inline_buffer = ""
    active_emotion = normalize_emotion(default_emotion, "neutral")
    active_intensity = 0.75
    need_leading_trim = False
    last_emitted_ends_space = False
    pending_space_dedupe = False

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
            remainder, active_emotion, active_intensity = _strip_inline_emotion_tags(
                remainder, default_emotion, active_emotion, active_intensity
            )
            remainder = sanitize_spoken_text(remainder)
            need_leading_trim = remainder == ""
            return remainder
        fallback_emotion, fallback_intensity = infer_fallback_emotion(raw, default_emotion)
        active_emotion = fallback_emotion
        active_intensity = fallback_intensity
        trimmed = raw.lstrip()
        trimmed, active_emotion, active_intensity = _strip_inline_emotion_tags(
            trimmed, default_emotion, active_emotion, active_intensity
        )
        trimmed = sanitize_spoken_text(trimmed)
        need_leading_trim = trimmed == ""
        return trimmed

    def build_resolved_chunks(raw: str) -> list[AIStreamChunk]:
        nonlocal inline_buffer, last_emitted_ends_space
        clean_text = resolve_prefix(raw)
        safe_text, tail = _split_potential_emotion_tail(clean_text)
        inline_buffer = tail
        out = [
            AIStreamChunk(
                delta="",
                is_final=False,
                emotion=active_emotion,
                intensity=active_intensity,
            )
        ]
        if safe_text:
            last_emitted_ends_space = safe_text.endswith((" ", "\t", "\n"))
            out.append(
                AIStreamChunk(
                    delta=safe_text,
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
            work = f"{inline_buffer}{delta}"
            inline_buffer = ""
            if need_leading_trim:
                work = work.lstrip()
                if not work:
                    continue
                need_leading_trim = False

            prev_emotion, prev_intensity = active_emotion, active_intensity
            had_inline_tag = bool(INLINE_EMOTION_TAG_RE.search(work))
            cleaned, active_emotion, active_intensity = _strip_inline_emotion_tags(
                work, default_emotion, active_emotion, active_intensity
            )
            emit_text, inline_buffer = _split_potential_emotion_tail(cleaned)
            had_removed_symbol = bool(
                EMOJI_AND_SYMBOL_RE.search(emit_text) or MARKDOWN_SYMBOL_RE.search(emit_text)
            )
            emit_text = sanitize_spoken_text(emit_text)
            if (active_emotion, active_intensity) != (prev_emotion, prev_intensity):
                yield AIStreamChunk(
                    delta="",
                    is_final=False,
                    emotion=active_emotion,
                    intensity=active_intensity,
                )
            if (had_inline_tag or had_removed_symbol) and not emit_text.strip():
                pending_space_dedupe = True
                continue
            if emit_text:
                if (pending_space_dedupe or had_inline_tag) and last_emitted_ends_space:
                    emit_text = emit_text.lstrip(" ")
                pending_space_dedupe = False
                if emit_text:
                    last_emitted_ends_space = emit_text.endswith((" ", "\t", "\n"))
                    yield AIStreamChunk(
                        delta=emit_text,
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

    if inline_buffer:
        cleaned_tail, active_emotion, active_intensity = _strip_inline_emotion_tags(
            inline_buffer, default_emotion, active_emotion, active_intensity
        )
        cleaned_tail = sanitize_spoken_text(cleaned_tail)
        # Drop incomplete `[emotion:...` fragment if stream truncated mid-tag
        lowered_tail = cleaned_tail.strip().lower()
        if lowered_tail and not (
            _EMOTION_PREFIX.startswith(lowered_tail)
            or lowered_tail.startswith(_EMOTION_PREFIX)
        ):
            yield AIStreamChunk(
                delta=cleaned_tail,
                is_final=False,
                emotion=active_emotion,
                intensity=active_intensity,
            )

    yield AIStreamChunk(
        delta="",
        is_final=True,
        emotion=active_emotion,
        intensity=active_intensity,
    )
