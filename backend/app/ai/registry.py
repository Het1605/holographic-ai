import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass

from app.ai.mock_provider import MockAIProvider
from app.ai.ollama_provider import OllamaAIProvider
from app.ai.port import AIProviderPort, AIStreamChunk, ChatMessage, PersonaConfig
from app.core.config import settings


class DisabledCloudAdapter:
    """Stub adapter keeping future OpenAI/Anthropic/Gemini slots modular without paid SDKs."""

    def __init__(self, provider_id: str, label: str) -> None:
        self.provider_id = provider_id
        self.label = label

    async def check_available(self) -> bool:
        return False

    async def list_models(self) -> list[str]:
        return []

    async def stream_completion(
        self,
        messages: list[ChatMessage],
        persona: PersonaConfig,
        cancel_event: asyncio.Event,
        model: str | None = None,
    ) -> AsyncIterator[AIStreamChunk]:
        del messages, persona, cancel_event, model
        raise RuntimeError(f"Cloud provider '{self.label}' is disabled in local M5 mode.")
        yield AIStreamChunk(delta="", is_final=True)  # pragma: no cover


class ModelUnavailableError(RuntimeError):
    """Raised when the configured LLM backend or model is offline or unreachable."""


@dataclass(slots=True, frozen=True)
class ResolvedProvider:
    provider: AIProviderPort
    used_fallback: bool
    fallback_reason: str | None = None


class ProviderRegistry:
    """Central registry resolving Ollama vs explicit Mock/future cloud adapters."""

    def __init__(self) -> None:
        self.ollama = OllamaAIProvider(
            base_url=settings.ollama_base_url,
            default_model=settings.ollama_model,
            num_ctx=settings.ollama_num_ctx,
            keep_alive=settings.ollama_keep_alive,
            think=settings.ollama_think,
        )
        self.mock = MockAIProvider()
        self._providers: dict[str, AIProviderPort] = {
            "ollama": self.ollama,
            "mock": self.mock,
            "openai": DisabledCloudAdapter("openai", "OpenAI"),
            "anthropic": DisabledCloudAdapter("anthropic", "Anthropic"),
            "gemini": DisabledCloudAdapter("gemini", "Gemini"),
        }
        self.active_provider_name: str = settings.ai_provider
        self.active_model: str = settings.ollama_model

    def list_provider_ids(self) -> list[str]:
        return list(self._providers.keys())

    def get_provider(self, name: str) -> AIProviderPort | None:
        return self._providers.get(name.strip().lower())

    def configure_active(self, provider_name: str, model: str | None = None) -> bool:
        normalized = provider_name.strip().lower()
        if normalized not in self._providers:
            return False
        self.active_provider_name = normalized
        if model and model.strip():
            self.active_model = model.strip()
        return True

    async def resolve_provider(
        self,
        preferred: str | None = None,
        *,
        allow_fallback: bool = False,
    ) -> ResolvedProvider:
        target = (preferred or self.active_provider_name).strip().lower()
        adapter = self._providers.get(target)
        if adapter is None:
            if allow_fallback:
                return ResolvedProvider(
                    provider=self.mock,
                    used_fallback=True,
                    fallback_reason=f"Unknown provider '{target}', using MockAIProvider.",
                )
            raise ModelUnavailableError(f"Unknown AI provider '{target}'.")

        if target == "mock":
            return ResolvedProvider(provider=self.mock, used_fallback=False)

        if await adapter.check_available():
            return ResolvedProvider(provider=adapter, used_fallback=False)

        if allow_fallback:
            return ResolvedProvider(
                provider=self.mock,
                used_fallback=True,
                fallback_reason=f"Provider '{target}' is offline/disabled; using MockAIProvider.",
            )

        if target == "ollama":
            raise ModelUnavailableError(
                f"Ollama is offline or unreachable at {self.ollama.base_url}. "
                "Start Ollama or switch provider explicitly."
            )
        raise ModelUnavailableError(f"AI provider '{target}' is disabled or unavailable.")

    async def get_status_snapshot(self) -> dict[str, object]:
        ollama_online = await self.ollama.check_available()
        ollama_models = await self.ollama.list_models() if ollama_online else []
        configured_available = (
            self.active_provider_name == "mock"
            or (self.active_provider_name == "ollama" and ollama_online)
        )
        active_model = (
            self.active_model if self.active_provider_name == "ollama" else "mock-holo-v1"
        )
        return {
            "configured_provider": self.active_provider_name,
            "effective_provider": self.active_provider_name,
            "provider_available": configured_available,
            "used_fallback": False,
            "active_model": active_model,
            "ollama_online": ollama_online,
            "ollama_models": ollama_models,
            "providers": [
                {
                    "id": pid,
                    "available": pid == "mock" or (pid == "ollama" and ollama_online),
                }
                for pid in self._providers
            ],
        }


provider_registry = ProviderRegistry()
