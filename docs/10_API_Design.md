# 10 — API Design & Streaming Protocol

## 1. API Transport Strategy

HOLO AI exposes two cohesive interfaces from the FastAPI backend (`localhost:8000` in local dev):
1. **Versioned REST API (`/api/v1/*`)**: Resource management (sessions, personas, avatars, memory inspector, dashboards, display profiles, health/diagnostics).
2. **Bidirectional WebSocket (`/ws/session`)**: Low-latency, full-duplex streaming for user messages, AI token streaming, avatar state/emotion directives, voice PCM16 audio frames, TTS audio chunks, tool approvals, and barge-in cancellation.

*Note on WebRTC*: Reserved for Milestone 10 / commercial remote deployments requiring UDP media transport; local WebSocket binary frames achieve < 15 ms loopback latency on macOS without STUN/TURN complexity.

---

## 2. REST API Endpoints (`/api/v1`)

All endpoints require `Authorization: Bearer <local-session-token>` (except `/health`).

### 2.1 System & Configuration
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Returns backend liveness, active AI provider mode (`mock` / `cloud` / `local`), active STT/TTS adapters, and DB status. |
| `GET` | `/api/v1/config/providers` | Lists available `AIProviderPort` adapters, current active adapter, and non-secret capability flags. |
| `PATCH` | `/api/v1/config/providers` | Switches active provider profile (`mock`, `ollama`, `openai`, `anthropic`, `gemini`) without restarting server. |
| `GET` | `/api/v1/config/display-profiles` | Returns supported holographic display output profiles (`STANDARD_2D`, `PEPPERS_GHOST_QUAD`, `TRANSPARENT_OLED`, `HOLO_FAN_POLAR`). |

### 2.2 Avatars & Personas
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/avatars` | Lists installed `.vrm` anime avatar profiles and holographic shader defaults. |
| `POST` | `/api/v1/avatars` | Registers a new local `.vrm` avatar profile (metadata + tint/opacity/bloom settings). |
| `PATCH` | `/api/v1/avatars/{avatar_id}` | Updates holographic tint, glow intensity, or customization toggles. |
| `GET` | `/api/v1/personas` | Lists assistant personalities (system prompt, tone, voice ID, default avatar). |
| `POST` | `/api/v1/personas` | Creates or clones a persona. |
| `PATCH` | `/api/v1/personas/{persona_id}` | Updates persona configuration. |

### 2.3 Conversations & Messages
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/sessions` | Paginated list of conversation sessions ordered by `last_active_at`. |
| `POST` | `/api/v1/sessions` | Creates a new session bound to a `persona_id`. |
| `GET` | `/api/v1/sessions/{session_id}/messages` | Retrieves ordered message history with emotion tags and modality metadata. |
| `DELETE` | `/api/v1/sessions/{session_id}` | Deletes a session and cascades message removal. |

### 2.4 Long-Term Memory Inspector
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/memories` | Searches/lists long-term memory items (`?q=...&category=...&limit=20`). |
| `POST` | `/api/v1/memories` | Manually pins/adds a persistent user fact or project context note. |
| `PATCH` | `/api/v1/memories/{memory_id}` | Edits content, importance score, or pin status. |
| `DELETE` | `/api/v1/memories/{memory_id}` | Soft/hard-deletes a memory item and removes its vector & FTS5 index entry. |

### 2.5 Dashboards & Widgets
| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/dashboards/active` | Returns active layout and positioned floating widgets. |
| `PUT` | `/api/v1/dashboards/{layout_id}` | Saves spatial coordinates, visibility, and widget configs. |
| `GET` | `/api/v1/widgets/{widget_type}/data` | Fetches current widget telemetry (clock/weather/calendar/analytics/projects) using mock or connected sources. |

---

## 3. WebSocket Streaming Protocol (`/ws/session`)

Connection URL: `ws://127.0.0.1:8000/ws/session?session_id=<uuid>&token=<local-token>`

### 3.1 JSON Envelope Schema
Every text WebSocket frame uses a versioned envelope:

```json
{
  "v": 1,
  "type": "assistant.token",
  "turn_id": "turn_01J...",
  "ts": "2026-12-13T07:30:00.120Z",
  "payload": {}
}
```

### 3.2 Client -> Server Messages
| `type` | Payload Fields | Purpose |
| :--- | :--- | :--- |
| `user.message` | `{ "text": string, "modality": "text" \| "voice", "client_context": { "active_widgets": string[] } }` | Submits user prompt for a new conversational turn. |
| `voice.audio_end` | `{ "sample_rate": 16000, "duration_ms": number }` | Signals Silero VAD end-of-speech after binary PCM16 frames. |
| `session.interrupt` | `{ "reason": "vad_barge_in" \| "gesture_stop" \| "ui_cancel" }` | Immediately cancels active AI generation & TTS synthesis for current `turn_id`. |
| `tool.approval_response` | `{ "call_id": string, "approved": boolean }` | Approves or denies a `SIDE_EFFECT` tool execution prompt. |
| `avatar.gesture_feedback` | `{ "gesture": string, "target_widget_id"?: string }` | Optional telemetry notifying backend of spatial UI context changes. |

### 3.3 Server -> Client Messages
| `type` | Payload Fields | Purpose |
| :--- | :--- | :--- |
| `avatar.directive` | `{ "state": "IDLE"\|"LISTENING"\|"THINKING"\|"SPEAKING"\|"REACTING", "emotion": string, "intensity": float }` | Synchronizes VRM AnimationEngine FSM and facial expression target. |
| `assistant.token` | `{ "delta": string, "is_final": boolean, "provider": string }` | Streams response text delta to chat overlay / subtitle HUD. |
| `tts.chunk_meta` | `{ "chunk_index": int, "mime": "audio/wav"\|"audio/pcm", "visemes": [{"t": float, "v": "aa"\|"ih"\|"ou"\|"ee"\|"oh"}] }` | Precedes binary TTS audio frame or drives browser speech lip-sync cues. |
| `tool.approval_request` | `{ "call_id": string, "tool_name": string, "summary": string, "permission_tier": "SIDE_EFFECT" }` | Prompts HUD confirmation card before executing sensitive action. |
| `dashboard.widget.update` | `{ "widget_type": string, "action": "open"\|"update"\|"focus"\|"close", "data": object }` | Allows AI or backend events to open/update floating holographic panels. |
| `session.interrupted` | `{ "turn_id": string }` | Confirms backend task cancellation completed cleanly. |
| `error` | `{ "code": string, "message": string, "recoverable": boolean }` | Structured non-fatal or fatal turn error. |

### 3.4 Binary WebSocket Frames
- **Client -> Server**: `0x01` prefix byte + raw `16 kHz, mono, 16-bit PCM` audio chunks captured while VAD indicates speech.
- **Server -> Client**: `0x02` prefix byte + raw synthesized TTS audio chunk corresponding to the latest `tts.chunk_meta` frame.

---

## 4. `AIProviderPort` Internal Python Contract

```python
class AIProviderPort(Protocol):
    provider_id: str

    async def stream_completion(
        self,
        messages: list[ChatMessage],
        tools: list[ToolSchema],
        persona: PersonaConfig,
        cancel_event: asyncio.Event,
    ) -> AsyncIterator[AIStreamChunk]: ...

    async def embed_text(self, texts: list[str]) -> list[list[float]]: ...
```

- **`MockAIProvider`** implements this exact `Protocol`, yielding realistic character-by-character token streams, simulated `[emotion:happy]` cues, deterministic 384-d hash embeddings, and scripted mock tool calls (weather/project dashboard triggers) for zero-cost development.
