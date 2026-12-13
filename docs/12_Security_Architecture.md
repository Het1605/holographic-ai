# 12 — Security & Privacy Architecture

## 1. Security Threat Model

Even as a local-first workstation application, HOLO AI handles sensitive assets: microphone audio, webcam video, personal conversation history, long-term memory facts, future LLM API keys, and future OS/application control tools.

| Threat Vector | Risk Level | Mitigation Strategy |
| :--- | :--- | :--- |
| **Unauthorized local process accessing FastAPI/WS** | High | Bind to `127.0.0.1` only by default; enforce per-launch random `Bearer` session token; strict CORS allowlist (`localhost` Vite / `tauri://localhost`). |
| **Prompt Injection triggering OS/Tool actions** | Critical | `ApplicationIntegrationLayer` categorizes tools into `READ_ONLY`, `WORKSPACE_WRITE`, and `SIDE_EFFECT` (OS/app control). `SIDE_EFFECT` actions require explicit out-of-band human confirmation via HUD modal—never auto-executed from AI text alone. |
| **Webcam / Microphone Spying or Leak** | High | Explicit opt-in toggles with visible hardware-active indicator in top HUD. Webcam frames processed strictly inside browser `GestureRecognitionWorker` and discarded per frame (never sent to backend or saved). |
| **API Key / Credential Leakage** | High | Future provider keys stored in macOS Keychain / OS Secret Store (or `.env` excluded via `.gitignore` in dev), never returned in REST responses, never logged, and never exposed to the React frontend bundle. |
| **Malicious `.vrm` or Widget Plugin Code** | Medium | VRM files loaded strictly as glTF binary meshes/textures via `@pixiv/three-vrm` (no script execution inside VRM). Dashboard widgets use declarative React/JSON schemas—no `eval()` or arbitrary remote script injection. |
| **Long-Term Memory Poisoning / Privacy Over-Retention** | Medium | Memory Inspector UI gives user full visibility, edit, and hard-delete (`DELETE /api/v1/memories/{id}`) rights over extracted facts. |

---

## 2. Security Controls by Layer

### 2.1 Transport & IPC Security
- **Loopback Binding**: Uvicorn binds `127.0.0.1:8000` (not `0.0.0.0`) in local mode so devices on public Wi-Fi cannot probe the API.
- **Origin & Token Check**: WebSocket handshake validates both `Origin` header and session token before accepting frames.
- **Future Remote/Commercial Mode (M10)**: Enforces TLS 1.3 (`wss://` + `https://`), short-lived JWTs, and RBAC user scoping on all DB queries (`WHERE user_id = :current_user`).

### 2.2 AI Provider Boundary & Data Minimization
- **Provider Isolation**: Frontend never holds LLM secrets; all provider calls flow through `AIProviderPort` on the backend.
- **Context Scrubbing**: Before sending prompts to external cloud providers (when enabled in M5+), `ConversationManager` strips internal local file paths, system tokens, and disabled memory categories.
- **Zero-Cost Safe Mode**: Default `MockAIProvider` guarantees zero external network egress during development and offline operation.

### 2.3 Tool & Application Integration Sandboxing
- **Allowlist Registry**: Only explicitly registered Pydantic-typed tools exist in `ToolRegistry` (no raw shell `eval` tool).
- **Path & Command Scoping**: Future M9 desktop actions use OS-sanctioned bridges (e.g., macOS AppleScript/Shortcuts allowlist or Tauri scoped commands) with immutable `TOOL_AUDIT_LOG` entries.

### 2.4 Data at Rest
- Local SQLite database resides in user-scoped app data (`~/Library/Application Support/HoloAI/` or `./data/` in dev) with `0600` file permissions.
- Commercial enterprise deployments support SQLCipher / disk encryption and PostgreSQL TLS + row-level isolation.
