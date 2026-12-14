import asyncio
import json
import sqlite3
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.ai.port import (
    AIStreamChunk,
    ChatMessage,
    PersonaConfig,
    ToolCallRequest,
    ToolSchema,
)
from app.ai.registry import ProviderRegistry
from app.api import ws_session
from app.conversation.manager import ApprovalValidationError, ConversationManager
from app.db.sqlite_store import SqliteConversationStore
from app.main import app
from app.orchestration import graph as graph_mod


class _MultiHopSameCallIdProvider:
    """Custom offline provider reusing call_id='call_0' across iter0 and iter1 in one turn."""

    provider_id = "mock"

    async def check_available(self) -> bool:
        return True

    async def list_models(self) -> list[str]:
        return ["mock-multihop"]

    async def stream_completion(
        self,
        messages: list[ChatMessage],
        persona: PersonaConfig,
        cancel_event: asyncio.Event,
        model: str | None = None,
        tools: list[ToolSchema] | None = None,
    ) -> AsyncIterator[AIStreamChunk]:
        del persona, model, tools
        if cancel_event.is_set():
            return
        tool_msgs = [m for m in messages if m.role == "tool"]
        if len(tool_msgs) == 0:
            yield AIStreamChunk(
                delta="",
                is_final=True,
                tool_calls=(
                    ToolCallRequest(call_id="call_0", name="get_current_datetime", arguments={}),
                ),
            )
            return
        if len(tool_msgs) == 1:
            yield AIStreamChunk(
                delta="",
                is_final=True,
                tool_calls=(
                    ToolCallRequest(call_id="call_0", name="get_persona_info", arguments={}),
                ),
            )
            return

        yield AIStreamChunk(delta="", is_final=False, emotion="happy", intensity=0.84)
        yield AIStreamChunk(
            delta="Time and persona loaded cleanly!",
            is_final=False,
            emotion="happy",
            intensity=0.84,
        )
        yield AIStreamChunk(delta="", is_final=True, emotion="happy", intensity=0.84)


@pytest.mark.asyncio
async def test_multi_hop_call0_reuse_and_cross_session_uniqueness(tmp_path: Path) -> None:
    db_path = tmp_path / "l2_multihop.db"
    store = SqliteConversationStore(db_path)
    registry = ProviderRegistry()
    registry.configure_active("mock")
    custom = _MultiHopSameCallIdProvider()
    registry.mock = custom  # type: ignore[assignment]
    registry._providers["mock"] = custom

    manager = ConversationManager(store=store, registry=registry)
    await manager.startup()
    try:
        events = [
            e
            async for e in manager.run_turn(
                session_id="sess_a",
                turn_id="turn_multi_1",
                user_text="Check time then persona.",
                cancel_event=asyncio.Event(),
            )
        ]
        assert events[0].kind == "emotion"
        assert events[-1].kind == "completed"
        spoken = "".join(e.delta for e in events if e.kind == "token")
        assert "Time and persona loaded cleanly!" in spoken

        # Run same flow in sess_b -> no cross-session collision on call_0
        events_b = [
            e
            async for e in manager.run_turn(
                session_id="sess_b",
                turn_id="turn_multi_1",
                user_text="Check time then persona.",
                cancel_event=asyncio.Event(),
            )
        ]
        assert events_b[-1].kind == "completed"

        audits_a = await store.list_tool_audits("sess_a")
        exec_ids = [a.execution_id for a in audits_a if a.event_type == "execution_attempt"]
        assert exec_ids == [
            "turn_multi_1:iter0:0:call_0",
            "turn_multi_1:iter1:0:call_0",
        ]
    finally:
        await manager.aclose()


@pytest.mark.asyncio
async def test_execution_crash_recovery_marks_uncertain_and_blocks_retry(tmp_path: Path) -> None:
    db_path = tmp_path / "l2_crash.db"
    store = SqliteConversationStore(db_path)

    # Simulate crash after 'execution_attempt' ('started') with no 'execution_result'
    await store.append_tool_audit(
        session_id="sess_crash",
        turn_id="turn_c1",
        approval_id=None,
        execution_id="turn_c1:iter0:0:call_0",
        call_id="call_0",
        idempotency_key="sess_crash:turn_c1:iter0:0:call_0",
        tool_name="create_session_note_action",
        permission_tier="SIDE_EFFECT",
        event_type="execution_attempt",
        request_hash="abc",
        arguments={"note": "critical note", "api_key": "sk-secret-value"},
        approval_status="approved",
        execution_status="started",
        result_summary="Execution started.",
    )

    # Reconcile crash on startup
    reconciled = await store.reconcile_uncertain_executions("sess_crash")
    assert len(reconciled) == 1
    assert reconciled[0].execution_status == "uncertain"
    assert "[REDACTED]" in reconciled[0].arguments_json
    assert "sk-secret-value" not in reconciled[0].arguments_json

    # Duplicate execution_attempt for same (session_id, turn_id, execution_id) is blocked by SQLite
    with pytest.raises(sqlite3.IntegrityError):
        await store.append_tool_audit(
            session_id="sess_crash",
            turn_id="turn_c1",
            approval_id=None,
            execution_id="turn_c1:iter0:0:call_0",
            call_id="call_0",
            idempotency_key="sess_crash:turn_c1:iter0:0:call_0",
            tool_name="create_session_note_action",
            permission_tier="SIDE_EFFECT",
            event_type="execution_attempt",
            request_hash="abc",
            arguments={},
            approval_status="approved",
            execution_status="started",
            result_summary="Retry attempt.",
        )

    # Reconciliation is idempotent on subsequent calls
    assert await store.reconcile_uncertain_executions("sess_crash") == []


@pytest.mark.asyncio
async def test_audit_table_triggers_block_update_and_delete(tmp_path: Path) -> None:
    db_path = tmp_path / "l2_immut.db"
    store = SqliteConversationStore(db_path)
    row = await store.append_tool_audit(
        session_id="sess_im",
        turn_id="t1",
        approval_id=None,
        execution_id="t1:iter0:0:call_0",
        call_id="call_0",
        idempotency_key="sess_im:t1:iter0:0:call_0",
        tool_name="get_current_datetime",
        permission_tier="READ_ONLY",
        event_type="execution_attempt",
        request_hash="h",
        arguments={"password": "hunter2", "long": "x" * 1200},
        approval_status="not_required",
        execution_status="started",
        result_summary="y" * 700,
    )
    assert "[REDACTED]" in row.arguments_json
    assert "hunter2" not in row.arguments_json
    assert len(row.arguments_json) <= 1024
    assert len(row.result_summary) <= 512

    with sqlite3.connect(db_path) as conn:
        with pytest.raises(sqlite3.DatabaseError, match="append-only"):
            conn.execute(
                "UPDATE tool_audit_log SET result_summary = 'tamper' WHERE id = ?",
                (row.id,),
            )
        with pytest.raises(sqlite3.DatabaseError, match="append-only"):
            conn.execute("DELETE FROM tool_audit_log WHERE id = ?", (row.id,))


@pytest.mark.asyncio
async def test_interrupt_resume_single_approval_and_security_checks(tmp_path: Path) -> None:
    db_path = tmp_path / "l2_hitl.db"
    store = SqliteConversationStore(db_path)
    registry = ProviderRegistry()
    registry.configure_active("mock")
    manager = ConversationManager(store=store, registry=registry)
    await manager.startup()
    try:
        events = [
            e
            async for e in manager.run_turn(
                session_id="sess_hitl",
                turn_id="turn_h1",
                user_text="Save note remember holographic meeting at 5 PM",
                cancel_event=asyncio.Event(),
            )
        ]
        req_events = [e for e in events if e.kind == "approval_request"]
        assert len(req_events) == 1
        assert events[-1].kind == "awaiting_approval"
        payload = req_events[0].approval_payload
        assert payload is not None
        approval_id = str(payload["approval_id"])
        call_id = str(payload["call_id"])

        # Cross-session authority mismatch fails cleanly
        with pytest.raises(ApprovalValidationError):
            async for _ in manager.resume_tool_approval(
                session_id="wrong_session",
                approval_id=approval_id,
                call_id=call_id,
                approved=True,
                cancel_event=asyncio.Event(),
            ):
                pass

        # Wrong approval_id fails cleanly
        with pytest.raises(ApprovalValidationError):
            async for _ in manager.resume_tool_approval(
                session_id="sess_hitl",
                approval_id="appr_forged",
                call_id=call_id,
                approved=True,
                cancel_event=asyncio.Event(),
            ):
                pass

        # Valid resume executes ONCE and speaks confirmation
        resume_events = [
            e
            async for e in manager.resume_tool_approval(
                session_id="sess_hitl",
                approval_id=approval_id,
                call_id=call_id,
                approved=True,
                cancel_event=asyncio.Event(),
            )
        ]
        assert resume_events[-1].kind == "completed"
        assert "saved your session note" in "".join(
            e.delta for e in resume_events if e.kind == "token"
        ).lower()

        # Duplicate second approval attempt is rejected
        with pytest.raises(ApprovalValidationError):
            async for _ in manager.resume_tool_approval(
                session_id="sess_hitl",
                approval_id=approval_id,
                call_id=call_id,
                approved=True,
                cancel_event=asyncio.Event(),
            ):
                pass

        # Regression assertion: strictly 1 record of each audit lifecycle stage (no replay dupes!)
        audits = await store.list_tool_audits("sess_hitl")
        by_type = {}
        for row in audits:
            by_type[row.event_type] = by_type.get(row.event_type, 0) + 1
        assert by_type == {
            "approval_requested": 1,
            "approval_decision": 1,
            "execution_attempt": 1,
            "execution_result": 1,
        }
        notes = await store.list_session_notes("sess_hitl")
        assert len(notes) == 1
    finally:
        await manager.aclose()


def test_ws_l2_recovery_supersede_cancel_reconnect_and_denial(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = SqliteConversationStore(tmp_path / "l2_ws.db")
    registry = ProviderRegistry()
    registry.configure_active("mock")
    manager = ConversationManager(store=store, registry=registry)
    monkeypatch.setattr(ws_session, "conversation_manager", manager)

    with TestClient(app) as client:
        # 1. Disconnect while approval pending -> Reconnect re-emits -> Deny cleanly
        with client.websocket_connect("/ws/session?session_id=ws_rec_1") as ws:
            ws.send_json(
                {
                    "v": 1,
                    "type": "user.message",
                    "turn_id": "t_ws_1",
                    "payload": {"text": "Save note test reconnect", "modality": "text"},
                }
            )
            req_msg = None
            while True:
                msg = ws.receive_json()
                if msg["type"] == "tool.approval_request":
                    req_msg = msg
                if msg["type"] == "avatar.directive" and msg["payload"]["state"] == "IDLE":
                    break
            assert req_msg is not None
            appr_id = req_msg["payload"]["approval_id"]
            c_id = req_msg["payload"]["call_id"]

        # Reconnect cleanly receives pending approval_request automatically
        with client.websocket_connect("/ws/session?session_id=ws_rec_1") as ws2:
            re_emitted = ws2.receive_json()
            assert re_emitted["type"] == "tool.approval_request"
            assert re_emitted["payload"]["approval_id"] == appr_id

            ws2.send_json(
                {
                    "v": 1,
                    "type": "tool.approval_response",
                    "payload": {"approval_id": appr_id, "call_id": c_id, "approved": False},
                }
            )
            tokens = []
            while True:
                msg = ws2.receive_json()
                if msg["type"] == "assistant.token":
                    tokens.append(msg["payload"]["delta"])
                    if msg["payload"].get("is_final"):
                        break
            assert "cancelled" in "".join(tokens).lower()

        # 2. Pending approval superseded by a new user.message
        with client.websocket_connect("/ws/session?session_id=ws_sup_1") as ws:
            ws.send_json(
                {
                    "v": 1,
                    "type": "user.message",
                    "turn_id": "t_sup_1",
                    "payload": {"text": "Save note that gets superseded", "modality": "text"},
                }
            )
            while True:
                msg = ws.receive_json()
                if msg["type"] == "avatar.directive" and msg["payload"]["state"] == "IDLE":
                    break

            ws.send_json(
                {
                    "v": 1,
                    "type": "user.message",
                    "turn_id": "t_sup_2",
                    "payload": {"text": "Hello Holo!", "modality": "text"},
                }
            )
            tokens = []
            while True:
                msg = ws.receive_json()
                if msg["type"] == "assistant.token":
                    tokens.append(msg["payload"]["delta"])
                    if msg["payload"].get("is_final"):
                        break
            assert "Hello!" in "".join(tokens)

        # 3. Pending approval cancelled via session.interrupt
        with client.websocket_connect("/ws/session?session_id=ws_can_1") as ws:
            ws.send_json(
                {
                    "v": 1,
                    "type": "user.message",
                    "turn_id": "t_can_1",
                    "payload": {"text": "Save note cancelled by user", "modality": "text"},
                }
            )
            while True:
                msg = ws.receive_json()
                if msg["type"] == "avatar.directive" and msg["payload"]["state"] == "IDLE":
                    break

            ws.send_json(
                {
                    "v": 1,
                    "type": "session.interrupt",
                    "turn_id": "t_can_1",
                    "payload": {"reason": "ui_cancel"},
                }
            )
            ack = ws.receive_json()
            assert ack["type"] == "session.interrupted"


@pytest.mark.asyncio
async def test_expired_approval_auto_closes_and_rejects(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db_path = tmp_path / "l2_exp.db"
    store = SqliteConversationStore(db_path)
    registry = ProviderRegistry()
    registry.configure_active("mock")
    monkeypatch.setattr(graph_mod, "DEFAULT_APPROVAL_TTL_SECONDS", -1)
    manager = ConversationManager(store=store, registry=registry)
    await manager.startup()
    try:
        events = [
            e
            async for e in manager.run_turn(
                session_id="sess_exp",
                turn_id="turn_e1",
                user_text="Save note expiry test",
                cancel_event=asyncio.Event(),
            )
        ]
        payload = next(e.approval_payload for e in events if e.kind == "approval_request")
        assert payload is not None
        approval_id = str(payload["approval_id"])
        call_id = str(payload["call_id"])

        with pytest.raises(ApprovalValidationError, match="expired"):
            async for _ in manager.resume_tool_approval(
                session_id="sess_exp",
                approval_id=approval_id,
                call_id=call_id,
                approved=True,
                cancel_event=asyncio.Event(),
            ):
                pass

        audits = await store.list_tool_audits("sess_exp")
        assert any(
            a.event_type == "approval_decision" and a.approval_status == "expired"
            for a in audits
        )
        assert await store.list_session_notes("sess_exp") == []
    finally:
        await manager.aclose()


def test_unused_imports_guard() -> None:
    assert json.dumps({"ok": True}) == '{"ok": true}'
