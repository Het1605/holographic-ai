import asyncio
import json
import uuid
from collections.abc import AsyncIterator
from contextlib import suppress
from datetime import UTC, datetime

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.ai.registry import ModelUnavailableError
from app.conversation.manager import ApprovalValidationError, TurnEvent, conversation_manager

router = APIRouter(tags=["websocket"])


def _envelope(msg_type: str, turn_id: str | None, payload: dict[str, object]) -> dict[str, object]:
    body: dict[str, object] = {
        "v": 1,
        "type": msg_type,
        "ts": datetime.now(UTC).isoformat(),
        "payload": payload,
    }
    if turn_id is not None:
        body["turn_id"] = turn_id
    return body


@router.websocket("/ws/session")
async def websocket_session(websocket: WebSocket) -> None:
    """
    Full-duplex M5/L2 session WebSocket supporting:
    - user.message -> live THINKING / SPEAKING avatar.directive + streamed assistant.token deltas
    - tool.approval_request / tool.approval_response -> HITL approval pause & verified resume
    - session.interrupt -> immediate LLM stream & pending approval cancellation
    """
    await websocket.accept()

    # Authoritative server-bound session_id (client payloads cannot override this)
    session_id = websocket.query_params.get("session_id") or f"sess_{uuid.uuid4().hex[:10]}"
    default_persona_id = websocket.query_params.get("persona_id") or "holo-default"

    send_lock = asyncio.Lock()
    active_task: asyncio.Task[None] | None = None
    active_cancel: asyncio.Event | None = None
    active_turn_id: str | None = None
    active_turn_interrupted_acked = False

    async def safe_send(msg_type: str, turn_id: str | None, payload: dict[str, object]) -> None:
        async with send_lock:
            await websocket.send_json(_envelope(msg_type, turn_id, payload))

    async def cancel_active_turn(reason: str = "ui_cancel") -> tuple[bool, bool]:
        nonlocal active_task, active_cancel, active_turn_id, active_turn_interrupted_acked
        task = active_task
        cancel_ev = active_cancel
        tid = active_turn_id
        had_running = task is not None and not task.done()
        acked = False
        if had_running and cancel_ev is not None:
            cancel_ev.set()
            try:
                await asyncio.wait_for(task, timeout=1.5)
                acked = active_turn_interrupted_acked
            except TimeoutError:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
                if tid is not None:
                    with suppress(Exception):
                        await safe_send(
                            "session.interrupted",
                            tid,
                            {"turn_id": tid, "reason": reason},
                        )
                        acked = True
        active_task = None
        active_cancel = None
        active_turn_id = None
        active_turn_interrupted_acked = False
        return had_running, acked

    async def emit_event_stream(
        turn_id: str,
        event_stream: AsyncIterator[TurnEvent],
    ) -> None:
        nonlocal active_task, active_cancel, active_turn_id, active_turn_interrupted_acked
        last_emotion = "neutral"
        last_intensity = 0.75
        try:
            await safe_send(
                "avatar.directive",
                turn_id,
                {"state": "THINKING", "emotion": "neutral", "intensity": 0.5},
            )

            async for evt in event_stream:
                last_emotion = evt.emotion
                last_intensity = evt.intensity

                if evt.kind == "emotion":
                    await safe_send(
                        "avatar.directive",
                        turn_id,
                        {
                            "state": "SPEAKING",
                            "emotion": evt.emotion,
                            "intensity": evt.intensity,
                            "provider": evt.provider,
                            "used_fallback": evt.used_fallback,
                        },
                    )
                elif evt.kind == "token":
                    await safe_send(
                        "assistant.token",
                        turn_id,
                        {
                            "delta": evt.delta,
                            "is_final": False,
                            "provider": evt.provider,
                            "emotion": evt.emotion,
                            "intensity": evt.intensity,
                            "used_fallback": evt.used_fallback,
                        },
                    )
                elif evt.kind == "approval_request" and evt.approval_payload is not None:
                    await safe_send("tool.approval_request", turn_id, evt.approval_payload)
                elif evt.kind == "progress" and evt.progress_payload is not None:
                    await safe_send("orchestration.progress", turn_id, evt.progress_payload)
                elif evt.kind == "awaiting_approval":
                    await safe_send(
                        "avatar.directive",
                        turn_id,
                        {"state": "IDLE", "emotion": last_emotion, "intensity": last_intensity},
                    )
                elif evt.kind == "completed":
                    await safe_send(
                        "assistant.token",
                        turn_id,
                        {
                            "delta": "",
                            "is_final": True,
                            "provider": evt.provider,
                            "emotion": evt.emotion,
                            "intensity": evt.intensity,
                            "used_fallback": evt.used_fallback,
                        },
                    )
                elif evt.kind == "interrupted":
                    active_turn_interrupted_acked = True
                    await safe_send(
                        "session.interrupted",
                        turn_id,
                        {"turn_id": turn_id, "reason": "interrupted"},
                    )
        except asyncio.CancelledError:
            raise
        except ApprovalValidationError as exc:
            with suppress(Exception):
                await safe_send(
                    "error",
                    turn_id,
                    {"code": "APPROVAL_REJECTED", "message": str(exc), "recoverable": True},
                )
                await safe_send(
                    "avatar.directive",
                    turn_id,
                    {"state": "IDLE", "emotion": last_emotion, "intensity": last_intensity},
                )
        except ModelUnavailableError as exc:
            with suppress(Exception):
                await safe_send(
                    "error",
                    turn_id,
                    {"code": "MODEL_UNAVAILABLE", "message": str(exc), "recoverable": True},
                )
                await safe_send(
                    "avatar.directive",
                    turn_id,
                    {"state": "IDLE", "emotion": "sad", "intensity": 0.5},
                )
        except Exception as exc:
            with suppress(Exception):
                await safe_send(
                    "error",
                    turn_id,
                    {"code": "AI_TURN_ERROR", "message": str(exc), "recoverable": True},
                )
                await safe_send(
                    "avatar.directive",
                    turn_id,
                    {"state": "IDLE", "emotion": last_emotion, "intensity": last_intensity},
                )
        finally:
            if active_turn_id == turn_id:
                active_task = None
                active_cancel = None
                active_turn_id = None

    # Re-emit valid pending approval (or notify if expired) upon reconnect
    pending_payload, expiry_notice = await conversation_manager.inspect_pending_approval(session_id)
    if pending_payload is not None:
        await safe_send(
            "tool.approval_request",
            str(pending_payload.get("turn_id") or ""),
            pending_payload,
        )
    elif expiry_notice:
        await safe_send(
            "error",
            None,
            {"code": "TOOL_APPROVAL_EXPIRED", "message": expiry_notice, "recoverable": True},
        )

    # Warm primary Ollama weights gently in background without blocking socket handshake
    warmup_task = asyncio.create_task(conversation_manager.warmup_primary())

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                await safe_send(
                    "error",
                    None,
                    {
                        "code": "INVALID_JSON",
                        "message": "Malformed JSON frame.",
                        "recoverable": True,
                    },
                )
                continue

            msg_type = str(data.get("type", ""))
            payload = data.get("payload")
            payload_dict = payload if isinstance(payload, dict) else {}

            if msg_type == "user.message":
                prompt = str(payload_dict.get("text", "")).strip() or "Hello"
                persona_id = str(payload_dict.get("persona_id") or default_persona_id)
                turn_id = str(data.get("turn_id") or f"turn_{uuid.uuid4().hex[:10]}")

                await cancel_active_turn("superseded")
                cancel_ev = asyncio.Event()
                active_cancel = cancel_ev
                active_turn_id = turn_id
                stream = conversation_manager.run_turn(
                    session_id=session_id,
                    turn_id=turn_id,
                    user_text=prompt,
                    cancel_event=cancel_ev,
                    persona_id=persona_id,
                    include_progress=True,
                )
                active_task = asyncio.create_task(emit_event_stream(turn_id, stream))

            elif msg_type == "tool.approval_response":
                approval_id = str(payload_dict.get("approval_id", "")).strip()
                call_id = str(payload_dict.get("call_id", "")).strip()
                raw_approved = payload_dict.get("approved")
                if not approval_id or not call_id or not isinstance(raw_approved, bool):
                    await safe_send(
                        "error",
                        None,
                        {
                            "code": "APPROVAL_REJECTED",
                            "message": "Invalid tool.approval_response payload.",
                            "recoverable": True,
                        },
                    )
                    continue

                await cancel_active_turn("superseded")
                turn_id = str(data.get("turn_id") or f"appr_resume_{uuid.uuid4().hex[:8]}")
                cancel_ev = asyncio.Event()
                active_cancel = cancel_ev
                active_turn_id = turn_id
                stream = conversation_manager.resume_tool_approval(
                    session_id=session_id,
                    approval_id=approval_id,
                    call_id=call_id,
                    approved=raw_approved,
                    cancel_event=cancel_ev,
                    include_progress=True,
                )
                active_task = asyncio.create_task(emit_event_stream(turn_id, stream))

            elif msg_type == "session.interrupt":
                reason = str(payload_dict.get("reason") or "ui_cancel")
                turn_id = str(data.get("turn_id") or active_turn_id or "")
                had_running, already_acked = await cancel_active_turn(reason)
                was_paused = await conversation_manager.cancel_pending_approval(session_id, reason)
                if (was_paused or had_running) and not already_acked:
                    await safe_send(
                        "session.interrupted",
                        turn_id or None,
                        {"turn_id": turn_id, "reason": reason},
                    )

            elif msg_type == "ping":
                await safe_send("pong", None, {"session_id": session_id})
    except WebSocketDisconnect:
        pass
    finally:
        warmup_task.cancel()
        with suppress(asyncio.CancelledError):
            await warmup_task
        await cancel_active_turn("disconnect")
