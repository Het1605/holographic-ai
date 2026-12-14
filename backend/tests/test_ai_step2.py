import asyncio
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.ai.ollama_provider import OllamaAIProvider
from app.ai.port import PersonaConfig
from app.ai.registry import ModelUnavailableError, ProviderRegistry
from app.api import chat as chat_api
from app.conversation.manager import ConversationManager
from app.db.sqlite_store import SqliteConversationStore
from app.main import app


@pytest.mark.asyncio
async def test_sqlite_store_personas_sessions_and_cascade(tmp_path: Path) -> None:
    store = SqliteConversationStore(tmp_path / "test_holo.db")

    personas = await store.list_personas()
    assert len(personas) >= 3
    assert any(p.id == "holo-default" for p in personas)

    custom = await store.create_persona(
        PersonaConfig(
            id="holo-custom",
            name="HOLO Custom",
            system_prompt="Be brief.",
            default_emotion="happy",
            voice_id="af_bella",
            temperature=0.6,
            max_history_messages=6,
        )
    )
    assert custom.id == "holo-custom"

    updated = await store.update_persona("holo-custom", temperature=0.45)
    assert updated is not None
    assert updated.temperature == pytest.approx(0.45)

    session = await store.create_session(title="Unit Session", persona_id="holo-custom")
    await store.append_message(
        session_id=session.id,
        turn_id="t1",
        role="user",
        content="Hi Holo",
    )
    await store.append_message(
        session_id=session.id,
        turn_id="t1",
        role="assistant",
        content="Hello!",
        emotion="happy",
        intensity=0.85,
        provider="mock",
    )

    msgs = await store.list_messages(session.id)
    assert len(msgs) == 2
    assert msgs[1].emotion == "happy"

    assert await store.delete_session(session.id) is True
    assert await store.get_session(session.id) is None
    assert await store.list_messages(session.id) == []


@pytest.mark.asyncio
async def test_conversation_manager_turn_errors_cleanly_when_ollama_offline(tmp_path: Path) -> None:
    store = SqliteConversationStore(tmp_path / "conv_offline.db")
    registry = ProviderRegistry()
    registry.ollama = OllamaAIProvider(base_url="http://127.0.0.1:19999")
    registry.configure_active("ollama")

    manager = ConversationManager(store=store, registry=registry)
    with pytest.raises(ModelUnavailableError):
        _ = [
            e
            async for e in manager.run_turn(
                session_id="sess_offline",
                turn_id="turn_err",
                user_text="Hello Holo!",
                cancel_event=asyncio.Event(),
            )
        ]


@pytest.mark.asyncio
async def test_conversation_manager_turn_and_interruption(tmp_path: Path) -> None:
    store = SqliteConversationStore(tmp_path / "conv.db")
    registry = ProviderRegistry()
    registry.configure_active("mock")

    manager = ConversationManager(store=store, registry=registry)
    events = [
        e
        async for e in manager.run_turn(
            session_id="sess_demo",
            turn_id="turn_1",
            user_text="Hello Holo!",
            cancel_event=asyncio.Event(),
        )
    ]

    assert events[0].kind == "emotion"
    assert events[0].emotion == "happy"
    assert events[0].provider == "mock"
    assert events[0].used_fallback is False
    assert events[-1].kind == "completed"

    history = await store.list_messages("sess_demo")
    assert len(history) == 2
    assert history[0].role == "user"
    assert history[1].role == "assistant"
    assert "[emotion:" not in history[1].content

    # Interruption mid-turn persists partial output cleanly and marks interrupted
    cancel = asyncio.Event()
    interrupted_events = []
    async for evt in manager.run_turn(
        session_id="sess_demo",
        turn_id="turn_2",
        user_text="Tell me something awesome!",
        cancel_event=cancel,
    ):
        interrupted_events.append(evt)
        if evt.kind == "token":
            cancel.set()

    assert interrupted_events[-1].kind == "interrupted"


def test_chat_rest_endpoints(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    temp_store = SqliteConversationStore(tmp_path / "rest.db")
    monkeypatch.setattr(chat_api, "sqlite_store", temp_store)

    temp_registry = ProviderRegistry()
    temp_registry.ollama = OllamaAIProvider(base_url="http://127.0.0.1:19999")
    monkeypatch.setattr(chat_api, "provider_registry", temp_registry)

    client = TestClient(app)

    providers_resp = client.get("/api/v1/config/providers")
    assert providers_resp.status_code == 200
    assert providers_resp.json()["configured_provider"] == "ollama"
    assert providers_resp.json()["provider_available"] is False

    patch_resp = client.patch(
        "/api/v1/config/providers",
        json={"provider": "mock", "model": "mock-holo-v1"},
    )
    assert patch_resp.status_code == 200
    assert patch_resp.json()["configured_provider"] == "mock"

    bad_patch = client.patch("/api/v1/config/providers", json={"provider": "unknown"})
    assert bad_patch.status_code == 422

    personas_resp = client.get("/api/v1/personas")
    assert personas_resp.status_code == 200
    assert len(personas_resp.json()) >= 3

    create_sess = client.post(
        "/api/v1/sessions",
        json={"title": "Test Chat", "persona_id": "holo-default"},
    )
    assert create_sess.status_code == 201
    sid = create_sess.json()["id"]

    msgs_resp = client.get(f"/api/v1/sessions/{sid}/messages")
    assert msgs_resp.status_code == 200
    assert msgs_resp.json() == []

    del_resp = client.delete(f"/api/v1/sessions/{sid}")
    assert del_resp.status_code == 204
