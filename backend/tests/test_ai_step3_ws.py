from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.ai.ollama_provider import OllamaAIProvider
from app.ai.registry import ProviderRegistry
from app.api import ws_session
from app.conversation.manager import ConversationManager
from app.db.sqlite_store import SqliteConversationStore
from app.main import app


def test_ws_session_reports_model_unavailable_when_ollama_offline(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = SqliteConversationStore(tmp_path / "ws_offline.db")
    registry = ProviderRegistry()
    registry.ollama = OllamaAIProvider(base_url="http://127.0.0.1:19999")
    registry.configure_active("ollama")
    manager = ConversationManager(store=store, registry=registry)
    monkeypatch.setattr(ws_session, "conversation_manager", manager)

    client = TestClient(app)
    with client.websocket_connect("/ws/session?session_id=ws_offline_1") as ws:
        ws.send_json(
            {
                "v": 1,
                "type": "user.message",
                "turn_id": "turn_err_1",
                "payload": {"text": "Hello Holo!", "modality": "text"},
            }
        )
        frames = [ws.receive_json(), ws.receive_json(), ws.receive_json()]
        types = {f["type"]: f["payload"] for f in frames}
        assert "error" in types
        assert types["error"]["code"] == "MODEL_UNAVAILABLE"
        assert "Ollama is offline" in str(types["error"]["message"])
        assert types["avatar.directive"]["state"] == "IDLE"


def test_ws_session_streams_emotion_directives_and_interrupt(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = SqliteConversationStore(tmp_path / "ws_test.db")
    registry = ProviderRegistry()
    registry.configure_active("mock")
    manager = ConversationManager(store=store, registry=registry)
    monkeypatch.setattr(ws_session, "conversation_manager", manager)

    client = TestClient(app)
    with client.websocket_connect("/ws/session?session_id=ws_test_1") as ws:
        ws.send_json(
            {
                "v": 1,
                "type": "user.message",
                "turn_id": "turn_ws_1",
                "payload": {"text": "Hello Holo!", "modality": "text"},
            }
        )

        frames = []
        while True:
            msg = ws.receive_json()
            frames.append(msg)
            if msg["type"] == "assistant.token" and msg["payload"].get("is_final"):
                break

        directives = [f for f in frames if f["type"] == "avatar.directive"]
        tokens = [f for f in frames if f["type"] == "assistant.token"]
        assert directives[0]["payload"]["state"] == "THINKING"
        assert directives[1]["payload"]["state"] == "SPEAKING"
        assert directives[1]["payload"]["emotion"] == "happy"
        assert tokens[-1]["payload"]["is_final"] is True
        spoken = "".join(t["payload"]["delta"] for t in tokens)
        assert "HOLO" in spoken
        assert "[emotion:" not in spoken

        # Test mid-stream session.interrupt
        ws.send_json(
            {
                "v": 1,
                "type": "user.message",
                "turn_id": "turn_ws_2",
                "payload": {"text": "Tell me something awesome!", "modality": "text"},
            }
        )
        # Wait until SPEAKING directive arrives, then send interrupt
        for _ in range(5):
            msg = ws.receive_json()
            if msg["type"] == "assistant.token":
                break
        ws.send_json(
            {
                "v": 1,
                "type": "session.interrupt",
                "turn_id": "turn_ws_2",
                "payload": {"reason": "vad_barge_in"},
            }
        )
        interrupted_seen = False
        for _ in range(15):
            msg = ws.receive_json()
            if msg["type"] == "session.interrupted":
                interrupted_seen = True
                break
        assert interrupted_seen is True
