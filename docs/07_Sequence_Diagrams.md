# 07 — Sequence Diagrams

## 1. Voice Conversation + Real-Time Barge-In Interruption

Demonstrates full-duplex voice interaction: Silero VAD detects user speech, backend streams AI tokens + emotion cues + TTS audio, and a mid-sentence user interruption halts playback and cancels backend generation within <= 120 ms.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant VoiceClient as "Voice Client\n(WebAudio + Silero VAD)"
    participant Anim as "Animation & Avatar\nEngine (Three.js/VRM)"
    participant WS as "WebSocket Hub\n(/ws/session)"
    participant Conv as "Conversation\nManager"
    participant Mem as "Memory\nManager"
    participant AI as "AIProviderPort\n(Mock / LLM)"
    participant TTS as "TTSAdapter\n(Kokoro / Mock)"

    User->>VoiceClient: Speaks ("What's my schedule today?")
    VoiceClient->>Anim: Set State = LISTENING
    VoiceClient->>WS: Binary PCM16 audio frames + end_of_speech
    WS->>Conv: Transcribed text ("What's my schedule today?")
    Conv->>Anim: WS directive: State = THINKING
    Conv->>Mem: retrieve_context(user_id, query)
    Mem-->>Conv: Top-K memories
    Conv->>AI: stream_completion(prompt, memories, tools)

    loop Token & Audio Streaming
        AI-->>Conv: token_delta + emotion="happy"
        Conv-->>WS: assistant.token + avatar.directive(SPEAKING, happy)
        WS-->>Anim: Set State = SPEAKING, expression = happy
        Conv->>TTS: synthesize_sentence(sentence)
        TTS-->>WS: Audio chunk + amplitude/viseme metadata
        WS-->>VoiceClient: Play audio chunk
        VoiceClient-->>Anim: AnalyserNode RMS -> VRM visemes (aa/ih/ou/ee/oh)
    end

    Note over User,TTS: User interrupts mid-response!
    User->>VoiceClient: Starts speaking ("Wait, skip that")
    VoiceClient->>VoiceClient: Silero VAD detects speech onset (<50ms)
    VoiceClient->>VoiceClient: Immediately stop WebAudio BufferSource
    VoiceClient->>Anim: Reset mouth visemes -> 0.0, State = LISTENING
    VoiceClient->>WS: Send { type: "session.interrupt" }
    WS->>Conv: Cancel active asyncio generation & TTS tasks
    Conv->>AI: Abort stream
    Conv-->>WS: { type: "session.interrupted", turn_id }
```

---

## 2. Webcam Hand Gesture -> Floating Dashboard & 3D Manipulation

Demonstrates local-only gesture processing inside a Web Worker so 3D rendering stays at 60 FPS and zero video frames leave the user's machine.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Cam as "Webcam Stream\n(getUserMedia)"
    participant Worker as "Gesture Web Worker\n(MediaPipe HandLandmarker)"
    participant Bus as "Client EventBus"
    participant Dash as "Dashboard Manager"
    participant Holo as "Holographic\nRendering Engine"

    User->>Cam: Performs Pinch + Swipe Right
    Cam->>Worker: ImageBitmap frame (throttled ~24 FPS)
    Worker->>Worker: Detect 21 3D hand landmarks (WASM/WebGPU)
    Worker->>Worker: Temporal filter (3-frame hysteresis + cooldown)
    Worker-->>Bus: Emit { type: "GESTURE", name: "SWIPE_RIGHT", confidence: 0.92 }

    alt Dashboard Mode Active
        Bus->>Dash: Focus next floating panel
        Dash->>Dash: Animate panel carousel transition
    else Avatar Orbit Mode Active
        Bus->>Holo: Apply damped angular velocity to hologram camera
    end

    Bus->>Holo: Trigger subtle particle ripple + avatar glance (REACTING)
```

---

## 3. AI-Initiated Tool Call & Dashboard Update (With Permission Gate)

Shows how `ConversationManager` safely executes read-only vs. side-effecting tools via `ApplicationIntegrationLayer`.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant WS as "WebSocket Hub"
    participant Conv as "Conversation Manager"
    participant AI as "AIProviderPort"
    participant App as "App Integration Layer"
    participant DB as "Database Layer"
    participant Dash as "Dashboard Manager"

    User->>WS: "Show my project metrics and pause Spotify"
    WS->>Conv: user.message
    Conv->>AI: stream_completion(messages, tool_schemas)
    AI-->>Conv: tool_call: get_project_metrics (READ_ONLY)
    Conv->>App: execute(get_project_metrics)
    App-->>Conv: { sprint_velocity: 42, open_bugs: 3 }
    Conv-->>WS: dashboard.widget.update(project_tracker, data)
    WS-->>Dash: Render updated chart panel

    AI-->>Conv: tool_call: media_control(action="pause") (SIDE_EFFECT)
    Conv->>App: check_policy(media_control)
    App-->>Conv: REQUIRES_CONFIRMATION
    Conv-->>WS: tool.approval_request(id, "Pause media playback?")
    WS-->>User: Display glowing HUD Confirm / Deny card
    User->>WS: Clicks Confirm (or Pinch Confirm)
    WS->>Conv: tool.approval_response(id, approved=true)
    Conv->>App: execute_approved(id)
    App->>DB: Write TOOL_AUDIT_LOG
    App-->>Conv: { status: "paused" }
    Conv->>AI: Continue completion with tool results
    AI-->>Conv: "Done. I've updated your project panel and paused playback."
    Conv-->>WS: assistant.token stream
```
