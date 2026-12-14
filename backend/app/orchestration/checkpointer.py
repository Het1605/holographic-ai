from pathlib import Path

import aiosqlite
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver


def build_strict_serde() -> JsonPlusSerializer:
    """
    Configure LangGraph checkpoint serializer strictly for JSON/msgpack primitives:
    no pickle fallback and no arbitrary module class deserialization.
    """
    return JsonPlusSerializer(
        pickle_fallback=False,
        allowed_json_modules=None,
        allowed_msgpack_modules=(),
    )


async def open_sqlite_checkpointer(
    db_path: Path,
) -> tuple[aiosqlite.Connection, AsyncSqliteSaver]:
    """Open WAL-configured SQLite checkpointer sharing HOLO AI's database safely."""
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = await aiosqlite.connect(str(db_path), timeout=15.0)
    await conn.execute("PRAGMA foreign_keys = ON;")
    await conn.execute("PRAGMA journal_mode = WAL;")
    await conn.execute("PRAGMA busy_timeout = 5000;")
    await conn.execute("PRAGMA synchronous = NORMAL;")

    checkpointer = AsyncSqliteSaver(conn, serde=build_strict_serde())
    await checkpointer.setup()
    return conn, checkpointer


async def close_sqlite_checkpointer(conn: aiosqlite.Connection | None) -> None:
    """Close the async SQLite checkpoint connection cleanly."""
    if conn is not None:
        await conn.close()
