# 02 — Software Requirements Specification (SRS)

## 1. Purpose & Scope

This Software Requirements Specification defines the functional, non-functional, interface, and constraint requirements for **HOLO AI** across all planned milestones. Requirements are tagged with unique IDs (`FR-*`, `NFR-*`) and mapped to target milestones (`M1`–`M10`) for traceability.

---

## 2. Functional Requirements

### 2.1 Avatar System (`FR-AVT`)

| ID | Requirement | Priority | Target Milestone |
| :--- | :--- | :--- | :--- |
| `FR-AVT-01` | Load and render stylized Japanese anime-style 3D avatars conforming to VRM `0.x` and `1.0` specifications (non-photorealistic cel/toon or stylized PBR shading). | Must | M2 |
| `FR-AVT-02` | Support customizable avatar appearance: switching `.vrm` models, toggling accessory meshes/layers, and adjusting holographic tint/opacity/rim-glow presets. | Should | M2 / M8 |
| `FR-AVT-03` | Execute continuous procedural idle behaviors: subtle chest breathing, weight-shift sway, natural randomized eye blinking (`blink` weight curve), and smooth head/gaze micro-movements toward cursor or camera focus. | Must | M3 |
| `FR-AVT-04` | Support expressive facial states mapped to VRM presets (`neutral`, `happy`, `angry`, `sad`, `relaxed`, `surprised`) with smooth weight interpolation (`lerp`). | Must | M3 |
| `FR-AVT-05` | Perform real-time lip synchronization by driving VRM mouth visemes (`aa`, `ih`, `ou`, `ee`, `oh`) from live TTS audio analysis or phoneme timing streams. | Must | M3 / M4 |
| `FR-AVT-06` | Maintain a deterministic Character State Machine (`BOOTING`, `IDLE`, `LISTENING`, `THINKING`, `SPEAKING`, `REACTING`, `SLEEP`) synchronized with conversation and gesture events. | Must | M3 |
| `FR-AVT-07` | Simulate secondary hair and clothing physics via VRM spring bones without blocking the main React UI thread. | Should | M2 / M3 |

### 2.2 Holographic Interface (`FR-HUD`)

| ID | Requirement | Priority | Target Milestone |
| :--- | :--- | :--- | :--- |
| `FR-HUD-01` | Render a dark-themed (`#040811` base) 3D/2D hybrid interface featuring cyan/blue (`#00F0FF` / `#0077FF`) luminous accents, Fresnel hologram rim shaders, animated scanlines, and subtle bloom. | Must | M1 |
| `FR-HUD-02` | Display ambient volumetric GPU particle fields and concentric rotating circular HUD rings behind/around the avatar pedestal. | Must | M1 |
| `FR-HUD-03` | Provide interactive floating glassmorphic panels that can be expanded, collapsed, pinned, dragged, or dismissed via mouse or gesture. | Must | M1 / M8 |
| `FR-HUD-04` | Adapt cleanly across desktop viewports (`1280x720` through `3840x2160`) and support display output aspect/projection profiles (`STANDARD_2D`, `PEPPERS_GHOST_QUAD`, `TRANSPARENT_OLED`, `HOLO_FAN_POLAR`). | Should | M1 / M10 |

### 2.3 Voice Interaction (`FR-VOX`)

| ID | Requirement | Priority | Target Milestone |
| :--- | :--- | :--- | :--- |
| `FR-VOX-01` | Capture microphone audio in-browser via Web Audio API with explicit user permission and real-time audio waveform telemetry. | Must | M4 |
| `FR-VOX-02` | Perform local Voice Activity Detection (VAD) to detect speech onset and end-of-utterance without continuous server streaming when silent. | Must | M4 |
| `FR-VOX-03` | Transcribe user speech to text via a pluggable Speech-to-Text (`STTAdapter`) supporting local execution (e.g., `faster-whisper`) or browser Web Speech fallback. | Must | M4 |
| `FR-VOX-04` | Synthesize assistant speech via a pluggable Text-to-Speech (`TTSAdapter`) streaming audio chunks + optional viseme/amplitude metadata to the Avatar Engine. | Must | M4 |
| `FR-VOX-05` | Support **barge-in (interruption)**: when VAD detects user speech while the assistant is in `SPEAKING` state, immediately halt audio playback, reset lip-sync, cancel in-flight AI stream, and transition to `LISTENING`. | Must | M4 |
| `FR-VOX-06` | Expose a full-duplex WebSocket (and optional future WebRTC) audio/control transport for low-latency conversational turns. | Should | M4 / M10 |

### 2.4 AI Assistant & Memory (`FR-AI`, `FR-MEM`)

| ID | Requirement | Priority | Target Milestone |
| :--- | :--- | :--- | :--- |
| `FR-AI-01` | Route all reasoning requests through a provider-independent `AIProviderPort` supporting streaming text tokens, structured emotion/animation directives, and tool calls. | Must | M5 |
| `FR-AI-02` | Provide a built-in `MockAIProvider` returning deterministic, context-sensitive scripted responses, simulated streaming delays, and mock dashboard/tool events without external API calls. | Must | M1 / M5 |
| `FR-AI-03` | Support configurable assistant personas (system prompt, tone, preferred avatar expression profile, voice ID, response verbosity). | Must | M5 |
| `FR-AI-04` | Persist multi-session conversation history in local storage (`SQLite`) with search, session switching, and export/delete controls. | Must | M5 / M6 |
| `FR-MEM-01` | Extract and store long-term user facts, preferences, and project context into a hybrid keyword (`FTS5`) + vector (`sqlite-vec`) memory store. | Must | M6 |
| `FR-MEM-02` | Retrieve top-K relevant memories per turn within a configurable token budget and surface memory transparency (user can inspect, edit, or delete remembered facts). | Should | M6 |
| `FR-AI-05` | Support sandboxed tool/function execution (e.g., weather fetch, calendar read, dashboard widget update, approved desktop command). | Must | M5 / M9 |

### 2.5 Interaction & Gesture Recognition (`FR-INT`)

| ID | Requirement | Priority | Target Milestone |
| :--- | :--- | :--- | :--- |
| `FR-INT-01` | Support full mouse and keyboard interaction: camera orbit/zoom, click-to-focus avatar/panels, keyboard push-to-talk, and command palette shortcut (`Cmd+K`). | Must | M1 |
| `FR-INT-02` | Process optional webcam frames locally in a Web Worker using MediaPipe Hand Landmarker (21 3D keypoints per hand, up to 2 hands). | Must | M7 |
| `FR-INT-03` | Map stabilized hand gestures (with debounce and confidence hysteresis) to spatial actions: `OPEN_PALM` (pause/interrupt), `PINCH` (select/drag panel), `SWIPE_LEFT/RIGHT` (cycle panels), `TWO_HAND_SPREAD` (zoom 3D avatar), `INDEX_ORBIT` (rotate hologram). | Must | M7 |
| `FR-INT-04` | Provide an Application Integration Layer with capability-gated adapters for future OS/desktop app control (launching apps, media playback, window focus, calendar/system bridge). | Could | M9 |

### 2.6 Dashboard System (`FR-DSH`)

| ID | Requirement | Priority | Target Milestone |
| :--- | :--- | :--- | :--- |
| `FR-DSH-01` | Provide a modular `DashboardManager` hosting hot-pluggable widgets inside floating HUD slots. | Must | M8 |
| `FR-DSH-02` | Include built-in widgets for: Live Clock & Date, Weather Summary, Calendar Agenda, Notification Feed, Interactive Charts (SVG/Canvas), Business Analytics KPIs, and Project Status Tracker. | Must | M8 |
| `FR-DSH-03` | Allow the AI Assistant (via tool calls) and the user (via UI/gestures) to open, update, pin, or dismiss dashboard widgets dynamically. | Should | M8 |

---

## 3. Non-Functional Requirements

| ID | Category | Requirement | Target Metric |
| :--- | :--- | :--- | :--- |
| `NFR-01` | **Rendering Performance** | Maintain smooth 3D hologram and avatar rendering on Apple Silicon M3 integrated GPU. | >= 60 FPS at 1080p standard viewport; <= 50% GPU utilization in `IDLE` |
| `NFR-02` | **Interaction Latency** | Time from VAD speech onset during TTS playback to audio mute (barge-in). | <= 120 ms |
| `NFR-03` | **Gesture Latency** | Webcam frame capture to UI gesture event dispatch inside Web Worker. | <= 50 ms (20+ FPS inference) |
| `NFR-04` | **Disk Footprint** | Total repository + dependencies + local runtime footprint on MacBook Air M3. | Core dev stack <= 2.0 GB; optional local voice models <= 1.5 GB extra (total < 4 GB of 44 GB free) |
| `NFR-05` | **Modularity** | Avatar/Rendering modules must run standalone in `Mock` mode with zero backend AI provider dependency. | 100% frontend startup even when external AI APIs are disabled |
| `NFR-06` | **Privacy & Local-First** | Webcam video frames and raw microphone audio never leave localhost unless the user explicitly configures an external cloud STT/AI endpoint. | Zero outbound telemetry; 0 raw video frames persisted to disk |
| `NFR-07` | **License Compliance** | All bundled libraries must permit commercial redistribution without viral GPL infection or user-count branding lock-in. | 100% MIT / Apache-2.0 / ISC / BSD-3-Clause in core runtime |
| `NFR-08` | **Portability** | Backend storage and AI adapters must swap via configuration without modifying domain services. | SQLite <-> PostgreSQL; Mock <-> Cloud/Local LLM via env/config |

---

## 4. External Interface Requirements

- **User Interfaces**: WebGL2 canvas (`Three.js`), overlaid/spatial React HUD, system tray/menu-bar control (future Tauri v2).
- **Hardware Interfaces (Future M10)**: Secondary HDMI/DisplayPort virtual window output, fullscreen borderless projection canvas, optional serial/WebSocket/SDK bridge for LED fan sync or brightness control.
- **Software Interfaces**: REST JSON API (`/api/v1/*`), WebSocket JSON + binary PCM audio frames (`/ws/session`), standard VRM `.vrm` binary assets, OpenAI-compatible/Anthropic/Gemini/Ollama adapter boundaries.
