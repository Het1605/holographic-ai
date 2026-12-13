# 03 — System Architecture

## 1. Architectural Philosophy

HOLO AI uses a **Modular Hexagonal (Ports & Adapters) + Event-Driven Client-Server Architecture**.

Two foundational separation boundaries govern the entire system:
1. **Presentation/3D Independence**: The `HolographicRenderingEngine`, `AvatarEngine`, and `AnimationEngine` know nothing about LLMs, SQLite, or external APIs. They consume normalized `AvatarDirective` and `HudEvent` messages from an internal client event bus.
2. **AI & Storage Independence**: The `ConversationManager` and `MemoryManager` depend strictly on abstract interfaces (`AIProviderPort`, `MemoryStorePort`, `STTAdapter`, `TTSAdapter`, `AppIntegrationAdapter`). Switching from `MockAIProvider` to OpenAI/Ollama, or from SQLite to PostgreSQL, requires zero changes to core business logic or the 3D frontend.

---

## 2. High-Level System Architecture Diagram

```mermaid
flowchart TB
    subgraph Client["Frontend Client (React 19 + TypeScript + Vite)"]
        direction TB
        Bus["Typed Client Event Bus (Zustand + Pub/Sub)"]

        subgraph Spatial3D["3D Spatial & Hologram Layer (Three.js + R3F)"]
            Holo["2. Holographic Rendering Engine\n(Shaders, Particles, Bloom, Display Profiles)"]
            Avatar["1. Avatar Engine\n(VRM Loader, Rig, Materials)"]
            Anim["3. Animation Engine\n(FSM, Blink, Gaze, Lip-Sync, SpringBones)"]
        end

        subgraph MultimodalUI["Multimodal Interaction & HUD Layer"]
            VoiceClient["4a. Voice Client\n(Web Audio, Silero VAD, AudioWorklet)"]
            Gesture["8. Gesture Recognition Engine\n(Web Worker + MediaPipe HandLandmarker)"]
            Dash["9. Dashboard Manager\n(Floating HUD Panels & Widgets)"]
        end
    end

    subgraph Transport["Local IPC / Transport Layer"]
        WS["WebSocket (/ws/session)\nStreaming Tokens, Audio, State, Tools"]
        REST["REST API (/api/v1/*)\nConfig, Memory, Dashboards, History"]
    end

    subgraph Backend["Backend Orchestrator (Python FastAPI)"]
        API["11. Backend API Gateway\n(Auth, Validation, WS Hub)"]
        Conv["6. Conversation Manager\n(Turn Loop, Persona, Barge-In Cancel)"]
        Mem["7. Memory Manager\n(Short-Term Window + FTS5/Vector RAG)"]
        VoiceServer["4b. Voice Server\n(STTAdapter / TTSAdapter)"]
        AILayer["5. AI Provider Integration Layer\n(AIProviderPort)"]
        AppLayer["10. Application Integration Layer\n(Capability-Gated Tool & OS Adapters)"]
        DB["12. Database Layer\n(SQLite + sqlite-vec / PostgreSQL)"]
    end

    subgraph Providers["Pluggable External / Local Adapters"]
        MockAI["MockAIProvider (Default Dev)"]
        CloudAI["Cloud / Local LLMs (Future)"]
        ExtTools["Weather / Calendar / OS Apps (Future)"]
    end

    Bus <--> Spatial3D
    Bus <--> MultimodalUI
    MultimodalUI <--> WS
    Dash <--> REST
    WS <--> API
    REST <--> API

    API --> Conv
    Conv <--> Mem
    Conv <--> VoiceServer
    Conv <--> AILayer
    Conv <--> AppLayer
    Mem <--> DB
    Conv <--> DB

    AILayer --> MockAI
    AILayer -.-> CloudAI
    AppLayer -.-> ExtTools
```

---

## 3. Specification of the 12 Core Modules

### 1. Avatar Engine (Frontend)
- **Responsibility**: Loads `.vrm` (`0.x`/`1.0`) anime character assets via `@pixiv/three-vrm`, normalizes skeleton bones, exposes customization hooks (model swap, outfit mesh toggles, holographic material overrides), and maintains avatar metadata.
- **Communicates With**: Receives model/material commands from `EventBus`; passes initialized `VRM` instance to `AnimationEngine` and `HolographicRenderingEngine`.

### 2. Holographic Rendering Engine (Frontend)
- **Responsibility**: Owns the Three.js scene, lighting, custom GLSL holographic shaders (Fresnel edge glow, scanlines, alpha dissolve, glitch pulse), GPU particle system, circular HUD projection rings, post-processing bloom, and `DisplayProfileManager` (Standard 2D, Pepper's Ghost 4-quadrant, Transparent OLED, Hologram Fan polar mask).
- **Communicates With**: Consumes render frames from `Three.js`/`R3F` loop and display config changes from `EventBus`.

### 3. Animation Engine (Frontend)
- **Responsibility**: Runs inside a decoupled `useFrame` animation loop (never triggering React re-renders per frame). Implements the Avatar State Machine (`IDLE`, `LISTENING`, `THINKING`, `SPEAKING`, `REACTING`, `SLEEP`), procedural blinking, micro-saccade/head-look-at, expression blending (`happy`, `sad`, `surprised`, etc.), spring-bone physics updates, and real-time audio-driven lip-sync (`aa`, `ih`, `ou`, `ee`, `oh`).
- **Communicates With**: Reads audio amplitude/viseme frames from `Voice Client`; reads state transitions and emotion tags from `EventBus`.

### 4. Voice Interaction Engine (Split Client + Server)
- **Responsibility**:
  - *Client (`4a`)*: Mic capture, Silero VAD (`@ricky0123/vad-web`) for speech start/end and instant barge-in cancellation, PCM chunk buffering, and Web Audio playback + `AnalyserNode` lip-sync tap.
  - *Server (`4b`)*: Pluggable `STTAdapter` (`faster-whisper` local / mock) and `TTSAdapter` (`kokoro-onnx` local / browser Web Speech / mock audio) returning audio + phoneme/amplitude cues.
- **Communicates With**: Streams audio/VAD events over WebSocket to `Backend API`; feeds playback amplitude to `AnimationEngine`.

### 5. AI Provider Integration Layer (Backend)
- **Responsibility**: Defines `AIProviderPort` (`stream_completion`, `embed_text`, `supports_tools`). Routes requests to `MockAIProvider` (Phase 1 default) or future adapters (`OpenAIAdapter`, `AnthropicAdapter`, `GeminiAdapter`, `OllamaAdapter`). Parses standardized output chunks (`text_delta`, `emotion_cue`, `tool_call`).
- **Communicates With**: Invoked exclusively by `ConversationManager`.

### 6. Conversation Manager (Backend)
- **Responsibility**: Orchestrates the conversational turn lifecycle: combines user input, persona config, short-term history, and retrieved long-term memories into a normalized prompt; streams AI tokens back over WebSocket; handles tool-call loops; and immediately aborts in-flight generation on `USER_INTERRUPT` (barge-in).
- **Communicates With**: `Backend API`, `MemoryManager`, `AIProviderIntegrationLayer`, `ApplicationIntegrationLayer`, and `DatabaseLayer`.

### 7. Memory Manager (Backend)
- **Responsibility**: Manages two memory tiers: (a) sliding-window short-term session history, and (b) long-term episodic/semantic memory (facts, user preferences, project notes) indexed by `FTS5` full-text search and `sqlite-vec` vector similarity. Supports explicit user inspection/deletion.
- **Communicates With**: `ConversationManager`, `AIProviderIntegrationLayer` (for embeddings, with deterministic hash-vector mock in offline mode), and `DatabaseLayer`.

### 8. Gesture Recognition Engine (Frontend Web Worker)
- **Responsibility**: Captures webcam frames at throttled intervals (e.g., 20–24 FPS) off the main thread in a Web Worker running MediaPipe `HandLandmarker`. Classifies static and dynamic gestures with temporal smoothing/debounce and emits normalized `GestureCommand` events (`PINCH_SELECT`, `OPEN_PALM_INTERRUPT`, `SWIPE_PANEL`, `ORBIT_DELTA`, `ZOOM_DELTA`).
- **Communicates With**: Emits events to `EventBus` -> consumed by `HolographicRenderingEngine`, `DashboardManager`, and `ConversationManager` (for gesture interrupt). Raw frames never leave the browser.

### 9. Dashboard Manager (Frontend + Backend Widget Feed)
- **Responsibility**: Manages floating HUD panel slots, layout presets, widget lifecycle (register, mount, minimize, pin), and real-time data subscriptions for Time/Date, Weather, Calendar, Notifications, Charts, Business Analytics, and Project Tracker widgets.
- **Communicates With**: Receives user/gesture layout commands via `EventBus`; fetches/subscribes to widget data via `REST`/`WebSocket` from `Backend API`.

### 10. Application Integration Layer (Backend)
- **Responsibility**: Provides a permission-scoped registry of external tools and future OS integrations (`WeatherTool`, `CalendarTool`, `DashboardControlTool`, and future macOS/Windows `DesktopControlAdapter`). Enforces explicit user confirmation policies for side-effecting actions.
- **Communicates With**: Invoked by `ConversationManager` when AI emits a tool call; persists audit records in `DatabaseLayer`.

### 11. Backend API (Python FastAPI)
- **Responsibility**: Exposes versioned HTTP REST endpoints (`/api/v1/*`) and the stateful `/ws/session` WebSocket hub. Handles request validation (Pydantic v2), local bearer-token auth, rate limiting, CORS, and graceful task cancellation.
- **Communicates With**: Entry point for Frontend Client; delegates to `ConversationManager`, `MemoryManager`, `DashboardManager` feeds, and `VoiceServer`.

### 12. Database Layer (Backend)
- **Responsibility**: Provides async persistence via SQLAlchemy 2.x + Repository abstractions. Defaults to local single-file **SQLite** (`WAL` mode + `FTS5` + `sqlite-vec`) and supports **PostgreSQL + `pgvector`** for commercial multi-user deployments.
- **Communicates With**: Accessed via Repository interfaces by `ConversationManager`, `MemoryManager`, `DashboardManager`, and `ApplicationIntegrationLayer`.

---

## 4. Inter-Module Communication Contract

| Channel | Mechanism | Direction | Payload Characteristics |
| :--- | :--- | :--- | :--- |
| **Client Internal** | Typed Event Bus + Zustand Stores | Bidirectional | High-frequency UI/3D directives (`avatar.state`, `gesture.event`, `dashboard.focus`). Never passes raw per-frame matrices through React state. |
| **Client 60 FPS Loop** | Mutable Refs / Direct Three.js Loop | Synchronous | `AnimationEngine` reads `AudioAnalyser` RMS/visemes and `Mouse/Gesture` target vectors directly via `useRef` inside `useFrame`. |
| **Client <-> Server (Realtime)** | WebSocket (`/ws/session`) | Bidirectional | JSON control/text envelopes (`user.text`, `assistant.token`, `avatar.directive`, `tts.viseme`, `interrupt`) + binary PCM16 frames for voice. |
| **Client <-> Server (CRUD)** | HTTPS/HTTP REST (`/api/v1/*`) | Request/Response | Session history, persona settings, avatar catalog, memory inspector CRUD, dashboard config. |
| **Server Internal** | Python Async Interfaces (Ports) | In-process Async | Typed Pydantic DTOs and `AsyncIterator` token/audio streams with `asyncio.Task` cancellation support. |
