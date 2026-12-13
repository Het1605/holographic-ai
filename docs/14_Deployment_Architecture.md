# 14 — Deployment Architecture

## 1. Deployment Evolution Strategy

HOLO AI is architected to evolve across three clean deployment topologies without rewriting core application code:
1. **Topology A — Local Developer & Single-User Workstation (Milestones 1–8)**
2. **Topology B — Native macOS / Windows Desktop Application via Tauri v2 (Milestone 9)**
3. **Topology C — Commercial Appliance / Cloud-Hybrid & Physical Hologram Output (Milestone 10)**

---

## 2. Deployment Diagrams

```mermaid
flowchart TB
    subgraph TopoA["Topology A: Local Workstation (M1–M8)"]
        Browser["Browser (Chrome / Safari)\nReact + Three.js + MediaPipe Worker"]
        LocalBE["Local Python Process\nFastAPI + Uvicorn (127.0.0.1:8000)"]
        LocalDB[("Local SQLite File\n+ sqlite-vec + Local Models")]
        Browser <-- "HTTP/WS (localhost)" --> LocalBE
        LocalBE <--> LocalDB
    end

    subgraph TopoB["Topology B: Tauri v2 Desktop App (M9)"]
        TauriShell["Tauri v2 Native Shell (WKWebView + Rust Core)\nSystem Tray + Transparent/Always-on-Top Window"]
        Sidecar["Bundled Python FastAPI Sidecar"]
        AppData[("OS App Support Dir\nSQLite + Keychain Secrets")]
        TauriShell <-- "localhost IPC / WS" --> Sidecar
        Sidecar <--> AppData
    end

    subgraph TopoC["Topology C: Commercial Cloud-Hybrid & Holo Hardware (M10)"]
        Kiosk["Edge Holo Client / Display PC\n(Dedicated HDMI/DP Holo Output)"]
        EdgeAudio["Local VAD + Gesture Worker"]
        CloudAPI["Containerized FastAPI Cluster\n(TLS + Auth + Rate Limits)"]
        PG[("PostgreSQL + pgvector\n+ Redis PubSub")]
        HoloDisplay["Physical Display\n(Pepper's Ghost / OLED / LED Fan)"]

        Kiosk --- EdgeAudio
        Kiosk -- "Video Framebuffer" --> HoloDisplay
        Kiosk <-- "wss:// / https://" --> CloudAPI
        CloudAPI <--> PG
    end
```

---

## 3. Environment & Configuration Parity

| Concern | Local Dev (Topology A) | Desktop Bundle (Topology B) | Commercial Cloud (Topology C) |
| :--- | :--- | :--- | :--- |
| **Database** | SQLite (`./data/holo.db`) | SQLite (`~/Library/Application Support/HoloAI/holo.db`) | PostgreSQL 16 + `pgvector` |
| **AI Provider** | `MockAIProvider` (or user-supplied key / Ollama) | Local Ollama or encrypted user key (macOS Keychain) | Managed multi-provider gateway with tenant quotas |
| **Voice Models** | Optional local `faster-whisper` + `kokoro-onnx` | Downloaded on-demand via in-app Model Manager | Edge VAD + optional cloud/dedicated GPU STT/TTS |
| **Display Output** | Browser viewport (`STANDARD_2D` + simulated previews) | Borderless / multi-monitor fullscreen (`DisplayProfileManager`) | Dedicated secondary GPU output driving physical hologram rig |
| **Storage Footprint** | ~0.7–1.5 GB total | ~150–300 MB app installer (+ optional voice models) | Stateless horizontal containers + managed DB |

---

## 4. Packaging & Distribution Notes (Apple Silicon M3 Friendly)

- Avoid Docker Desktop as a mandatory local dev prerequisite (saves ~4–10 GB of disk image overhead on the 44 GB MacBook Air M3). Run Vite + Python `venv` natively on macOS `arm64`.
- In Milestone 9, Tauri v2 produces a native `aarch64-apple-darwin` `.dmg` / `.app` without bundling Chromium, keeping installer size dramatically smaller than Electron.
