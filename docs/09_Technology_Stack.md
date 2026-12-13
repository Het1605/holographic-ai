# 09 — Technology Stack & Open-Source GitHub Research

## 1. GitHub Open-Source Project Evaluation

Per project governance, every candidate open-source repository was evaluated for architecture, reusable concepts, limitations, exact license, and commercial viability before making stack recommendations.

| Repository | Main Functionality & Tech Stack | Architecture & Reusable Parts | Limitations | License & Commercial Restrictions | Suitability for HOLO AI |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **[met4citizen/TalkingHead](https://github.com/met4citizen/TalkingHead)** | Browser-based 3D talking avatar with phoneme-to-viseme lip-sync, gestures, and TTS sync. Pure ES module JavaScript + Three.js. | Modular `talkinghead.mjs` class, language-specific phoneme-to-viseme engines, `dynamicbones.mjs`, `retargeter.mjs`, companion `headaudio` worklet. | Expects **Mixamo-rigged GLB + ARKit/Oculus morph targets**, not native `.vrm` anime characters (requires manual Blender conversion pipeline). | **MIT License**. Fully permissive for commercial use (external avatars/TTS voices have their own licenses). | **Partially Suitable (Reference/Adapt)**. Do not adopt as rigid core; instead use `@pixiv/three-vrm` for native anime VRM and adapt TalkingHead's MIT phoneme-viseme concepts. |
| **[mrdoob/three.js](https://github.com/mrdoob/three.js)** | Industry-standard WebGL2/WebGPU 3D graphics library. JavaScript/TypeScript. | Scene graph, custom `ShaderMaterial`, `EffectComposer`/postprocessing, glTF/GLB loaders, ~140–185 KB gzipped core. | Low-level imperative API; requires custom scene/lifecycle management if used raw inside React. | **MIT License**. Fully permissive for commercial use. | **Highly Suitable (Core)**. Essential lightweight 3D foundation for holographic shaders, particles, and VRM rendering. |
| **[pmndrs/react-three-fiber](https://github.com/pmndrs/react-three-fiber)** | React reconciler for Three.js (`@react-three/fiber`, plus `drei`, `postprocessing`). TypeScript. | Declarative JSX 3D scene tree + imperative `useFrame(state, delta)` loop that bypasses React re-renders for 60 FPS animations. | Must follow R3F rule: never `setState` inside `useFrame`, or React reconciliation will cause frame drops. | **MIT License**. Fully permissive for commercial use. | **Highly Suitable (Core)**. Seamlessly bridges React floating HUDs/state with the Three.js holographic canvas. |
| **[google-ai-edge/mediapipe](https://github.com/google-ai-edge/mediapipe)** | On-device ML vision pipelines; specifically `@mediapipe/tasks-vision` `HandLandmarker` (WASM + WebGPU). | Runs 21-keypoint 3D hand tracking locally in browser/Web Worker using `.task` model (~5–10 MB). | Sensitive to low lighting and extreme occlusion; requires custom temporal smoothing/debounce for reliable UI gestures. | **Apache License 2.0**. Fully permissive for commercial use with explicit patent grant. | **Highly Suitable (Core for M7)**. Ideal zero-cost, privacy-preserving webcam gesture engine. |
| **[leon-ai/leon](https://github.com/leon-ai/leon)** | Open-source personal AI assistant with modular skills, voice STT/TTS, and local/cloud LLM loop. TypeScript/Node.js (`>=24`) + Python bridge. | Modular skill manifest pattern, TCP/WebSocket bridge, deterministic + LLM hybrid routing. | Heavy Node.js + Python dual-runtime footprint; tightly coupled to Leon's own skill ecosystem and UI assumptions. | **MIT License**. Permissive for commercial use. | **Reference Only**. Adopt architectural patterns (skill manifests, hybrid deterministic+LLM routing), not the codebase, to keep HOLO AI lean on Python FastAPI + React. |
| **[open-webui/open-webui](https://github.com/open-webui/open-webui)** | Full-featured web UI for local/cloud LLMs. FastAPI backend + SvelteKit frontend + SQLAlchemy/SQLite/PostgreSQL. | Clean FastAPI streaming + RAG pipeline design + SQLite/Postgres SQLAlchemy abstraction. | Built for chat-first LLM admin (not 3D spatial/voice/gesture); **critical license restriction** on branding removal. | **Custom Open WebUI License** (BSD-3-Clause + branding clause). **Source-available, NOT OSI open source**: free for <=50 users to rebrand, but **prohibits removing/obscuring Open WebUI branding above 50 users** without paid Enterprise License. | **Unsuitable for Code Reuse**. Do NOT copy code or fork; commercial white-label HOLO AI distribution (>50 users) would violate branding terms. Use only as high-level architectural inspiration (FastAPI + SQLAlchemy). |

---

## 2. Alternative Comparisons & Recommendations

### 2.1 3D Rendering: Three.js + React Three Fiber vs. Babylon.js
- **Babylon.js** (`Apache-2.0`): Excellent built-in inspector, Havok physics, and Node Material Editor, but larger baseline footprint (~1.4–1.5 MB raw / ~350+ KB gzipped) and weaker community ecosystem for Japanese anime VRM avatars.
- **Recommendation — Three.js + React Three Fiber (`MIT`)**: Smaller footprint (~185 KB gzipped core), direct integration with React 19 UI/HUDs, and native backing by Pixiv's `@pixiv/three-vrm`.

### 2.2 Avatar Format: `@pixiv/three-vrm` vs. Custom GLB / TalkingHead
- **Recommendation — `@pixiv/three-vrm` + `@pixiv/three-vrm-animation` (`MIT`)**: Native support for Japanese anime `.vrm` (`0.x` and `1.0`) models (VRoid Studio, Booth, custom commissions), normalized `expressionManager` (`happy`, `angry`, `sad`, `relaxed`, `surprised`, `blink`), standard 5-vowel mouth visemes (`aa`, `ih`, `ou`, `ee`, `oh`), and built-in spring-bone hair/skirt physics.

### 2.3 Voice Stack (VAD + STT + TTS)
- **VAD**: `@ricky0123/vad-web` (`ISC` license, ~2 MB Silero VAD ONNX in WASM) — runs locally in browser for sub-50ms barge-in interruption.
- **STT**: Pluggable `STTAdapter`:
  - *Primary Local*: `faster-whisper` (`MIT`, CTranslate2) using `tiny` (~75 MB) or `base` (~145 MB) model — fast on Apple Silicon CPU/int8, tiny disk footprint.
  - *Zero-Disk Fallback*: Browser Web Speech API (`SpeechRecognition`) when supported.
- **TTS**: Pluggable `TTSAdapter`:
  - *Primary Local*: `kokoro-onnx` (`Apache-2.0`, ~300 MB ONNX weights) — high-quality natural speech with permissive commercial license.
  - *Important Licensing Warning*: Avoid bundling `OHF-Voice/piper1-gpl` (`GPL-3.0`) inside the core proprietary/commercial binary (legacy `rhasspy/piper` was MIT but archived). If Piper is ever supported as an optional user-installed plugin, isolate it as an external subprocess.
  - *Zero-Disk Fallback*: Browser `window.speechSynthesis` for M1–M3 prototyping.

### 2.4 Database: SQLite vs. PostgreSQL
- **Recommendation — SQLite (`Public Domain`) + `sqlite-vec` (`MIT/Apache-2.0`) + FTS5 for Local Dev & Desktop**: Zero daemon overhead, ~2–5 MB footprint, single-file backup. Abstracted via SQLAlchemy 2.x (`MIT`) so commercial cloud/team deployments switch to **PostgreSQL + `pgvector`** (`PostgreSQL License`) via environment config.

### 2.5 Future Desktop Shell (Milestone 9): Tauri v2 vs. Electron
- **Recommendation — Tauri v2 (`MIT/Apache-2.0`)**: Uses macOS native `WKWebView` + lean Rust core (~5–30 MB `.app` bundle, ~40 MB idle RAM) vs. Electron's bundled Chromium (~150–200+ MB bundle, high RAM). Crucial for the 44 GB MacBook Air M3 constraint.

---

## 3. Recommended Technology Stack Summary

| Layer | Recommended Tech | Responsibility | Advantages | Disadvantages | License | Approx. Disk Footprint |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Frontend UI** | React 19 + TypeScript + Vite + Tailwind CSS | App shell, floating HUDs, dashboard charts, state stores | Fast HMR, strict types, tiny production bundles, huge ecosystem | Requires discipline to isolate 60 FPS 3D updates from React state | MIT | ~180 MB (`node_modules` dev); ~2 MB build |
| **3D & Hologram** | Three.js + React Three Fiber + `drei` + `postprocessing` | 3D scene, Fresnel/scanline GLSL shaders, particles, bloom, display profiles | Lean bundle, custom shader freedom, clean React interop | Manual setup for physics/inspectors compared to Babylon.js | MIT | Included in frontend (~40 MB pkg) |
| **Anime Avatar** | `@pixiv/three-vrm` + `@pixiv/three-vrm-animation` | Load VRM 0.x/1.0 models, facial expressions, visemes, spring bones | Native Japanese anime standard, handles VRM 0/1 coordinate diffs | Limited to humanoid VRM rigs; requires Web Audio analyzer for lip-sync | MIT | ~15 MB pkg + ~10–30 MB per `.vrm` |
| **Gesture Engine** | `@mediapipe/tasks-vision` (`HandLandmarker`) | Local 21-point 3D hand tracking in Web Worker | Free, offline, zero video upload, WebGPU/WASM accelerated | Struggles in dim lighting; needs smoothing logic | Apache-2.0 | ~15 MB WASM + `.task` model |
| **Voice Client** | `@ricky0123/vad-web` + Web Audio API | Mic capture, local VAD barge-in, playback RMS/viseme analysis | Sub-50ms speech detection, saves STT compute on silence | Browser mic permissions & AudioWorklet HTTPS/localhost rule | ISC | ~5 MB WASM/ONNX |
| **Backend API** | Python 3.12 + FastAPI + Uvicorn + Pydantic v2 | REST API, WebSocket hub, async turn orchestration, validation | Async native, auto OpenAPI docs, clean DI/typing | Python GIL (mitigated via async I/O & ONNX C++ bindings) | MIT / BSD | ~120 MB venv |
| **Local STT/TTS** | `faster-whisper` (`base`) + `kokoro-onnx` | Optional local offline speech recognition & neural voice | High quality offline, Apple Silicon fast, commercially safe | Adds ~450 MB disk + RAM when active (optional in M4+) | MIT / Apache-2.0 | ~450–600 MB (models + ONNX Runtime) |
| **Database & Memory** | SQLite (WAL + FTS5) + `sqlite-vec` via SQLAlchemy 2.x | Sessions, personas, hybrid keyword + vector long-term memory | Zero setup, single file, tiny footprint, Postgres-swappable | Single-writer lock under heavy concurrency (fine for local single-user) | Public Domain / MIT / Apache-2.0 | ~25 MB pkgs + <50 MB DB |
| **Desktop Shell (M9)** | Tauri v2 (deferred to M9) | Native macOS/Windows windowing, tray, transparent overlay, OS IPC | 5–30 MB bundle vs Electron 150+ MB; native WKWebView | Rust toolchain needed only when building M9 desktop target | MIT / Apache-2.0 | ~1.2 GB Rust toolchain (only in M9) |

---

## 4. Storage Budget Estimate (MacBook Air M3 — 44 GB Free)

| Category | Estimated Disk Usage | Notes |
| :--- | :--- | :--- |
| Git repo + Docs + Source code | ~20–50 MB | Clean modular TypeScript & Python |
| Frontend `node_modules` + Vite cache | ~350–450 MB | Lean deps (no Electron, no heavy UI kits) |
| Python `.venv` (FastAPI, SQLAlchemy, `sqlite-vec`, tests) | ~200–300 MB | Core M1–M3/M5–M8 backend |
| Sample VRM Anime Avatars (2–3 models) + textures | ~50–100 MB | ~15–30 MB each |
| **Subtotal (Milestones 1–3, 5–8)** | **~0.65 – 0.90 GB** | **~2% of available 44 GB** |
| Optional Local Voice Models (M4: `faster-whisper base` + `kokoro-onnx` + ONNX Runtime) | ~600–850 MB | Downloaded only at M4; browser Web Speech option = 0 MB |
| Optional Future Tauri/Rust Toolchain (M9) | ~1.2–1.5 GB | Installed only when starting M9 desktop wrapper |
| **Maximum Total Projected Footprint (All 10 Milestones)** | **~2.5 – 3.3 GB** | Leaves **> 40 GB free** on MacBook Air M3 |
