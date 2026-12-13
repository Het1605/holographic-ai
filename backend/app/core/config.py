from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment or .env file."""

    model_config = SettingsConfigDict(
        env_prefix="HOLO_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    env: str = "development"
    host: str = "127.0.0.1"
    port: int = 8000
    ai_provider: str = "mock"
    cors_origins: list[str] = ["http://127.0.0.1:5173", "http://localhost:5173"]
    kokoro_model_path: str = "models/kokoro/kokoro-v1.0.int8.onnx"
    kokoro_voices_path: str = "models/kokoro/voices-v1.0.bin"
    kokoro_default_voice: str = "af_heart"


settings = Settings()
