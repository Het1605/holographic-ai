# 08 — Component Diagram

## 1. Detailed Module & Interface Boundaries

This component diagram maps the 12 required architectural modules into concrete frontend packages, Web Workers, backend services, and repository/provider ports.

```mermaid
flowchart TB
    subgraph Frontend["Frontend Application (React + TypeScript + Vite)"]
        direction TB
        AppShell["AppShell & Error Boundaries"]
        Store["Zustand State Stores & EventBus"]

        subgraph Engine3D["3D Spatial Subsystem (Three.js + R3F)"]
            HoloEngine["HolographicRenderingEngine\n- HoloShaderMaterial (GLSL)\n- ParticleFieldSystem\n- CircularHudRings\n- DisplayProfileManager"]
            AvatarEngine["AvatarEngine\n- VrmLoaderService (@pixiv/three-vrm)\n- CustomizationController\n- MaterialOverridePass"]
            AnimEngine["AnimationEngine (useFrame Loop)\n- AvatarStateMachine (FSM)\n- ProceduralBlink & Gaze\n- LipSyncVisemeDriver\n- SpringBoneUpdater"]
        end

        subgraph InteractionUI["HUD & Multimodal Subsystem"]
            VoiceClient["VoiceInteractionClient\n- MicCaptureService\n- SileroVadRunner (@ricky0123/vad-web)\n- AudioPlaybackAnalyser"]
            GestureWorker["GestureRecognitionWorker\n- MediaPipe HandLandmarker\n- GestureClassifier & Debouncer"]
            DashManager["DashboardManager\n- SpatialPanelHost\n- Built-in Widgets (Clock/Weather/Charts)"]
        end

        TransportClient["ApiClient & WsSessionManager"]
    end

    subgraph Backend["Backend Service (Python FastAPI)"]
        direction TB
        ApiGateway["BackendAPI\n- REST Routers (/api/v1/*)\n- WebSocket Hub (/ws/session)\n- LocalAuthMiddleware"]

        subgraph DomainCore["Domain Orchestration"]
            ConvMgr["ConversationManager\n- TurnOrchestrator\n- TaskCancellationRegistry\n- PersonaLoader"]
            MemMgr["MemoryManager\n- ShortTermWindow\n- LongTermExtractor\n- HybridRRFRetriever"]
            AppLayer["ApplicationIntegrationLayer\n- ToolRegistry\n- PermissionPolicyGate\n- DesktopAdapterPort (M9)"]
        end

        subgraph Ports["Pluggable Adapter Ports"]
            AIPort["AIProviderIntegrationLayer\n<<interface>> AIProviderPort\n- MockAIProvider\n- OpenAI / Anthropic / Gemini / Ollama"]
            VoicePort["VoiceServerAdapters\n- STTAdapter (faster-whisper / WebSpeech)\n- TTSAdapter (kokoro-onnx / WebSpeech)"]
            DBLayer["DatabaseLayer\n- SQLAlchemy Async Repos\n- SQLite + FTS5 + sqlite-vec\n- PostgreSQL + pgvector (Future)"]
        end
    end

    AppShell --> Store
    Store <--> Engine3D
    Store <--> InteractionUI
    AvatarEngine --> AnimEngine
    AvatarEngine --> HoloEngine
    VoiceClient --> AnimEngine
    GestureWorker --> Store
    InteractionUI <--> TransportClient
    Store <--> TransportClient

    TransportClient <--> ApiGateway
    ApiGateway --> ConvMgr
    ApiGateway --> MemMgr
    ApiGateway --> VoicePort
    ConvMgr --> MemMgr
    ConvMgr --> AIPort
    ConvMgr --> AppLayer
    ConvMgr --> DBLayer
    MemMgr --> DBLayer
    AppLayer --> DBLayer
```

---

## 2. Dependency Rules (Enforced by Module Boundaries)

1. **Zero Circular Dependencies**: `Engine3D` never imports from `TransportClient` or `Backend` schemas directly; it consumes pure frontend types (`AvatarDirective`, `HoloThemeConfig`).
2. **Thread Isolation**: `GestureRecognitionWorker` runs in a dedicated browser `Worker` so MediaPipe WASM/WebGPU inference never drops 3D frame pacing below 60 FPS.
3. **Port Inversion**: `ConversationManager` depends only on `AIProviderPort` (a Python `Protocol`), never directly on `openai`, `anthropic`, or `google-genai` SDKs.
4. **Future Desktop Wrapper Boundary**: `AppShell` and `BackendAPI` communicate over `localhost` HTTP/WS, allowing **Tauri v2** (Milestone 9) to embed the frontend in `WKWebView` and launch the Python sidecar without changing frontend or backend components.
