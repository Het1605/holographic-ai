# holographic-ai

**HOLO AI** — Modular JARVIS-inspired AI virtual assistant platform featuring a holographic 3D interface and stylized Japanese anime VRM avatar architecture.

## Current Status
- **Planning Phase**: Complete 17-document engineering specification in [`docs/`](./docs/01_Project_Overview.md)
- **Active Milestone**: Milestone 1 — Holographic Interface (Frontend + FastAPI backend environment & scaffold)

## Quick Start

### Backend (`http://127.0.0.1:8000`)
```bash
cd backend
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

### Frontend (`http://localhost:5173`)
```bash
cd frontend
npm run dev
```
