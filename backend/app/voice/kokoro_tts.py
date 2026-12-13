import asyncio
import io
import wave
from pathlib import Path

import numpy as np

from app.core.config import settings

VOICE_LABELS: dict[str, tuple[str, str]] = {
    "af_heart": ("Heart (US Female · Expressive)", "en-us"),
    "af_bella": ("Bella (US Female · Warm)", "en-us"),
    "af_sky": ("Sky (US Female · Bright)", "en-us"),
    "af_sarah": ("Sarah (US Female · Clear)", "en-us"),
    "af_nova": ("Nova (US Female · Crisp)", "en-us"),
    "af_nicole": ("Nicole (US Female · Soft)", "en-us"),
    "af_aoede": ("Aoede (US Female)", "en-us"),
    "af_jessica": ("Jessica (US Female)", "en-us"),
    "af_kore": ("Kore (US Female)", "en-us"),
    "af_river": ("River (US Neutral)", "en-us"),
    "af_alloy": ("Alloy (US Neutral)", "en-us"),
    "bf_emma": ("Emma (UK Female)", "en-gb"),
    "bf_isabella": ("Isabella (UK Female)", "en-gb"),
    "bf_alice": ("Alice (UK Female)", "en-gb"),
    "bf_lily": ("Lily (UK Female)", "en-gb"),
    "jf_alpha": ("Alpha (JP Female)", "ja"),
    "jf_gongitsune": ("Gongitsune (JP Female)", "ja"),
    "jf_nezumi": ("Nezumi (JP Female)", "ja"),
    "jf_tebukuro": ("Tebukuro (JP Female)", "ja"),
    "am_adam": ("Adam (US Male)", "en-us"),
    "am_michael": ("Michael (US Male)", "en-us"),
}


def _pcm_float_to_wav_bytes(samples: np.ndarray, sample_rate: int) -> bytes:
    """Convert float32 [-1.0, 1.0] mono audio array into PCM16 WAV bytes."""
    clipped = np.clip(samples, -1.0, 1.0)
    pcm16 = (clipped * 32767.0).astype(np.int16)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())
    return buffer.getvalue()


class KokoroTtsService:
    """Lazy-loading local neural TTS wrapper powered by kokoro-onnx."""

    def __init__(self, model_path: str | None = None, voices_path: str | None = None) -> None:
        base_dir = Path(__file__).resolve().parents[2]
        raw_model = Path(model_path or settings.kokoro_model_path)
        raw_voices = Path(voices_path or settings.kokoro_voices_path)
        self.model_path = raw_model if raw_model.is_absolute() else base_dir / raw_model
        self.voices_path = raw_voices if raw_voices.is_absolute() else base_dir / raw_voices
        self._kokoro: object | None = None
        self._load_lock = asyncio.Lock()

    def is_available(self) -> bool:
        return self.model_path.exists() and self.voices_path.exists()

    def _ensure_loaded_sync(self):
        if self._kokoro is not None:
            return self._kokoro
        if not self.is_available():
            raise FileNotFoundError(
                f"Kokoro model files missing: {self.model_path} / {self.voices_path}"
            )
        from kokoro_onnx import Kokoro

        self._kokoro = Kokoro(str(self.model_path), str(self.voices_path))
        return self._kokoro

    async def get_voices(self) -> list[dict[str, str | bool]]:
        if not self.is_available():
            return []

        async with self._load_lock:
            kokoro = await asyncio.to_thread(self._ensure_loaded_sync)

        raw_voices = [v for v in sorted(kokoro.get_voices()) if v.startswith(("af_", "bf_"))]
        preferred_order = [
            "af_heart",
            "af_bella",
            "af_sky",
            "af_sarah",
            "af_nova",
            "af_nicole",
            "bf_emma",
            "bf_alice",
            "bf_isabella",
            "bf_lily",
        ]
        ordered = [v for v in preferred_order if v in raw_voices] + [
            v for v in raw_voices if v not in preferred_order
        ]

        result: list[dict[str, str | bool]] = []
        for voice_id in ordered:
            label, default_lang = VOICE_LABELS.get(voice_id, (voice_id, "en-us"))
            result.append(
                {
                    "id": voice_id,
                    "name": label,
                    "lang": default_lang,
                    "localService": True,
                    "providerId": "kokoro-onnx",
                }
            )
        return result

    async def synthesize_wav(
        self,
        text: str,
        voice: str = "af_heart",
        speed: float = 1.0,
        lang: str = "en-us",
    ) -> bytes:
        async with self._load_lock:
            kokoro = await asyncio.to_thread(self._ensure_loaded_sync)

        available = set(kokoro.get_voices())
        selected_voice = voice if voice in available else settings.kokoro_default_voice
        if selected_voice not in available and available:
            selected_voice = next(iter(sorted(available)))

        clamped_speed = float(min(2.0, max(0.5, speed)))
        inferred_lang = VOICE_LABELS.get(selected_voice, (selected_voice, lang))[1]
        effective_lang = lang if lang else inferred_lang

        samples, sample_rate = await asyncio.to_thread(
            kokoro.create,
            text,
            voice=selected_voice,
            speed=clamped_speed,
            lang=effective_lang,
        )
        return await asyncio.to_thread(_pcm_float_to_wav_bytes, samples, int(sample_rate))


kokoro_tts_service = KokoroTtsService()
