# 01 — Project Overview: HOLO AI

## 1. Executive Summary

**HOLO AI** is a commercial-grade, modular personal AI assistant platform featuring an interactive, Japanese anime-inspired 3D holographic avatar rendered inside a dark, cyan/blue JARVIS-inspired spatial interface.

Designed with a **local-first, provider-independent architecture**, HOLO AI decouples its 3D rendering, animation, voice, gesture, and dashboard subsystems from any specific Large Language Model (LLM) vendor or physical display hardware. This allows the product to be developed, tested, and demonstrated locally on constrained developer hardware (MacBook Air M3 with ~44 GB free disk space) using deterministic mock AI responses before incurring paid API costs, and later scaled into a commercial desktop/cloud platform capable of driving physical holographic hardware (Pepper's Ghost pyramids, transparent OLEDs, and holographic LED fans).

---

## 2. Product Vision & Positioning

| Dimension | Definition |
| :--- | :--- |
| **Product Name** | HOLO AI |
| **Category** | Interactive 3D Holographic AI Assistant Platform |
| **Aesthetic Identity** | Stylized Japanese anime 3D character (non-photorealistic) projected inside a dark `#040811` void with glowing cyan (`#00F0FF`) and electric blue (`#0077FF`) volumetric shaders, scanlines, particle fields, and circular HUD telemetry rings. |
| **Interaction Modalities** | Text chat, full-duplex voice with instant barge-in interruption, mouse/keyboard 3D manipulation, and webcam-based hand gesture control. |
| **Commercial Trajectory** | Phase 1: Local Web/Desktop personal workstation assistant -> Phase 2: Extensible plugin & desktop-automation companion -> Phase 3: Commercial multi-display SDK & hardware-ready holographic appliance runtime. |

---

## 3. Core Product Pillars

1. **Decoupled 3D Anime Avatar & Holographic Engine**
   - Supports industry-standard VRM (`0.x` and `1.0`) anime characters with customizable appearance (swap models, outfits/materials, shader tint, glow intensity).
   - Independent state machine (`IDLE`, `LISTENING`, `THINKING`, `SPEAKING`, `GESTURE_REACT`, `SLEEP`) driving procedural blinking, head tracking, breathing, spring-bone hair/cloth physics, facial expressions, and audio-synchronized lip-sync.
2. **Spatial Holographic HUD & Floating Dashboards**
   - Responsive dark-mode HUD featuring circular orbital rings, particle emitters, and glassmorphic floating information panels (date/time, weather, calendar, notifications, charts, business analytics, and project trackers).
3. **Provider-Independent AI & Memory Core**
   - Abstracts LLM intelligence behind a strict `AIProviderPort` contract. Ships with a `MockAIProvider` for zero-cost UI/avatar/voice development, while remaining drop-in ready for cloud APIs (OpenAI, Anthropic, Gemini) or local inference (Ollama).
   - Structured short-term conversation history and long-term semantic memory stored locally in SQLite + `sqlite-vec`, swappable to PostgreSQL + `pgvector` for commercial cloud deployments.
4. **Multimodal Input & Future Hardware Output**
   - Unifies keyboard/mouse, voice (VAD + STT + TTS), and MediaPipe hand gestures into a single normalized `InteractionEvent` bus.
   - Abstracts viewport rendering through `DisplayProfileManager` so future builds can output standard 2D, 4-quadrant Pepper's Ghost layouts, transparent OLED black-keyed frames, or circular holographic fan masks without rewriting application logic.

---

## 4. Target Users & Primary Scenarios

- **Power Users & Developers (Initial Target)**: Users seeking a customizable, futuristic desktop AI companion with local data privacy, project/analytics HUDs, and voice/gesture workflows.
- **Creators & Enthusiasts**: Users customizing VRM anime avatars, holographic shader themes, and assistant personalities.
- **Commercial / Kiosk / Hardware Integrators (Long-Term)**: Businesses deploying interactive holographic receptionists, desk displays, or Pepper's Ghost / transparent-screen showcase terminals.

---

## 5. Development Constraints & Design Guardrails

| Constraint | Architectural Impact |
| :--- | :--- |
| **MacBook Air M3 (Apple Silicon)** | Rely on native ARM64 runtimes, WebGL2/Metal-backed browser rendering, and small quantized ONNX/WASM models rather than heavy CUDA-dependent pipelines. |
| **~44 GB Available Internal Storage** | Strictly forbid multi-gigabyte game engines (e.g., Unreal Engine), Docker bloat, or monolithic LLM weights in the core repo. Total dev footprint kept under **~2.5 GB** (or ~3.5 GB with optional local STT/TTS models). |
| **Zero Paid API Dependency Initially** | Mandatory `MockAIProvider` with realistic streaming latency, simulated tool calls, and emotion tags so all UI/3D/voice milestones proceed without API keys. |
| **Commercial License Hygiene** | Core dependencies restricted to permissive licenses (MIT, Apache-2.0, ISC, BSD). Copyleft (GPL) or source-available restricted tools (e.g., Open WebUI's >50-user branding clause) are excluded from the core codebase. |
| **Hardware-Free Initial Development** | All hardware display modes are implemented as pure software viewport/camera projection profiles testable on a standard laptop screen. |

---

## 6. Document Index

This documentation package is organized as a linked engineering blueprint inside `docs/`:

- [02_SRS.md](file:///Users/het/Desktop/holographic%20ai/docs/02_SRS.md) — Functional & Non-Functional Requirements Specification
- [03_System_Architecture.md](file:///Users/het/Desktop/holographic%20ai/docs/03_System_Architecture.md) — Layered & Modular Architecture (12 Core Modules)
- [04_Use_Case_Diagram.md](file:///Users/het/Desktop/holographic%20ai/docs/04_Use_Case_Diagram.md) — Actors & System Use Cases
- [05_Data_Flow_Diagram.md](file:///Users/het/Desktop/holographic%20ai/docs/05_Data_Flow_Diagram.md) — Level 0 & Level 1 Data Flow Diagrams
- [06_ER_Diagram.md](file:///Users/het/Desktop/holographic%20ai/docs/06_ER_Diagram.md) — Relational & Vector Memory Data Model
- [07_Sequence_Diagrams.md](file:///Users/het/Desktop/holographic%20ai/docs/07_Sequence_Diagrams.md) — End-to-End Runtime Interaction Flows
- [08_Component_Diagram.md](file:///Users/het/Desktop/holographic%20ai/docs/08_Component_Diagram.md) — Frontend, Backend & Adapter Component Boundaries
- [09_Technology_Stack.md](file:///Users/het/Desktop/holographic%20ai/docs/09_Technology_Stack.md) — Evaluated Stack, Licenses, Storage & GitHub Research
- [10_API_Design.md](file:///Users/het/Desktop/holographic%20ai/docs/10_API_Design.md) — REST Endpoints & WebSocket Streaming Protocol
- [11_UI_UX_Specification.md](file:///Users/het/Desktop/holographic%20ai/docs/11_UI_UX_Specification.md) — Visual Design System, Spatial Layout & Accessibility
- [12_Security_Architecture.md](file:///Users/het/Desktop/holographic%20ai/docs/12_Security_Architecture.md) — Threat Model, Local Privacy & Tool Sandboxing
- [13_Testing_Strategy.md](file:///Users/het/Desktop/holographic%20ai/docs/13_Testing_Strategy.md) — Test Pyramid, Mocking & Performance Benchmarks
- [14_Deployment_Architecture.md](file:///Users/het/Desktop/holographic%20ai/docs/14_Deployment_Architecture.md) — Local Dev, Tauri Desktop & Future Cloud/Hardware Topologies
- [15_Development_Roadmap.md](file:///Users/het/Desktop/holographic%20ai/docs/15_Development_Roadmap.md) — 10-Milestone Execution Plan
- [16_Risk_Analysis.md](file:///Users/het/Desktop/holographic%20ai/docs/16_Risk_Analysis.md) — Technical, Licensing & Resource Risks
- [17_ADR.md](file:///Users/het/Desktop/holographic%20ai/docs/17_ADR.md) — Architecture Decision Records
