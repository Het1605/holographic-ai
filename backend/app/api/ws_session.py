import json
from datetime import UTC, datetime

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.ai.mock_provider import MockAIProvider

router = APIRouter(tags=["websocket"])


@router.websocket("/ws/session")
async def websocket_session(websocket: WebSocket) -> None:
    """Milestone 1 WebSocket scaffold streaming mock responses without paid AI APIs."""
    await websocket.accept()
    provider = MockAIProvider()

    try:
        while True:
            raw = await websocket.receive_text()
            data = json.loads(raw)
            msg_type = data.get("type", "")
            payload = data.get("payload", {})
            turn_id = data.get("turn_id", "turn_m1")

            if msg_type == "user.message":
                prompt = str(payload.get("text", "")).strip() or "ping"
                async for chunk in provider.stream_mock_reply(prompt):
                    await websocket.send_json(
                        {
                            "v": 1,
                            "type": "assistant.token",
                            "turn_id": turn_id,
                            "ts": datetime.now(UTC).isoformat(),
                            "payload": {
                                "delta": chunk.delta,
                                "is_final": chunk.is_final,
                                "provider": provider.provider_id,
                            },
                        }
                    )
    except WebSocketDisconnect:
        return
