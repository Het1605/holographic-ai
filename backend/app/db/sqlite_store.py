import asyncio
import json
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from app.ai.port import DEFAULT_HOLO_SYSTEM_PROMPT, PersonaConfig
from app.core.config import settings

DEFAULT_PERSONAS: tuple[PersonaConfig, ...] = (
    PersonaConfig(
        id="holo-default",
        name="HOLO Companion",
        system_prompt=DEFAULT_HOLO_SYSTEM_PROMPT,
        default_emotion="relaxed",
        voice_id="af_heart",
        temperature=0.7,
        max_history_messages=12,
    ),
    PersonaConfig(
        id="holo-tactician",
        name="HOLO Tactician",
        system_prompt=(
            "You are HOLO, a sharp, JARVIS-inspired technical holographic assistant. "
            "Keep answers concise, crisp, and actionable in 1 to 3 spoken sentences. "
            "Always start replies with [emotion:NAME|INTENSITY] "
            "(neutral, happy, sad, angry, relaxed, or surprised; 0.40-1.00)."
        ),
        default_emotion="neutral",
        voice_id="af_nova",
        temperature=0.5,
        max_history_messages=12,
    ),
    PersonaConfig(
        id="holo-spark",
        name="HOLO Spark",
        system_prompt=(
            "You are HOLO, an energetic, cheerful, curious anime holographic companion. "
            "Speak naturally in 1 to 3 expressive sentences. "
            "Always start replies with [emotion:NAME|INTENSITY] "
            "(neutral, happy, sad, angry, relaxed, or surprised; 0.40-1.00)."
        ),
        default_emotion="happy",
        voice_id="af_sky",
        temperature=0.8,
        max_history_messages=12,
    ),
)


@dataclass(slots=True, frozen=True)
class StoredSession:
    id: str
    title: str
    persona_id: str
    created_at: str
    last_active_at: str


@dataclass(slots=True, frozen=True)
class StoredMessage:
    id: int
    session_id: str
    turn_id: str
    role: str
    content: str
    emotion: str
    intensity: float
    provider: str
    created_at: str


@dataclass(slots=True, frozen=True)
class StoredToolAudit:
    id: int
    session_id: str
    turn_id: str
    approval_id: str | None
    execution_id: str
    call_id: str
    idempotency_key: str
    tool_name: str
    permission_tier: str
    event_type: str
    request_hash: str
    arguments_json: str
    approval_status: str
    execution_status: str
    result_summary: str
    created_at: str


SENSITIVE_KEYS = frozenset(
    {"token", "secret", "password", "api_key", "apikey", "authorization", "cookie"}
)


def _redact_obj(value: object, depth: int = 0) -> object:
    if depth > 4:
        return "[truncated]"
    if isinstance(value, dict):
        cleaned: dict[str, object] = {}
        for k, v in value.items():
            key_str = str(k)
            if any(bad in key_str.lower() for bad in SENSITIVE_KEYS):
                cleaned[key_str] = "[REDACTED]"
            else:
                cleaned[key_str] = _redact_obj(v, depth + 1)
        return cleaned
    if isinstance(value, list):
        return [_redact_obj(item, depth + 1) for item in value[:20]]
    if isinstance(value, str) and len(value) > 400:
        return value[:397] + "..."
    return value


def sanitize_audit_arguments(args: dict[str, object], max_chars: int = 1024) -> str:
    redacted = _redact_obj(args)
    dumped = json.dumps(redacted, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    if len(dumped) > max_chars:
        return dumped[: max_chars - 3] + "..."
    return dumped


def truncate_audit_summary(summary: str, max_chars: int = 512) -> str:
    clean = summary.strip()
    if len(clean) > max_chars:
        return clean[: max_chars - 3] + "..."
    return clean


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _resolve_db_path(raw_path: str) -> Path:
    path = Path(raw_path)
    if path.is_absolute():
        return path
    backend_dir = Path(__file__).resolve().parents[2]
    return (backend_dir / path).resolve()


class SqliteConversationStore:
    """Lightweight stdlib sqlite3 repository for personas, sessions, and turn history."""

    def __init__(self, db_path: str | Path | None = None) -> None:
        self.db_path = (
            Path(db_path) if db_path is not None else _resolve_db_path(settings.sqlite_db_path)
        )
        self._initialized = False

    def _connect(self) -> sqlite3.Connection:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.db_path, timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA busy_timeout = 5000;")
        conn.execute("PRAGMA synchronous = NORMAL;")
        return conn

    def _ensure_schema_sync(self) -> None:
        if self._initialized:
            return
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS personas (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    system_prompt TEXT NOT NULL,
                    default_emotion TEXT NOT NULL,
                    voice_id TEXT NOT NULL,
                    temperature REAL NOT NULL,
                    max_history_messages INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sessions (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    persona_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    last_active_at TEXT NOT NULL,
                    FOREIGN KEY (persona_id) REFERENCES personas(id) ON DELETE RESTRICT
                );

                CREATE TABLE IF NOT EXISTS messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id TEXT NOT NULL,
                    turn_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    emotion TEXT NOT NULL,
                    intensity REAL NOT NULL,
                    provider TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_messages_session_id
                    ON messages(session_id, id);

                CREATE TABLE IF NOT EXISTS tool_audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id TEXT NOT NULL,
                    turn_id TEXT NOT NULL,
                    approval_id TEXT,
                    execution_id TEXT NOT NULL,
                    call_id TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL,
                    tool_name TEXT NOT NULL,
                    permission_tier TEXT NOT NULL CHECK (
                        permission_tier IN ('READ_ONLY', 'WORKSPACE_WRITE', 'SIDE_EFFECT')
                    ),
                    event_type TEXT NOT NULL CHECK (
                        event_type IN (
                            'approval_requested',
                            'approval_decision',
                            'execution_attempt',
                            'execution_result'
                        )
                    ),
                    request_hash TEXT NOT NULL,
                    arguments_json TEXT NOT NULL,
                    approval_status TEXT NOT NULL CHECK (
                        approval_status IN (
                            'not_required',
                            'pending',
                            'approved',
                            'denied',
                            'superseded',
                            'cancelled',
                            'expired'
                        )
                    ),
                    execution_status TEXT NOT NULL CHECK (
                        execution_status IN (
                            'not_started',
                            'started',
                            'succeeded',
                            'failed',
                            'cancelled',
                            'uncertain',
                            'not_executed'
                        )
                    ),
                    result_summary TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_tool_audit_session
                    ON tool_audit_log(session_id, id);

                CREATE TRIGGER IF NOT EXISTS prevent_tool_audit_update
                BEFORE UPDATE ON tool_audit_log
                BEGIN
                    SELECT RAISE(ABORT, 'tool_audit_log is append-only; UPDATE is prohibited');
                END;

                CREATE TRIGGER IF NOT EXISTS prevent_tool_audit_delete
                BEFORE DELETE ON tool_audit_log
                BEGIN
                    SELECT RAISE(ABORT, 'tool_audit_log is append-only; DELETE is prohibited');
                END;

                CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_audit_unique_exec_attempt
                    ON tool_audit_log(session_id, turn_id, execution_id)
                    WHERE event_type = 'execution_attempt';

                CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_audit_unique_exec_result
                    ON tool_audit_log(session_id, turn_id, execution_id)
                    WHERE event_type = 'execution_result';

                CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_audit_unique_approval_requested
                    ON tool_audit_log(session_id, approval_id)
                    WHERE event_type = 'approval_requested' AND approval_id IS NOT NULL;

                CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_audit_unique_approval_decision
                    ON tool_audit_log(session_id, approval_id)
                    WHERE event_type = 'approval_decision' AND approval_id IS NOT NULL;

                CREATE TABLE IF NOT EXISTS session_notes (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL UNIQUE,
                    note TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )
            now = _utc_now_iso()
            for persona in DEFAULT_PERSONAS:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO personas (
                        id, name, system_prompt, default_emotion, voice_id,
                        temperature, max_history_messages, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        persona.id,
                        persona.name,
                        persona.system_prompt,
                        persona.default_emotion,
                        persona.voice_id,
                        persona.temperature,
                        persona.max_history_messages,
                        now,
                        now,
                    ),
                )
        conn.close()
        self._initialized = True

    @staticmethod
    def _row_to_persona(row: sqlite3.Row) -> PersonaConfig:
        return PersonaConfig(
            id=str(row["id"]),
            name=str(row["name"]),
            system_prompt=str(row["system_prompt"]),
            default_emotion=str(row["default_emotion"]),
            voice_id=str(row["voice_id"]),
            temperature=float(row["temperature"]),
            max_history_messages=int(row["max_history_messages"]),
        )

    @staticmethod
    def _row_to_session(row: sqlite3.Row) -> StoredSession:
        return StoredSession(
            id=str(row["id"]),
            title=str(row["title"]),
            persona_id=str(row["persona_id"]),
            created_at=str(row["created_at"]),
            last_active_at=str(row["last_active_at"]),
        )

    @staticmethod
    def _row_to_message(row: sqlite3.Row) -> StoredMessage:
        return StoredMessage(
            id=int(row["id"]),
            session_id=str(row["session_id"]),
            turn_id=str(row["turn_id"]),
            role=str(row["role"]),
            content=str(row["content"]),
            emotion=str(row["emotion"]),
            intensity=float(row["intensity"]),
            provider=str(row["provider"]),
            created_at=str(row["created_at"]),
        )

    @staticmethod
    def _row_to_tool_audit(row: sqlite3.Row) -> StoredToolAudit:
        return StoredToolAudit(
            id=int(row["id"]),
            session_id=str(row["session_id"]),
            turn_id=str(row["turn_id"]),
            approval_id=str(row["approval_id"]) if row["approval_id"] is not None else None,
            execution_id=str(row["execution_id"]),
            call_id=str(row["call_id"]),
            idempotency_key=str(row["idempotency_key"]),
            tool_name=str(row["tool_name"]),
            permission_tier=str(row["permission_tier"]),
            event_type=str(row["event_type"]),
            request_hash=str(row["request_hash"]),
            arguments_json=str(row["arguments_json"]),
            approval_status=str(row["approval_status"]),
            execution_status=str(row["execution_status"]),
            result_summary=str(row["result_summary"]),
            created_at=str(row["created_at"]),
        )

    def _list_personas_sync(self) -> list[PersonaConfig]:
        self._ensure_schema_sync()
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM personas ORDER BY created_at ASC").fetchall()
        conn.close()
        return [self._row_to_persona(r) for r in rows]

    def _get_persona_sync(self, persona_id: str) -> PersonaConfig | None:
        self._ensure_schema_sync()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM personas WHERE id = ?",
                (persona_id,),
            ).fetchone()
        conn.close()
        return self._row_to_persona(row) if row else None

    def _create_persona_sync(self, persona: PersonaConfig) -> PersonaConfig:
        self._ensure_schema_sync()
        now = _utc_now_iso()
        persona_id = persona.id.strip() or f"persona-{uuid.uuid4().hex[:8]}"
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO personas (
                    id, name, system_prompt, default_emotion, voice_id,
                    temperature, max_history_messages, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    persona_id,
                    persona.name,
                    persona.system_prompt,
                    persona.default_emotion,
                    persona.voice_id,
                    persona.temperature,
                    persona.max_history_messages,
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM personas WHERE id = ?", (persona_id,)).fetchone()
        conn.close()
        return self._row_to_persona(row)

    def _update_persona_sync(
        self,
        persona_id: str,
        *,
        name: str | None = None,
        system_prompt: str | None = None,
        default_emotion: str | None = None,
        voice_id: str | None = None,
        temperature: float | None = None,
        max_history_messages: int | None = None,
    ) -> PersonaConfig | None:
        existing = self._get_persona_sync(persona_id)
        if not existing:
            return None
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE personas SET
                    name = ?,
                    system_prompt = ?,
                    default_emotion = ?,
                    voice_id = ?,
                    temperature = ?,
                    max_history_messages = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (
                    name if name is not None else existing.name,
                    system_prompt if system_prompt is not None else existing.system_prompt,
                    default_emotion if default_emotion is not None else existing.default_emotion,
                    voice_id if voice_id is not None else existing.voice_id,
                    temperature if temperature is not None else existing.temperature,
                    (
                        max_history_messages
                        if max_history_messages is not None
                        else existing.max_history_messages
                    ),
                    _utc_now_iso(),
                    persona_id,
                ),
            )
            row = conn.execute("SELECT * FROM personas WHERE id = ?", (persona_id,)).fetchone()
        conn.close()
        return self._row_to_persona(row) if row else None

    def _create_session_sync(
        self,
        title: str = "New Session",
        persona_id: str = "holo-default",
        session_id: str | None = None,
    ) -> StoredSession:
        self._ensure_schema_sync()
        sid = session_id or f"sess_{uuid.uuid4().hex[:12]}"
        now = _utc_now_iso()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO sessions (id, title, persona_id, created_at, last_active_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (sid, title, persona_id, now, now),
            )
            row = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
        conn.close()
        return self._row_to_session(row)

    def _ensure_session_sync(
        self,
        session_id: str,
        persona_id: str | None = None,
    ) -> StoredSession:
        existing = self._get_session_sync(session_id)
        if existing:
            if persona_id and persona_id != existing.persona_id:
                persona = self._get_persona_sync(persona_id)
                if persona:
                    with self._connect() as conn:
                        conn.execute(
                            "UPDATE sessions SET persona_id = ?, last_active_at = ? WHERE id = ?",
                            (persona_id, _utc_now_iso(), session_id),
                        )
                        row = conn.execute(
                            "SELECT * FROM sessions WHERE id = ?",
                            (session_id,),
                        ).fetchone()
                    conn.close()
                    return self._row_to_session(row)
            return existing

        resolved_persona = "holo-default"
        if persona_id and self._get_persona_sync(persona_id):
            resolved_persona = persona_id
        return self._create_session_sync(
            title="HOLO Voice Session",
            persona_id=resolved_persona,
            session_id=session_id,
        )

    def _get_session_sync(self, session_id: str) -> StoredSession | None:
        self._ensure_schema_sync()
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        conn.close()
        return self._row_to_session(row) if row else None

    def _list_sessions_sync(self, limit: int = 30) -> list[StoredSession]:
        self._ensure_schema_sync()
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM sessions ORDER BY last_active_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        conn.close()
        return [self._row_to_session(r) for r in rows]

    def _delete_session_sync(self, session_id: str) -> bool:
        self._ensure_schema_sync()
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        conn.close()
        return cur.rowcount > 0

    def _append_message_sync(
        self,
        *,
        session_id: str,
        turn_id: str,
        role: str,
        content: str,
        emotion: str = "neutral",
        intensity: float = 0.75,
        provider: str = "ollama",
    ) -> StoredMessage:
        self._ensure_schema_sync()
        now = _utc_now_iso()
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO messages (
                    session_id, turn_id, role, content, emotion, intensity, provider, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (session_id, turn_id, role, content, emotion, intensity, provider, now),
            )
            conn.execute(
                "UPDATE sessions SET last_active_at = ? WHERE id = ?",
                (now, session_id),
            )
            row = conn.execute(
                "SELECT * FROM messages WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()
        conn.close()
        return self._row_to_message(row)

    def _list_messages_sync(self, session_id: str, limit: int = 100) -> list[StoredMessage]:
        self._ensure_schema_sync()
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM (
                    SELECT * FROM messages WHERE session_id = ? ORDER BY id DESC LIMIT ?
                ) ORDER BY id ASC
                """,
                (session_id, limit),
            ).fetchall()
        conn.close()
        return [self._row_to_message(r) for r in rows]

    async def list_personas(self) -> list[PersonaConfig]:
        return await asyncio.to_thread(self._list_personas_sync)

    async def get_persona(self, persona_id: str) -> PersonaConfig | None:
        return await asyncio.to_thread(self._get_persona_sync, persona_id)

    async def create_persona(self, persona: PersonaConfig) -> PersonaConfig:
        return await asyncio.to_thread(self._create_persona_sync, persona)

    async def update_persona(
        self,
        persona_id: str,
        **fields: object,
    ) -> PersonaConfig | None:
        return await asyncio.to_thread(lambda: self._update_persona_sync(persona_id, **fields))

    async def create_session(
        self,
        title: str = "New Session",
        persona_id: str = "holo-default",
        session_id: str | None = None,
    ) -> StoredSession:
        return await asyncio.to_thread(self._create_session_sync, title, persona_id, session_id)

    async def ensure_session(
        self,
        session_id: str,
        persona_id: str | None = None,
    ) -> StoredSession:
        return await asyncio.to_thread(self._ensure_session_sync, session_id, persona_id)

    async def get_session(self, session_id: str) -> StoredSession | None:
        return await asyncio.to_thread(self._get_session_sync, session_id)

    async def list_sessions(self, limit: int = 30) -> list[StoredSession]:
        return await asyncio.to_thread(self._list_sessions_sync, limit)

    async def delete_session(self, session_id: str) -> bool:
        return await asyncio.to_thread(self._delete_session_sync, session_id)

    async def append_message(
        self,
        *,
        session_id: str,
        turn_id: str,
        role: str,
        content: str,
        emotion: str = "neutral",
        intensity: float = 0.75,
        provider: str = "ollama",
    ) -> StoredMessage:
        return await asyncio.to_thread(
            lambda: self._append_message_sync(
                session_id=session_id,
                turn_id=turn_id,
                role=role,
                content=content,
                emotion=emotion,
                intensity=intensity,
                provider=provider,
            )
        )

    async def list_messages(self, session_id: str, limit: int = 100) -> list[StoredMessage]:
        return await asyncio.to_thread(self._list_messages_sync, session_id, limit)

    def _append_tool_audit_sync(
        self,
        *,
        session_id: str,
        turn_id: str,
        approval_id: str | None,
        execution_id: str,
        call_id: str,
        idempotency_key: str,
        tool_name: str,
        permission_tier: str,
        event_type: str,
        request_hash: str,
        arguments: dict[str, object] | None = None,
        approval_status: str = "not_required",
        execution_status: str = "not_started",
        result_summary: str = "",
    ) -> StoredToolAudit:
        self._ensure_schema_sync()
        now = _utc_now_iso()
        safe_args = sanitize_audit_arguments(arguments or {})
        safe_summary = truncate_audit_summary(result_summary)
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT INTO tool_audit_log (
                    session_id, turn_id, approval_id, execution_id, call_id, idempotency_key,
                    tool_name, permission_tier, event_type, request_hash, arguments_json,
                    approval_status, execution_status, result_summary, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    session_id,
                    turn_id,
                    approval_id,
                    execution_id,
                    call_id,
                    idempotency_key,
                    tool_name,
                    permission_tier,
                    event_type,
                    request_hash,
                    safe_args,
                    approval_status,
                    execution_status,
                    safe_summary,
                    now,
                ),
            )
            row = conn.execute(
                "SELECT * FROM tool_audit_log WHERE id = ?",
                (cur.lastrowid,),
            ).fetchone()
        conn.close()
        return self._row_to_tool_audit(row)

    def _list_tool_audits_sync(
        self,
        session_id: str | None = None,
        limit: int = 100,
    ) -> list[StoredToolAudit]:
        self._ensure_schema_sync()
        with self._connect() as conn:
            if session_id:
                rows = conn.execute(
                    """
                    SELECT * FROM (
                        SELECT * FROM tool_audit_log WHERE session_id = ? ORDER BY id DESC LIMIT ?
                    ) ORDER BY id ASC
                    """,
                    (session_id, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT * FROM (
                        SELECT * FROM tool_audit_log ORDER BY id DESC LIMIT ?
                    ) ORDER BY id ASC
                    """,
                    (limit,),
                ).fetchall()
        conn.close()
        return [self._row_to_tool_audit(r) for r in rows]

    def _reconcile_uncertain_executions_sync(
        self,
        session_id: str | None = None,
    ) -> list[StoredToolAudit]:
        self._ensure_schema_sync()
        reconciled: list[StoredToolAudit] = []
        now = _utc_now_iso()
        with self._connect() as conn:
            query = """
                SELECT a.* FROM tool_audit_log a
                WHERE a.event_type = 'execution_attempt'
                  AND a.execution_status = 'started'
                  AND NOT EXISTS (
                      SELECT 1 FROM tool_audit_log r
                      WHERE r.session_id = a.session_id
                        AND r.turn_id = a.turn_id
                        AND r.execution_id = a.execution_id
                        AND r.event_type = 'execution_result'
                  )
            """
            params: tuple[object, ...] = ()
            if session_id:
                query += " AND a.session_id = ?"
                params = (session_id,)

            orphans = conn.execute(query, params).fetchall()
            for orphan in orphans:
                cur = conn.execute(
                    """
                    INSERT OR IGNORE INTO tool_audit_log (
                        session_id, turn_id, approval_id, execution_id, call_id, idempotency_key,
                        tool_name, permission_tier, event_type, request_hash, arguments_json,
                        approval_status, execution_status, result_summary, created_at
                    ) VALUES (
                        ?, ?, ?, ?, ?, ?, ?, ?, 'execution_result',
                        ?, ?, ?, 'uncertain', ?, ?
                    )
                    """,
                    (
                        orphan["session_id"],
                        orphan["turn_id"],
                        orphan["approval_id"],
                        orphan["execution_id"],
                        orphan["call_id"],
                        orphan["idempotency_key"],
                        orphan["tool_name"],
                        orphan["permission_tier"],
                        orphan["request_hash"],
                        orphan["arguments_json"],
                        orphan["approval_status"],
                        (
                            "Process terminated during execution before result completion; "
                            "not retried."
                        ),
                        now,
                    ),
                )
                if cur.lastrowid and cur.rowcount > 0:
                    row = conn.execute(
                        "SELECT * FROM tool_audit_log WHERE id = ?",
                        (cur.lastrowid,),
                    ).fetchone()
                    if row:
                        reconciled.append(self._row_to_tool_audit(row))
        conn.close()
        return reconciled

    def _save_session_note_idempotent_sync(
        self,
        *,
        session_id: str,
        idempotency_key: str,
        note: str,
    ) -> tuple[str, bool]:
        self._ensure_schema_sync()
        note_id = f"note_{uuid.uuid4().hex[:10]}"
        now = _utc_now_iso()
        with self._connect() as conn:
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO session_notes (
                    id, session_id, idempotency_key, note, created_at
                ) VALUES (?, ?, ?, ?, ?)
                """,
                (note_id, session_id, idempotency_key, truncate_audit_summary(note, 500), now),
            )
            inserted = cur.rowcount > 0
            if not inserted:
                existing = conn.execute(
                    "SELECT id FROM session_notes WHERE idempotency_key = ?",
                    (idempotency_key,),
                ).fetchone()
                if existing:
                    note_id = str(existing["id"])
        conn.close()
        return note_id, inserted

    def _list_session_notes_sync(self, session_id: str) -> list[dict[str, str]]:
        self._ensure_schema_sync()
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, session_id, idempotency_key, note, created_at
                FROM session_notes
                WHERE session_id = ?
                ORDER BY created_at ASC
                """,
                (session_id,),
            ).fetchall()
        conn.close()
        return [
            {
                "id": str(r["id"]),
                "session_id": str(r["session_id"]),
                "idempotency_key": str(r["idempotency_key"]),
                "note": str(r["note"]),
                "created_at": str(r["created_at"]),
            }
            for r in rows
        ]

    async def append_tool_audit(self, **kwargs: object) -> StoredToolAudit:
        return await asyncio.to_thread(lambda: self._append_tool_audit_sync(**kwargs))

    async def list_tool_audits(
        self,
        session_id: str | None = None,
        limit: int = 100,
    ) -> list[StoredToolAudit]:
        return await asyncio.to_thread(self._list_tool_audits_sync, session_id, limit)

    async def reconcile_uncertain_executions(
        self,
        session_id: str | None = None,
    ) -> list[StoredToolAudit]:
        return await asyncio.to_thread(self._reconcile_uncertain_executions_sync, session_id)

    async def save_session_note_idempotent(
        self,
        *,
        session_id: str,
        idempotency_key: str,
        note: str,
    ) -> tuple[str, bool]:
        return await asyncio.to_thread(
            lambda: self._save_session_note_idempotent_sync(
                session_id=session_id,
                idempotency_key=idempotency_key,
                note=note,
            )
        )

    async def list_session_notes(self, session_id: str) -> list[dict[str, str]]:
        return await asyncio.to_thread(self._list_session_notes_sync, session_id)


sqlite_store = SqliteConversationStore()
