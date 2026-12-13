# 17 — Architecture Decision Records (ADR)

## `ADR-001`: Use Three.js + React Three Fiber instead of Babylon.js or Unreal Engine
- **Status**: Accepted
- **Context**: HOLO AI requires a stylized 3D anime avatar, glowing holographic shaders, and responsive floating UI dashboards on a MacBook Air M3 with ~44 GB free storage.
- **Decision**: Use **Three.js + React Three Fiber (`@react-three/fiber`)** paired with React 19 + TypeScript + Vite.
- **Alternatives Rejected**:
  - *Unreal Engine*: Multi-gigabyte installation (~20–40+ GB) violates the 44 GB storage constraint and adds unneeded complexity.
  - *Babylon.js*: Larger baseline bundle (~350+ KB gzipped vs. ~185 KB for Three.js) and weaker native ecosystem for Japanese anime VRM avatars.
- **Consequences**: Smaller footprint, direct React HUD integration, custom GLSL control; requires strict discipline to keep per-frame updates inside `useFrame` refs rather than React `setState`.

---

## `ADR-002`: Standardize on VRM (`@pixiv/three-vrm`) over `met4citizen/TalkingHead`
- **Status**: Accepted
- **Context**: The avatar must be a customizable Japanese anime-style 3D character with idle motion, blinking, expressions, hair/cloth physics, and lip-sync.
- **Decision**: Adopt **VRM `0.x`/`1.0`** via **`@pixiv/three-vrm`** and **`@pixiv/three-vrm-animation`** (MIT), adapting phoneme/audio lip-sync algorithms directly inside `AnimationEngine`.
- **Alternatives Rejected**:
  - *`met4citizen/TalkingHead` as core runtime*: Expects Mixamo-rigged GLB + ARKit morph targets and forces manual Blender conversion of VRoid/anime `.vrm` models.
- **Consequences**: Direct compatibility with thousands of anime VRM tools/models, built-in spring-bone physics, and normalized expression/viseme APIs (`aa`, `ih`, `ou`, `ee`, `oh`).

---

## `ADR-003`: Provider-Independent `AIProviderPort` with Built-In `MockAIProvider`
- **Status**: Accepted
- **Context**: AI provider selection, pricing, and token optimization are deferred; UI, 3D avatar, voice, and dashboards must be built without paid API usage.
- **Decision**: Enforce a Hexagonal `AIProviderPort` protocol in Python with a first-class `MockAIProvider` supporting streaming tokens, emotion cues, mock tool calls, and deterministic embeddings.
- **Consequences**: Zero API costs during M1–M4 and CI; switching to OpenAI, Anthropic, Gemini, or local Ollama later requires adding one adapter without altering UI or orchestration code.

---

## `ADR-004`: SQLite (`WAL` + `FTS5` + `sqlite-vec`) Abstracted for Future PostgreSQL
- **Status**: Accepted
- **Context**: Initial app must run locally with minimal setup and disk usage while remaining commercially scalable.
- **Decision**: Use **SQLite + FTS5 + `sqlite-vec`** via SQLAlchemy 2.x async Repositories, with configuration-driven switching to **PostgreSQL + `pgvector`**.
- **Consequences**: Zero daemon overhead (< 50 MB local footprint) while preserving relational + vector + full-text memory search parity with cloud PostgreSQL.

---

## `ADR-005`: Exclude Open WebUI Code and GPL-3.0 Piper Core Dependencies
- **Status**: Accepted
- **Context**: HOLO AI is planned as a commercial software platform.
- **Decision**: Prohibit copying/forking `open-webui/open-webui` (custom license restricts branding removal >50 users) and avoid bundling `OHF-Voice/piper1-gpl` (`GPL-3.0`) in the core runtime. Use MIT/Apache-2.0/ISC packages (`FastAPI`, `faster-whisper`, `kokoro-onnx`, `@ricky0123/vad-web`).
- **Consequences**: Clean commercial IP posture with no viral copyleft obligations or white-label user caps.

---

## `ADR-006`: Isolate MediaPipe Hand Tracking in a Dedicated Browser Web Worker
- **Status**: Accepted
- **Context**: Webcam hand landmarking must run locally for privacy without dropping 3D holographic rendering below 60 FPS.
- **Decision**: Run `@mediapipe/tasks-vision` `HandLandmarker` inside a Web Worker emitting debounced `GestureCommand` events over `EventBus`.
- **Consequences**: Main UI/WebGL thread remains responsive; raw webcam frames never leave browser memory.

---

## `ADR-007`: Use WebSockets (`/ws/session`) Initially, Deferring WebRTC to M10
- **Status**: Accepted
- **Context**: Full-duplex streaming text, avatar directives, and voice audio are needed without infrastructure complexity.
- **Decision**: Use a single authenticated FastAPI WebSocket with JSON control envelopes and binary PCM audio frames for M1–M9; introduce optional WebRTC (`aiortc`/SFU) only if remote cloud media transport in M10 demands UDP jitter compensation.
- **Consequences**: Dramatically simpler local architecture (no STUN/TURN/ICE negotiation) with < 15 ms loopback latency.

---

## `ADR-008`: Defer Native Desktop Packaging to Tauri v2 (Over Electron) in Milestone 9
- **Status**: Accepted
- **Context**: Future desktop OS control requires native windowing/tray access, while staying lightweight on Apple Silicon M3.
- **Decision**: Develop web-first (`localhost`) for M1–M8, then wrap with **Tauri v2** (MIT/Apache-2.0, `WKWebView`, ~5–30 MB shell) + FastAPI sidecar in M9.
- **Consequences**: Avoids Electron's 150–200+ MB Chromium bloat and keeps the M1–M8 repo completely free of Rust build dependencies.
