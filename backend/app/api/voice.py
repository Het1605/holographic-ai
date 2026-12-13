from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from app.core.config import settings
from app.voice.kokoro_tts import kokoro_tts_service

router = APIRouter(prefix="/api/v1/voice", tags=["voice"])


class TtsRequest(BaseModel):
    text: str = Field(min_length=1, max_length=1000)
    voice: str = Field(default=settings.kokoro_default_voice, min_length=1, max_length=64)
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    lang: str = Field(default="en-us", min_length=2, max_length=16)


class VoiceOptionDto(BaseModel):
    id: str
    name: str
    lang: str
    localService: bool
    providerId: str


class TtsVoicesResponse(BaseModel):
    available: bool
    provider: str
    default_voice: str
    voices: list[VoiceOptionDto]


@router.get("/tts/voices", response_model=TtsVoicesResponse)
async def list_tts_voices() -> TtsVoicesResponse:
    """List local Kokoro neural voices when model files are present."""
    if not kokoro_tts_service.is_available():
        return TtsVoicesResponse(
            available=False,
            provider="kokoro-onnx",
            default_voice=settings.kokoro_default_voice,
            voices=[],
        )

    voices = await kokoro_tts_service.get_voices()
    return TtsVoicesResponse(
        available=True,
        provider="kokoro-onnx",
        default_voice=settings.kokoro_default_voice,
        voices=[VoiceOptionDto(**v) for v in voices],
    )


@router.post("/tts")
async def synthesize_tts(payload: TtsRequest) -> Response:
    """Synthesize speech audio as PCM16 WAV using local Kokoro ONNX."""
    clean_text = payload.text.strip()
    if not clean_text:
        raise HTTPException(status_code=422, detail="Text must not be empty.")

    if not kokoro_tts_service.is_available():
        raise HTTPException(
            status_code=503,
            detail="Kokoro ONNX model files are not installed on the backend.",
        )

    try:
        wav_bytes = await kokoro_tts_service.synthesize_wav(
            text=clean_text,
            voice=payload.voice,
            speed=payload.speed,
            lang=payload.lang,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"TTS synthesis failed: {exc}") from exc

    return Response(content=wav_bytes, media_type="audio/wav")
