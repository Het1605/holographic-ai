# 06 — Entity-Relationship (ER) Diagram & Data Model

## 1. Storage Philosophy

HOLO AI uses **SQLite** (in `WAL` mode) with **FTS5** and **`sqlite-vec`** for local-first persistence, abstracted behind SQLAlchemy 2.x Repositories so multi-tenant commercial deployments can swap seamlessly to **PostgreSQL + `pgvector`** via `DATABASE_URL`.

All primary keys use UUIDv7/UUIDv4 strings for future cloud synchronization compatibility without integer ID collisions.

---

## 2. Entity-Relationship Diagram

```mermaid
erDiagram
    USER_PROFILE ||--o{ CONVERSATION_SESSION : "owns"
    USER_PROFILE ||--o{ MEMORY_ITEM : "has"
    USER_PROFILE ||--o{ DASHBOARD_LAYOUT : "configures"
    USER_PROFILE ||--o{ TOOL_AUDIT_LOG : "approves"

    ASSISTANT_PERSONA ||--o{ CONVERSATION_SESSION : "guides"
    AVATAR_PROFILE ||--o{ ASSISTANT_PERSONA : "visualizes"

    CONVERSATION_SESSION ||--o{ MESSAGE : "contains"
    MESSAGE ||--o{ TOOL_AUDIT_LOG : "triggers"
    CONVERSATION_SESSION ||--o{ MEMORY_ITEM : "source_of"

    MEMORY_ITEM ||--|| MEMORY_EMBEDDING : "indexed_by"
    DASHBOARD_LAYOUT ||--o{ DASHBOARD_WIDGET : "places"

    USER_PROFILE {
        string id PK
        string display_name
        string active_persona_id FK
        string active_display_profile
        json preferences_json
        datetime created_at
        datetime updated_at
    }

    AVATAR_PROFILE {
        string id PK
        string name
        string vrm_file_path
        string vrm_version
        string holo_tint_hex
        float holo_opacity
        float bloom_intensity
        json customization_json
        datetime created_at
    }

    ASSISTANT_PERSONA {
        string id PK
        string name
        string system_prompt
        string default_avatar_id FK
        string voice_provider_id
        string voice_id
        string ai_provider_profile
        float temperature
        json expression_mapping_json
        datetime created_at
    }

    CONVERSATION_SESSION {
        string id PK
        string user_id FK
        string persona_id FK
        string title
        string status
        datetime started_at
        datetime last_active_at
    }

    MESSAGE {
        string id PK
        string session_id FK
        string role
        text content
        string emotion_tag
        string input_modality
        int token_count
        string provider_used
        datetime created_at
    }

    MEMORY_ITEM {
        string id PK
        string user_id FK
        string source_session_id FK
        string category
        text content
        float importance_score
        boolean is_pinned
        boolean is_deleted
        datetime last_accessed_at
        datetime created_at
    }

    MEMORY_EMBEDDING {
        string memory_id PK, FK
        string embedding_model
        int dimensions
        blob vector_blob
        datetime indexed_at
    }

    DASHBOARD_LAYOUT {
        string id PK
        string user_id FK
        string name
        boolean is_active
        string display_profile
        datetime updated_at
    }

    DASHBOARD_WIDGET {
        string id PK
        string layout_id FK
        string widget_type
        string title
        string anchor_zone
        float pos_x
        float pos_y
        float pos_z
        json config_json
        boolean is_visible
    }

    TOOL_AUDIT_LOG {
        string id PK
        string user_id FK
        string message_id FK
        string tool_name
        string permission_tier
        json arguments_json
        string approval_status
        string execution_status
        text result_summary
        datetime executed_at
    }
```

---

## 3. Key Indexing & Memory Retrieval Design

1. **FTS5 Virtual Table (`memory_fts`)**: Mirrors `MEMORY_ITEM.content` and `category` via SQLite triggers for instant exact keyword / BM25 recall without running an embedding model.
2. **Vector Table (`memory_vec` via `sqlite-vec`)**: Stores normalized float32 vectors (`384` dims for lightweight local embeddings or deterministic hash vectors in mock mode).
3. **Hybrid Reciprocal Rank Fusion (RRF)**: `MemoryManager` queries top-10 from `FTS5` and top-10 from `sqlite-vec`, merges scores with `importance_score` and recency decay, and filters `is_deleted = false`.
4. **Retention & Privacy**: `TOOL_AUDIT_LOG` stores sanitized argument summaries (redacting tokens/secrets), and users can hard-delete any `MEMORY_ITEM` via `DELETE /api/v1/memories/{id}` (cascading to `MEMORY_EMBEDDING` and `memory_fts`).
