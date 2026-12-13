# 16 — Risk Analysis & Mitigation Plan

## 1. Risk Matrix

| ID | Risk Description | Category | Probability | Impact | Mitigation Strategy |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `RSK-01` | **Storage exhaustion on 44 GB MacBook Air M3** due to ML models, Rust toolchains, or Docker images | Resource | Medium | High | Avoid Docker Desktop & Unreal Engine; keep core stack < 1 GB; download `faster-whisper`/`kokoro` only at M4; defer Tauri Rust toolchain to M9; enforce storage budget gate. |
| `RSK-02` | **Commercial license contamination** (copying GPL-3.0 code or Open WebUI's >50-user branding clause) | Legal / IP | Medium | Critical | Restrict core runtime to MIT/Apache-2.0/ISC/BSD; reject `open-webui` code reuse and `piper1-gpl` core bundling; run automated `license-checker` & `pip-licenses` in CI. |
| `RSK-03` | **3D FPS drops below 60 FPS** when combining VRM spring bones, shaders, bloom, MediaPipe, and React HUD updates | Performance | High | High | Run MediaPipe in a Web Worker; isolate Three.js `useFrame` from React state; cap post-processing bloom passes; throttle particle counts dynamically on battery mode. |
| `RSK-04` | **Acoustic echo triggering false VAD barge-in** (assistant hears its own TTS voice and interrupts itself) | Voice UX | High | Medium | Enable browser hardware AEC (`echoCancellation: true`), add short post-TTS tail cooldown, and support headset/push-to-talk override. |
| `RSK-05` | **VRM avatar licensing & asset quality mismatch** (third-party VRoid/Booth models often prohibit commercial redistribution) | Asset / IP | High | Medium | Never bundle third-party CC-NC/non-commercial `.vrm` files in commercial builds; commission or generate custom MIT/commercial-licensed base anime VRM for distribution, while letting users load their own `.vrm` locally. |
| `RSK-06` | **Unreliable webcam gesture detection** causing accidental UI clicks or camera jitter | Interaction UX | Medium | Medium | Implement 3-frame temporal hysteresis, velocity deadzones, confidence threshold (`>= 0.80`), and explicit gesture-mode toggle (`G` key). |
| `RSK-07` | **Future AI API cost explosion / vendor lock-in** once moving past `MockAIProvider` | Architecture | Low | High | `AIProviderPort` decouples core entirely; track per-turn token counts in `MESSAGE.token_count` and support local Ollama + prompt context-budget limits from day one. |
| `RSK-08` | **Prompt injection executing unintended OS actions** in Milestone 9 | Security | Medium | Critical | Strict tool allowlist + mandatory HUD human confirmation gate for all `SIDE_EFFECT` tools + audit logging. |

---

## 2. Unresolved Decisions (Requiring Stakeholder Alignment Before Specific Milestones)

| Decision ID | Topic | Options | Target Milestone |
| :--- | :--- | :--- | :--- |
| `DEC-01` | **Commercial Base Avatar Asset Source** | (A) Commission custom anime VRM model with full commercial IP ownership vs. (B) Build original VRoid-derived base asset with verified commercial license. | Before M2 commercial release |
| `DEC-02` | **Default Offline vs. Cloud Voice Strategy** | Ship local `faster-whisper` + `kokoro-onnx` (~600 MB optional download) vs. hybrid cloud STT/TTS for ultra-low-footprint distribution. | Before M4 |
| `DEC-03` | **Initial External Calendar/Analytics Integrations** | Prioritize Google Calendar / Apple Calendar (EventKit) / Notion / CSV mock analytics for M8–M9. | Before M8 |
| `DEC-04` | **Target First Physical Hologram Hardware** | Standardize M10 calibration first for Pepper's Ghost desktop prism, Looking Glass / Transparent OLED, or Wi-Fi/HDMI LED Fan. | Before M10 |
