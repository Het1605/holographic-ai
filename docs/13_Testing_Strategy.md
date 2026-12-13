# 13 — Testing & Quality Assurance Strategy

## 1. Testing Pyramid

HOLO AI enforces automated verification across unit, integration, contract, and end-to-end UI/3D layers without requiring live paid LLM APIs or physical holographic hardware.

```mermaid
flowchart TB
    E2E["End-to-End Tests (Playwright + Headless Chromium/SwiftShader)\nWS Chat, Mock Avatar Load, Display Profiles, Dashboard Drag"]
    INT["Integration & Contract Tests (pytest + httpx + WebSocket TestClient)\nTurn Loop, SQLite+FTS5+vec, MockAIProvider, Barge-In Cancel"]
    UNIT["Unit Tests (Vitest + pytest)\nAvatar FSM, LipSync Viseme Mapper, Gesture Debouncer, Memory RRF, Auth"]

    UNIT --> INT --> E2E
```

---

## 2. Test Coverage by Subsystem

| Subsystem | Tools | What Is Verified |
| :--- | :--- | :--- |
| **Avatar & Animation Engine** | `Vitest` + mock Three.js `Object3D` / VRM `ExpressionManager` | FSM state transitions (`IDLE -> LISTENING -> THINKING -> SPEAKING -> IDLE`), blink timer curves, lip-sync RMS-to-viseme (`aa/ih/ou/ee/oh`) normalization, lerp clamping `[0.0, 1.0]`. |
| **Holographic Shaders & Display Profiles** | `Vitest` + `Playwright` WebGL screenshot tests | Shader compilation (zero WebGL warnings), `DisplayProfileManager` switching (`STANDARD_2D`, `PEPPERS_GHOST_QUAD`, `TRANSPARENT_OLED`, `HOLO_FAN_POLAR`). |
| **Voice & Barge-In** | `Vitest` (AudioWorklet/VAD state machine) + `pytest` (Mock STT/TTS) | Barge-in latency <= 120 ms from `VAD_SPEECH_START` to WebAudio stop + `session.interrupt` WS frame + backend `asyncio.Task.cancelled()` verification. |
| **Gesture Engine** | `Vitest` (synthetic 21-landmark fixtures) | Deterministic classification of `PINCH`, `OPEN_PALM`, `SWIPE_LEFT/RIGHT`, `TWO_HAND_SPREAD`; temporal debounce prevents false triggers from single noisy frames. |
| **Backend Orchestration & Memory** | `pytest` + `pytest-asyncio` + in-memory `:memory:` SQLite | `MockAIProvider` streaming contract, `MemoryManager` FTS5 + `sqlite-vec` hybrid ranking, memory deletion cascade, `SIDE_EFFECT` tool approval gate blocking unapproved execution. |
| **Dashboard Manager** | `Vitest` + React Testing Library + `Playwright` | Panel mount/pin/collapse, responsive viewport layout (`1280x720` and `1920x1080`), AI-triggered `dashboard.widget.update` rendering. |

---

## 3. Performance & Resource Benchmarks (MacBook Air M3 Gate)

Before signing off on Milestones 1–4 and 7, automated profiling checks verify:
1. **Frame Pacing**: `requestAnimationFrame` delta stays <= 16.7 ms (60 FPS) with VRM model + holographic shader + 2,000 GPU particles + 4 active dashboard panels.
2. **Memory Stability**: 15-minute continuous idle + speaking soak test shows < 5% heap growth (no leaked Three.js geometries, textures, or AudioBuffers).
3. **Storage Audit**: Clean repo + `.venv` + `node_modules` stays within the budgeted footprint (< 2.5 GB pre-M9).

---

## 4. CI/CD Quality Gates

- **Static Checks**: `tsc --noEmit`, `eslint`, `ruff` (lint + format), `mypy` / `pyright` strict type checks.
- **License Audit**: Automated check (`license-checker` / `pip-licenses`) on every dependency addition to flag `GPL`/`AGPL` or restrictive source-available licenses.
- **Zero-Key Guarantee**: Entire CI suite runs 100% offline against `MockAIProvider`, `MockSTTAdapter`, and `MockTTSAdapter`.
