# 15 — Development Roadmap (Milestones 1–10)

## 1. Milestone Sequence Overview

```mermaid
flowchart LR
    M1["M1: Holo Interface"] --> M2["M2: 3D Anime Avatar"]
    M2 --> M3["M3: Avatar Animation"]
    M3 --> M4["M4: Voice Interaction"]
    M4 --> M5["M5: AI Integration"]
    M1 --> M5
    M5 --> M6["M6: Memory System"]
    M1 --> M7["M7: Gesture Recognition"]
    M5 --> M8["M8: Interactive Dashboards"]
    M7 --> M8
    M6 --> M9["M9: App Integrations"]
    M8 --> M9
    M1 --> M10["M10: Hardware Compatibility"]
    M8 --> M10
```

---

## 2. Detailed Milestone Specifications

### Milestone 1: Holographic Interface
- **Objectives**: Establish the React + TypeScript + Vite + Three.js/R3F frontend scaffold, dark cybernetic HUD shell, glowing cyan/blue shaders, particles, circular rings, and initial FastAPI health + `MockAIProvider` chat loop.
- **Deliverables**:
  - `HolographicRenderingEngine` (Fresnel pedestal, rotating orbital HUD rings, GPU particle field, selective Bloom).
  - Responsive dark HUD chrome with text input bar (`Cmd+K`) and basic floating placeholder panels.
  - FastAPI `/api/v1/health` + `/ws/session` echo/mock streaming endpoint.
- **Dependencies**: None (greenfield start).
- **Acceptance Criteria**:
  - Interface maintains >= 60 FPS on MacBook Air M3 at `1920x1080`.
  - User can send text messages and receive streamed mock responses without API keys.
  - Clean `tsc` + `ruff` checks; total disk footprint < 600 MB.
- **Technical Challenges**: Balancing selective WebGL bloom and glassmorphic `backdrop-filter` blur without hurting Apple Silicon GPU fill-rate.

### Milestone 2: 3D Anime Avatar Integration
- **Objectives**: Integrate `AvatarEngine` supporting Japanese anime-style `.vrm` (`0.x` and `1.0`) characters with holographic shader styling and appearance customization.
- **Deliverables**:
  - `VrmLoaderService` using `@pixiv/three-vrm`.
  - Custom holographic material enhancer (cyan rim-light, subtle scanline overlay, opacity/tint sliders while preserving anime eyes/hair readability).
  - Avatar switcher UI supporting >= 2 sample `.vrm` models + accessory/material toggles.
- **Dependencies**: Milestone 1.
- **Acceptance Criteria**:
  - VRM 0.x and 1.0 models load with correct orientation, normalized proportions, and zero WebGL shader warnings.
  - Avatar appearance settings persist across browser reloads.
- **Technical Challenges**: Preserving expressive anime MToon/cel shading aesthetics while layering translucent holographic rim and scanline effects.

### Milestone 3: Avatar Animation
- **Objectives**: Implement `AnimationEngine` decoupled from React re-renders, driving procedural life-like anime motion, facial expressions, and audio-driven lip-sync hooks.
- **Deliverables**:
  - `AvatarStateMachine` (`BOOTING`, `IDLE`, `LISTENING`, `THINKING`, `SPEAKING`, `REACTING`, `SLEEP`).
  - Procedural blink generator, subtle chest breathing, damped mouse/camera head-look-at, and VRM spring-bone hair/outfit physics.
  - Facial expression blender (`happy`, `sad`, `angry`, `relaxed`, `surprised`) + `LipSyncVisemeDriver` (`aa`, `ih`, `ou`, `ee`, `oh`) testable via sample audio buffer.
- **Dependencies**: Milestone 2.
- **Acceptance Criteria**:
  - Zero `React.setState` calls inside `useFrame`; frame times remain <= 16.7 ms.
  - Expression transitions blend smoothly without mouth/eye clipping.
- **Technical Challenges**: Coordinating VRM `ExpressionManager` blink weights with emotion presets (e.g., `happy` closed-eye smile vs. blink) to prevent mesh distortion.

### Milestone 4: Voice Interaction
- **Objectives**: Deliver full-duplex microphone input, Silero VAD, local STT/TTS adapters, real-time lip-sync, and sub-120 ms barge-in interruption.
- **Deliverables**:
  - Client `VoiceInteractionClient` with `@ricky0123/vad-web` and Web Audio `AnalyserNode` lip-sync feed.
  - Backend `STTAdapter` (`faster-whisper base` + Web Speech fallback) and `TTSAdapter` (`kokoro-onnx` + browser SpeechSynthesis fallback).
  - End-to-end `session.interrupt` cancellation across client audio and backend async streams.
- **Dependencies**: Milestone 3.
- **Acceptance Criteria**:
  - Speaking while HOLO AI is talking stops TTS audio and transitions avatar to `LISTENING` in <= 120 ms.
  - Lip-sync mouth shapes track TTS syllables cleanly.
- **Technical Challenges**: Preventing acoustic echo (speaker TTS output triggering microphone VAD) via WebRTC/browser echo cancellation (`echoCancellation: true`) and VAD threshold tuning.

### Milestone 5: AI Integration (Provider-Independent Core)
- **Objectives**: Build `ConversationManager` and `AIProviderIntegrationLayer` with full persona support, tool-calling protocol, and swappable adapters.
- **Deliverables**:
  - `AIProviderPort` contract + production-ready `MockAIProvider` (scripted scenarios, emotion tags, tool simulations).
  - Adapter stubs/implementations for OpenAI-compatible, Anthropic, Gemini, and local Ollama (disabled unless user configures credentials).
  - Persona manager CRUD + SQLite session/message history persistence.
- **Dependencies**: Milestone 1 (can progress in parallel with M4).
- **Acceptance Criteria**:
  - Switching provider profiles between `mock` and an LLM adapter requires zero frontend or `ConversationManager` code changes.
  - Assistant responses emit structured emotion tags that drive `AvatarEngine` expressions.
- **Technical Challenges**: Normalizing inconsistent streaming tool-call and emotion-metadata formats across different LLM vendors behind one strict `AIProviderPort`.

### Milestone 6: Memory System
- **Objectives**: Implement `MemoryManager` with short-term context budgeting and persistent hybrid keyword + vector long-term memory.
- **Deliverables**:
  - SQLite `FTS5` + `sqlite-vec` repositories via SQLAlchemy.
  - Background memory extraction pipeline (stores user preferences, project facts) + hybrid RRF retrieval.
  - HUD Memory Inspector panel allowing users to view, pin, edit, or delete memories.
- **Dependencies**: Milestone 5.
- **Acceptance Criteria**:
  - Assistant recalls user facts across separate sessions.
  - Deleting a memory in UI immediately removes it from both SQLite tables and subsequent prompt context.
- **Technical Challenges**: Designing lightweight, accurate memory extraction without triggering extra expensive LLM calls per turn, and providing deterministic offline embeddings in mock mode.

### Milestone 7: Gesture Recognition
- **Objectives**: Add privacy-preserving webcam hand tracking in a Web Worker using MediaPipe `HandLandmarker`.
- **Deliverables**:
  - `GestureRecognitionWorker` (`@mediapipe/tasks-vision`) running off the main thread.
  - Gesture classifier (`PINCH_SELECT`, `OPEN_PALM_STOP`, `SWIPE_LEFT/RIGHT`, `TWO_HAND_SPREAD`, `INDEX_ORBIT`) with temporal debouncing.
  - Opt-in camera toggle + live wireframe hand feedback widget in corner HUD.
- **Dependencies**: Milestone 1 (3D scene) & Milestone 3 (`REACTING` animation state).
- **Acceptance Criteria**:
  - Gesture inference runs at >= 20 FPS without dropping 3D canvas below 60 FPS.
  - Zero webcam frames leave the browser or touch disk.
- **Technical Challenges**: Eliminating gesture jitter and false positives when hands enter/exit camera frame or under variable room lighting.

### Milestone 8: Interactive Dashboards
- **Objectives**: Build `DashboardManager` and a suite of floating, responsive, AI-controllable holographic widgets.
- **Deliverables**:
  - Spatial HUD panel host (drag, pin, collapse, glassmorphic glow, gesture navigation).
  - Widgets: Time/Date, Weather, Calendar Agenda, Notification Feed, Interactive Charts, Business Analytics KPIs, Project Status Tracker.
  - AI tool bindings (`open_widget`, `update_widget_data`) + mock telemetry generators.
- **Dependencies**: Milestones 5 & 7.
- **Acceptance Criteria**:
  - User can manipulate panels via mouse, keyboard, and hand gestures.
  - Asking the assistant about project status or analytics opens/focuses the corresponding widget.
- **Technical Challenges**: Maintaining visual legibility of dense data charts inside translucent dark cyan HUD frames across varied screen resolutions.

### Milestone 9: External Application Integrations & Desktop Shell
- **Objectives**: Introduce `ApplicationIntegrationLayer` capability-gated OS/app adapters and wrap HOLO AI in a lightweight Tauri v2 native desktop shell.
- **Deliverables**:
  - Tauri v2 macOS (`arm64`) desktop wrapper bundling React UI + Python FastAPI sidecar.
  - Permission-tiered `ToolRegistry` (`READ_ONLY` vs. `SIDE_EFFECT` with HUD approval card + `TOOL_AUDIT_LOG`).
  - Initial safe integrations (e.g., Calendar/Weather providers, approved local app launch/media control).
- **Dependencies**: Milestones 6 & 8.
- **Acceptance Criteria**:
  - `SIDE_EFFECT` OS actions never execute without explicit user click/pinch confirmation.
  - Tauri desktop bundle stays compact (< 300 MB excluding optional local voice models).
- **Technical Challenges**: Managing Python FastAPI sidecar lifecycle cleanly inside Tauri (port discovery, graceful shutdown, macOS permissions for mic/cam/automation).

### Milestone 10: Hardware Compatibility & Commercial Polish
- **Objectives**: Prepare `DisplayProfileManager` and packaging architecture for physical holographic display devices and commercial multi-user/kiosk deployment.
- **Deliverables**:
  - Production-calibrated `PEPPERS_GHOST_QUAD`, `TRANSPARENT_OLED`, and `HOLO_FAN_POLAR` render profiles with keystone/mirror/aspect calibration controls.
  - Multi-monitor borderless output window mode + optional WebRTC media transport profile.
  - PostgreSQL + `pgvector` deployment verification & commercial license compliance bundle.
- **Dependencies**: Milestones 1 & 8 (and M9 for native multi-display output).
- **Acceptance Criteria**:
  - Output modes render cleanly on secondary displays with pure `#000000` black floor for optical transparency/Pepper's Ghost reflection.
  - Application passes automated full-stack CI suite under both SQLite and PostgreSQL backends.
- **Technical Challenges**: Optical calibration differences across third-party holographic hardware (brightness curves, radial distortion on LED fans, acrylic reflection inversion).
