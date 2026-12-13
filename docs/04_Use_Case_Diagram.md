# 04 — Use Case Diagram & Specifications

## 1. System Actors

| Actor | Type | Role |
| :--- | :--- | :--- |
| **Primary User** | Human | Interacts via text, voice, mouse/keyboard, and hand gestures; customizes avatar and dashboards. |
| **System Administrator / Power User** | Human | Configures AI providers, API keys, privacy/tool permissions, and display hardware output modes. |
| **AI Provider (Mock / Cloud / Local)** | External System | Generates conversational completions, embeddings, and tool-call proposals via `AIProviderPort`. |
| **External Apps & APIs** | External System | Weather, Calendar, Business Analytics feeds, and future OS/Desktop applications. |
| **Holographic Display Hardware** | External Device (Future) | Transparent OLED, Pepper's Ghost rig, or LED Fan receiving formatted projection output. |

---

## 2. Use Case Diagram

```mermaid
flowchart LR
    User(["Primary User"])
    Admin(["Power User / Configurator"])
    AIProvider(["AI Provider (Mock / LLM)"])
    ExtSys(["External APIs / OS Apps"])
    HoloHW(["Holographic Display Hardware"])

    subgraph HoloSystem["HOLO AI System Boundary"]
        direction TB
        UC1(["UC-01: Converse via Text"])
        UC2(["UC-02: Converse via Voice & Barge-In"])
        UC3(["UC-03: Control 3D Scene & HUD via Gestures"])
        UC4(["UC-04: Customize Anime Avatar & Holo Theme"])
        UC5(["UC-05: View & Manipulate Floating Dashboards"])
        UC6(["UC-06: Inspect & Manage Long-Term Memory"])
        UC7(["UC-07: Execute Approved Tool / App Action"])
        UC8(["UC-08: Configure AI Provider & Persona"])
        UC9(["UC-09: Select Holographic Display Output Profile"])
    end

    User --> UC1
    User --> UC2
    User --> UC3
    User --> UC4
    User --> UC5
    User --> UC6
    User --> UC7

    Admin --> UC8
    Admin --> UC9

    UC1 --> AIProvider
    UC2 --> AIProvider
    UC6 --> AIProvider
    UC7 --> ExtSys
    UC5 --> ExtSys
    UC9 --> HoloHW
```

---

## 3. Key Use Case Specifications

### `UC-02`: Converse via Voice & Barge-In
- **Primary Actor**: Primary User
- **Preconditions**: Microphone permission granted; Voice Client initialized; WebSocket connected.
- **Main Flow**:
  1. User begins speaking; Silero VAD detects speech onset and transitions avatar to `LISTENING`.
  2. Client streams/buffers audio until end-of-speech pause; `STTAdapter` transcribes text.
  3. `ConversationManager` loads persona + memory, streams prompt to `AIProviderPort`, and sends tokens + emotion cues back.
  4. `TTSAdapter` synthesizes audio chunks; `AnimationEngine` drives VRM lip-sync (`aa`, `ih`, `ou`, `ee`, `oh`) and expressions in `SPEAKING` state.
- **Alternative Flow (Barge-In Interruption)**:
  - At step 4, user speaks over the assistant (or shows `OPEN_PALM` gesture).
  - Silero VAD triggers `interrupt` within 120 ms -> Web Audio stops playback, `AnimationEngine` smoothly closes mouth and shifts to `LISTENING`, and backend cancels the active `asyncio` generation/TTS task.

### `UC-03`: Control 3D Scene & HUD via Hand Gestures
- **Primary Actor**: Primary User
- **Preconditions**: Webcam enabled in Gesture Engine; local Web Worker running MediaPipe `HandLandmarker`.
- **Main Flow**:
  1. User performs `PINCH` over a floating dashboard widget to grab/expand it, or `SWIPE_RIGHT` to cycle dashboard panels.
  2. Worker applies temporal stability filter (3+ consecutive frames) and emits `GestureCommand`.
  3. `DashboardManager` or `HolographicRenderingEngine` animates the requested transform smoothly.
  4. Avatar briefly acknowledges with subtle head nod/gaze shift (`REACTING` -> `IDLE`).

### `UC-07`: Execute Approved Tool / External App Action
- **Primary Actor**: Primary User
- **Preconditions**: Requested capability enabled in `ApplicationIntegrationLayer` policy.
- **Main Flow**:
  1. User asks to check calendar, open analytics chart, or (in M9) trigger a desktop action.
  2. `AIProviderPort` returns a structured `tool_call`.
  3. `ApplicationIntegrationLayer` checks permission tier (`READ_ONLY` executes immediately; `SIDE_EFFECT` prompts floating HUD confirmation card).
  4. Upon execution/approval, tool result is returned to `ConversationManager` and optionally pushes a live update to `DashboardManager`.
