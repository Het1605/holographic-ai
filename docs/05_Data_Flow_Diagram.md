# 05 — Data Flow Diagrams (DFD)

## 1. Level 0 — Context Diagram

Shows all external entities interacting with the **HOLO AI** system boundary and the data exchanged across boundaries.

```mermaid
flowchart LR
    User(["User\n(Voice, Text, Mouse/KB, Webcam)"])
    AI(["AI Provider\n(Mock / Cloud / Local LLM)"])
    ExtAPIs(["External Services\n(Weather, Calendar, Analytics)"])
    DesktopOS(["Host OS / Apps\n(Future M9)"])
    Display(["Display Output\n(Monitor / Holo Hardware M10)"])

    HOLO(("0.0\nHOLO AI\nPlatform"))

    User -- "Mic Audio, Text Prompt, Mouse/KB, Webcam Frames" --> HOLO
    HOLO -- "3D Avatar Video, Hologram HUD, TTS Audio" --> User

    HOLO -- "Sanitized Prompt + Memory Context + Tool Schemas" --> AI
    AI -- "Streamed Tokens, Emotion Cues, Tool Calls" --> HOLO

    HOLO -- "API Queries (Weather/Calendar/Metrics)" --> ExtAPIs
    ExtAPIs -- "JSON Telemetry & Events" --> HOLO

    HOLO -- "Permissioned OS Commands" --> DesktopOS
    DesktopOS -- "Execution Status" --> HOLO

    HOLO -- "Formatted Projection Framebuffer" --> Display
```

---

## 2. Level 1 — Internal System Data Flow

Details how multimodal inputs move through processing engines, state stores, and render pipelines without crossing boundaries unnecessarily (notice webcam video stays exclusively inside Process `2.0` on the client).

```mermaid
flowchart TB
    UserIn(["User Input:\nMic / Text / Mouse / Webcam"])

    P1(("1.0\nVoice Capture\n& VAD/STT"))
    P2(("2.0\nLocal Gesture\nWorker (MediaPipe)"))
    P3(("3.0\nConversation &\nPrompt Orchestrator"))
    P4(("4.0\nMemory Retrieval\n& Extraction"))
    P5(("5.0\nAI Provider\nAdapter (Mock/LLM)"))
    P6(("6.0\nTool & App\nDispatcher"))
    P7(("7.0\nTTS & Lip-Sync\nSynthesizer"))
    P8(("8.0\nAvatar, Animation &\nHolo Render Engine"))
    P9(("9.0\nDashboard &\nHUD Manager"))

    D1[("D1: Sessions &\nMessages (SQLite)")]
    D2[("D2: Long-Term\nMemory (FTS5 + vec)")]
    D3[("D3: Settings, Personas\n& Avatar Profiles")]
    D4[("D4: Tool Audit &\nWidget Cache")]

    UserIn -- "Raw Mic PCM" --> P1
    UserIn -- "Webcam Frames\n(Never leaves browser)" --> P2
    UserIn -- "Typed Text" --> P3
    UserIn -- "Mouse/KB Events" --> P9

    P1 -- "Transcribed Text +\nVAD Barge-In Signal" --> P3
    P2 -- "Semantic Gesture\nCommands" --> P8
    P2 -- "Panel Navigation\nGestures" --> P9
    P2 -- "Open Palm Interrupt" --> P3

    P3 <--> D1
    P3 <-- "Persona & Model Config" --> D3
    P3 -- "Query Context" --> P4
    P4 <--> D2
    P4 -- "Top-K Relevant Memories" --> P3

    P3 -- "Structured Turn Payload" --> P5
    P5 -- "Token Stream + Emotion +\nTool Calls" --> P3

    P3 -- "Tool Execution Request" --> P6
    P6 <--> D4
    P6 -- "Tool Result" --> P3
    P6 -- "Live Widget Data" --> P9

    P3 -- "Assistant Text + Emotion" --> P7
    P7 -- "TTS Audio + Viseme Cues" --> P8
    P3 -- "FSM State (THINKING/SPEAKING)" --> P8

    P8 -- "60 FPS WebGL2 Frames" --> OutDisplay(["Display Output"])
    P9 -- "HUD Overlay + Charts" --> OutDisplay
```

---

## 3. Data Privacy & Latency Boundaries

1. **Webcam Frames**: Consumed strictly inside `2.0` (browser Web Worker) in transient GPU/WASM memory and discarded immediately after extracting 21 hand landmarks. Zero image frames are transmitted to the backend or written to disk.
2. **Silence Filtering**: `1.0` uses Silero VAD on the client so background room noise is never transmitted to STT or persisted.
3. **Lip-Sync Hot Path**: Audio playback and `AnalyserNode` viseme extraction run directly in the client Web Audio + Three.js render loop (`7.0` -> `8.0`) to avoid round-trip jitter.
