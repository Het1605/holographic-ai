import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AudioLines,
  BrainCircuit,
  MessageSquare,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { AiSessionController } from '@/engines/ai/AiSessionController';
import { HoloChatMessages } from '@/engines/ai/HoloChatMessages';
import {
  fetchPersonas,
  fetchProvidersConfig,
  patchProvidersConfig,
} from '@/services/apiClient';
import { HoloWsClient } from '@/services/wsClient';
import { useHoloStore } from '@/store/holoStore';
import { VoiceEngine } from './VoiceEngine';

const BAR_COUNT = 24;
const DEFAULT_TEST_TEXT =
  'Hello! HOLO AI voice engine and lip synchronization are now online.';

/**
 * M4/M5 Bottom Voice & AI Conversation Dock + Collapsible Settings Drawer.
 * Connects microphone STT, VAD barge-in interruption, Kokoro/Browser TTS queue,
 * and full-duplex WebSocket streaming with Qwen3.5 / MockAIProvider fallback.
 */
export function VoiceDock() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [promptInput, setPromptInput] = useState('');
  const [ttsInput, setTtsInput] = useState(DEFAULT_TEST_TEXT);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<VoiceEngine | null>(null);
  const wsClientRef = useRef<HoloWsClient | null>(null);
  const aiControllerRef = useRef<AiSessionController | null>(null);

  const voiceSettings = useHoloStore((s) => s.voiceSettings);
  const micActive = useHoloStore((s) => s.micActive);
  const micPermission = useHoloStore((s) => s.micPermission);
  const vadStatus = useHoloStore((s) => s.vadStatus);
  const ttsStatus = useHoloStore((s) => s.ttsStatus);
  const kokoroReady = useHoloStore((s) => s.kokoroReady);
  const activeTtsProviderId = useHoloStore((s) => s.activeTtsProviderId);
  const backendConnected = useHoloStore((s) => s.backendConnected);
  const availableVoices = useHoloStore((s) => s.availableVoices);
  const interimTranscript = useHoloStore((s) => s.interimTranscript);
  const finalTranscript = useHoloStore((s) => s.finalTranscript);
  const voiceError = useHoloStore((s) => s.voiceError);
  const voiceNotice = useHoloStore((s) => s.voiceNotice);
  const avatarState = useHoloStore((s) => s.avatarState);

  const aiProvider = useHoloStore((s) => s.aiProvider);
  const wsStatus = useHoloStore((s) => s.wsStatus);
  const aiThinking = useHoloStore((s) => s.aiThinking);
  const aiUsedFallback = useHoloStore((s) => s.aiUsedFallback);
  const activeModelName = useHoloStore((s) => s.activeModelName);
  const ollamaOnline = useHoloStore((s) => s.ollamaOnline);
  const ollamaModels = useHoloStore((s) => s.ollamaModels);
  const personas = useHoloStore((s) => s.personas);
  const selectedPersonaId = useHoloStore((s) => s.selectedPersonaId);
  const streamingReply = useHoloStore((s) => s.streamingReply);
  const activeTurnEmotion = useHoloStore((s) => s.activeTurnEmotion);
  const chatMessages = useHoloStore((s) => s.chatMessages);
  const autoSpeakReplies = useHoloStore((s) => s.autoSpeakReplies);
  const autoSendVoiceTranscripts = useHoloStore((s) => s.autoSendVoiceTranscripts);

  const updateVoiceSettings = useHoloStore((s) => s.updateVoiceSettings);
  const resetVoiceSettings = useHoloStore((s) => s.resetVoiceSettings);
  const setVoiceRuntimeState = useHoloStore((s) => s.setVoiceRuntimeState);
  const setAvatarState = useHoloStore((s) => s.setAvatarState);
  const setBackendStatus = useHoloStore((s) => s.setBackendStatus);
  const setAiTurnState = useHoloStore((s) => s.setAiTurnState);
  const clearChatMessages = useHoloStore((s) => s.clearChatMessages);

  const capabilities = useMemo(() => VoiceEngine.getCapabilities(), []);

  // Initialize VoiceEngine, HoloWsClient, and AiSessionController once per mount
  useEffect(() => {
    const engine = new VoiceEngine(useHoloStore.getState().voiceSettings);
    const wsClient = new HoloWsClient('holo_main_session', useHoloStore.getState().selectedPersonaId);
    const aiController = new AiSessionController(wsClient, () => engineRef.current);

    engineRef.current = engine;
    wsClientRef.current = wsClient;
    aiControllerRef.current = aiController;

    const drawWaveform = (bins: Float32Array, isSpeaking: boolean, vadSpeaking: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);

      const gap = 2;
      const barWidth = Math.max(2, (width - gap * (BAR_COUNT - 1)) / BAR_COUNT);
      ctx.fillStyle = isSpeaking
        ? '#38bdf8'
        : vadSpeaking
          ? '#00f0ff'
          : 'rgba(0, 240, 255, 0.45)';

      for (let i = 0; i < BAR_COUNT; i += 1) {
        const energy = bins[i] ?? 0;
        const barH = Math.max(3, Math.round(energy * (height - 4)));
        const x = i * (barWidth + gap);
        const y = Math.round((height - barH) / 2);
        ctx.fillRect(x, y, barWidth, barH);
      }
    };

    engine.init(
      {
        onMicActiveChange: (active) => setVoiceRuntimeState({ micActive: active }),
        onPermissionChange: (perm) => setVoiceRuntimeState({ micPermission: perm }),
        onVadChange: (status) => setVoiceRuntimeState({ vadStatus: status }),
        onTranscript: (interim, final) => {
          if (final) {
            setVoiceRuntimeState({ interimTranscript: '', finalTranscript: final });
            const st = useHoloStore.getState();
            if (st.autoSendVoiceTranscripts && st.backendConnected && st.wsStatus === 'connected') {
              aiControllerRef.current?.sendPrompt(final, 'voice');
            }
          } else {
            setVoiceRuntimeState({ interimTranscript: interim });
          }
        },
        onTtsStatusChange: (status) => setVoiceRuntimeState({ ttsStatus: status }),
        onVoicesChange: (voices) => setVoiceRuntimeState({ availableVoices: voices }),
        onKokoroStatusChange: (ready, providerId) =>
          setVoiceRuntimeState({ kokoroReady: ready, activeTtsProviderId: providerId }),
        onAvatarStateRequest: (nextState) => {
          const st = useHoloStore.getState();
          // Do not overwrite THINKING while waiting on Ollama unless entering SPEAKING/LISTENING
          if (st.aiThinking && nextState === 'IDLE') return;
          setAvatarState(nextState);
        },
        onError: (message) => setVoiceRuntimeState({ voiceError: message }),
        onInterrupted: () => {
          aiControllerRef.current?.interruptTurn('vad_barge_in');
          setVoiceRuntimeState({
            voiceNotice: 'Interrupted current speech & LLM generation (barge-in).',
          });
        },
      },
      (frame) => {
        drawWaveform(
          frame.bins,
          useHoloStore.getState().ttsStatus === 'speaking',
          frame.vadStatus === 'speaking',
        );
      },
    );

    drawWaveform(new Float32Array(BAR_COUNT), false, false);

    return () => {
      aiController.interruptTurn('ui_cancel');
      wsClient.disconnect();
      engine.dispose();
      engineRef.current = null;
      wsClientRef.current = null;
      aiControllerRef.current = null;
    };
  }, [setAvatarState, setVoiceRuntimeState]);

  // Sync persisted VoiceSettings changes to VoiceEngine
  useEffect(() => {
    engineRef.current?.updateSettings(voiceSettings);
  }, [voiceSettings]);

  // Connect WebSocket, Kokoro voices, AI provider snapshot, and personas when backend comes online
  useEffect(() => {
    const wsClient = wsClientRef.current;
    if (!backendConnected) {
      wsClient?.disconnect();
      setAiTurnState({ wsStatus: 'disconnected', ollamaOnline: false });
      return;
    }

    void engineRef.current?.refreshKokoroVoices();

    void fetchProvidersConfig()
      .then((snap) => {
        setBackendStatus(true, snap.effective_provider);
        setAiTurnState({
          activeModelName: snap.active_model,
          aiUsedFallback: snap.used_fallback,
          ollamaOnline: snap.ollama_online,
          ollamaModels: snap.ollama_models,
        });
      })
      .catch(() => {
        // Ignore transient config read error
      });

    void fetchPersonas()
      .then((list) => {
        setAiTurnState({ personas: list });
      })
      .catch(() => {
        // Ignore transient persona fetch error
      });

    wsClient?.connect({
      onStatusChange: (status) => setAiTurnState({ wsStatus: status }),
      onMessage: (envelope) => aiControllerRef.current?.handleWsEnvelope(envelope),
      onError: (msg) => setVoiceRuntimeState({ voiceError: msg }),
    });
  }, [backendConnected, setAiTurnState, setBackendStatus, setVoiceRuntimeState]);

  async function handleToggleMic(): Promise<void> {
    const engine = engineRef.current;
    if (!engine) return;
    setVoiceRuntimeState({ voiceError: null, voiceNotice: null });

    if (micActive) {
      engine.stopMicrophone();
    } else {
      try {
        await engine.startMicrophone();
      } catch (err) {
        setVoiceRuntimeState({
          micPermission: 'denied',
          voiceError: err instanceof Error ? err.message : 'Unable to start microphone.',
        });
      }
    }
  }

  async function handleSpeak(textToSpeak: string): Promise<void> {
    const engine = engineRef.current;
    if (!engine) return;
    setVoiceRuntimeState({ voiceError: null, voiceNotice: null });
    try {
      await engine.speakText(textToSpeak);
    } catch (err) {
      setVoiceRuntimeState({
        voiceError: err instanceof Error ? err.message : 'Text-to-speech playback error.',
      });
    }
  }

  async function handleSampleAudioLipSync(): Promise<void> {
    const engine = engineRef.current;
    if (!engine) return;
    setVoiceRuntimeState({ voiceError: null, voiceNotice: null });
    try {
      await engine.playSampleAudioLipSync();
    } catch (err) {
      setVoiceRuntimeState({
        voiceError: err instanceof Error ? err.message : 'Sample audio playback error.',
      });
    }
  }

  // Auto-dismiss transient barge-in notices after 3.5 seconds
  useEffect(() => {
    if (!voiceNotice) return;
    const timer = window.setTimeout(() => {
      setVoiceRuntimeState({ voiceNotice: null });
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [voiceNotice, setVoiceRuntimeState]);

  function handleReconnectWs(): void {
    const wsClient = wsClientRef.current;
    if (!wsClient) return;
    wsClient.disconnect();
    wsClient.connect({
      onStatusChange: (status) => setAiTurnState({ wsStatus: status }),
      onMessage: (envelope) => aiControllerRef.current?.handleWsEnvelope(envelope),
      onError: (msg) => setVoiceRuntimeState({ voiceError: msg }),
    });
  }

  function handleSendPrompt(event?: FormEvent): void {
    event?.preventDefault();
    const clean = promptInput.trim();
    if (!clean) return;
    setVoiceRuntimeState({ voiceError: null, voiceNotice: null });
    setSettingsOpen(false);
    if (aiControllerRef.current?.sendPrompt(clean, 'text')) {
      setPromptInput('');
    }
  }

  function handleStopAll(): void {
    aiControllerRef.current?.interruptTurn('ui_cancel');
    engineRef.current?.clearSpeechQueue();
  }

  async function handleSelectBrain(provider: string, model?: string): Promise<void> {
    try {
      const snap = await patchProvidersConfig(provider, model);
      setBackendStatus(true, snap.effective_provider);
      setAiTurnState({
        activeModelName: snap.active_model,
        aiUsedFallback: snap.used_fallback,
        ollamaOnline: snap.ollama_online,
        ollamaModels: snap.ollama_models,
      });
    } catch (err) {
      setVoiceRuntimeState({
        voiceError: err instanceof Error ? err.message : 'Unable to switch AI provider.',
      });
    }
  }

  const lastAssistantMsg = [...chatMessages].reverse().find((m) => m.role === 'assistant');
  const displayReply =
    streamingReply ||
    lastAssistantMsg?.text ||
    interimTranscript ||
    finalTranscript;
  const isTurnBusy = aiThinking || ttsStatus !== 'idle';

  return (
    <div className="pointer-events-auto relative mx-auto w-full max-w-3xl">
      {/* Expandable Conversation Log Drawer */}
      {chatOpen && !settingsOpen && (
        <HoloChatMessages
          messages={chatMessages}
          streamingReply={streamingReply}
          activeEmotion={activeTurnEmotion}
          aiThinking={aiThinking}
          onReplayAudio={(text) => void handleSpeak(text)}
          onClear={clearChatMessages}
          onClose={() => setChatOpen(false)}
        />
      )}

      {/* Collapsible Voice & AI Brain Settings Popover */}
      {settingsOpen && (
        <section className="absolute bottom-full left-0 right-0 z-30 mb-3 max-h-[65vh] overflow-y-auto rounded-xl border border-cyan-400/35 bg-[#061224]/92 p-4 text-xs text-cyan-100 shadow-[0_0_32px_rgba(0,240,255,0.16)] backdrop-blur-md">
          <div className="mb-3 flex items-center justify-between border-b border-cyan-400/15 pb-2">
            <div className="flex items-center gap-2 font-mono text-xs font-semibold tracking-wider text-cyan-200">
              <Volume2 className="h-4 w-4 text-cyan-400" />
              <span>VOICE &amp; AI BRAIN SETTINGS</span>
            </div>
            <button
              type="button"
              aria-label="Close voice settings"
              onClick={() => setSettingsOpen(false)}
              className="rounded p-1 text-cyan-300/70 hover:bg-cyan-400/15 hover:text-cyan-50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Capabilities Status Badges */}
          <div className="mb-3 flex flex-wrap gap-2 font-mono text-[10px]">
            <span
              className={`rounded border px-2 py-0.5 ${
                capabilities.microphone && capabilities.webAudio
                  ? 'border-cyan-400/35 bg-cyan-400/10 text-cyan-200'
                  : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
              }`}
            >
              MIC/WEBAUDIO: {capabilities.microphone && capabilities.webAudio ? 'OK' : 'UNSUPPORTED'}
            </span>
            <span
              className={`rounded border px-2 py-0.5 ${
                capabilities.speechRecognition
                  ? 'border-cyan-400/35 bg-cyan-400/10 text-cyan-200'
                  : 'border-amber-400/40 bg-amber-500/15 text-amber-200'
              }`}
            >
              STT: {capabilities.speechRecognition ? 'WEB SPEECH' : 'UNAVAILABLE'}
            </span>
            <span
              className={`rounded border px-2 py-0.5 ${
                kokoroReady
                  ? 'border-cyan-400/45 bg-cyan-400/15 text-cyan-100'
                  : 'border-amber-400/40 bg-amber-500/15 text-amber-200'
              }`}
            >
              KOKORO: {kokoroReady ? 'READY' : 'FALLBACK'}
            </span>
            <span
              className={`rounded border px-2 py-0.5 ${
                ollamaOnline
                  ? 'border-cyan-400/45 bg-cyan-400/15 text-cyan-100'
                  : 'border-rose-400/45 bg-rose-500/15 text-rose-200'
              }`}
            >
              OLLAMA: {ollamaOnline ? activeModelName : 'OFFLINE'}
            </span>
          </div>

          {/* M5 AI Brain & Persona Selection */}
          <div className="mb-3 grid gap-3 border-b border-cyan-400/15 pb-3 md:grid-cols-2">
            <div>
              <span className="mb-1 flex items-center gap-1.5 font-mono text-[11px] text-cyan-200/90">
                <BrainCircuit className="h-3.5 w-3.5 text-cyan-400" />
                <span>AI Provider / Local Model</span>
              </span>
              <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                {(ollamaModels.length > 0 ? ollamaModels : ['qwen3.5:latest']).map((model) => {
                  const selected = aiProvider === 'ollama' && activeModelName === model;
                  return (
                    <button
                      key={model}
                      type="button"
                      disabled={!backendConnected || !ollamaOnline}
                      onClick={() => void handleSelectBrain('ollama', model)}
                      className={`rounded-lg border px-2.5 py-1 transition disabled:cursor-not-allowed disabled:opacity-45 ${
                        selected
                          ? 'border-cyan-400 bg-cyan-400/15 text-cyan-50'
                          : 'border-cyan-400/25 bg-[#040c1a]/70 text-cyan-200/75 hover:border-cyan-300/60'
                      }`}
                    >
                      {model}
                    </button>
                  );
                })}
                <button
                  type="button"
                  disabled={!backendConnected}
                  onClick={() => void handleSelectBrain('mock')}
                  className={`rounded-lg border px-2.5 py-1 transition disabled:cursor-not-allowed disabled:opacity-45 ${
                    aiProvider === 'mock'
                      ? 'border-cyan-400 bg-cyan-400/15 text-cyan-50'
                      : 'border-cyan-400/25 bg-[#040c1a]/70 text-cyan-200/75 hover:border-cyan-300/60'
                  }`}
                >
                  Mock (Dev Test)
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block">
                <span className="mb-1 block font-mono text-[11px] text-cyan-200/90">
                  Assistant Persona
                </span>
                <select
                  value={selectedPersonaId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setAiTurnState({ selectedPersonaId: nextId });
                    wsClientRef.current?.setSessionContext('holo_main_session', nextId);
                  }}
                  className="w-full rounded-lg border border-cyan-400/30 bg-[#040c1a] px-2.5 py-1.5 font-mono text-[11px] text-cyan-100 focus:border-cyan-300 focus:outline-none"
                >
                  {(personas.length > 0
                    ? personas
                    : [{ id: 'holo-default', name: 'HOLO Companion' }]
                  ).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={autoSpeakReplies}
                    onChange={(e) => setAiTurnState({ autoSpeakReplies: e.target.checked })}
                    className="accent-cyan-400"
                  />
                  <span>Auto-Speak</span>
                </label>

                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={autoSendVoiceTranscripts}
                    onChange={(e) =>
                      setAiTurnState({ autoSendVoiceTranscripts: e.target.checked })
                    }
                    className="accent-cyan-400"
                  />
                  <span>Auto-Send Mic</span>
                </label>

                <button
                  type="button"
                  onClick={clearChatMessages}
                  className="inline-flex items-center gap-1 text-[10px] text-cyan-300/80 hover:text-cyan-100"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Clear</span>
                </button>
              </div>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {/* Voice Selection + Test Text */}
            <div className="space-y-2.5">
              <div>
                <span className="mb-1 block font-mono text-[11px] text-cyan-200/90">
                  TTS Provider
                </span>
                <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      updateVoiceSettings({ ttsProvider: 'kokoro', selectedVoiceId: 'af_heart' });
                      void engineRef.current?.refreshKokoroVoices();
                    }}
                    className={`rounded-lg border px-2.5 py-1.5 transition ${
                      voiceSettings.ttsProvider === 'kokoro'
                        ? 'border-cyan-400 bg-cyan-400/15 text-cyan-50'
                        : 'border-cyan-400/25 bg-[#040c1a]/70 text-cyan-200/75'
                    }`}
                  >
                    Kokoro Neural
                  </button>
                  <button
                    type="button"
                    onClick={() => updateVoiceSettings({ ttsProvider: 'browser', selectedVoiceId: '' })}
                    className={`rounded-lg border px-2.5 py-1.5 transition ${
                      voiceSettings.ttsProvider === 'browser'
                        ? 'border-cyan-400 bg-cyan-400/15 text-cyan-50'
                        : 'border-cyan-400/25 bg-[#040c1a]/70 text-cyan-200/75'
                    }`}
                  >
                    Browser Speech
                  </button>
                </div>
              </div>

              <label className="block">
                <span className="mb-1 block font-mono text-[11px] text-cyan-200/90">
                  TTS Voice ({availableVoices.length} available)
                </span>
                <select
                  value={voiceSettings.selectedVoiceId}
                  onChange={(e) => updateVoiceSettings({ selectedVoiceId: e.target.value })}
                  className="w-full rounded-lg border border-cyan-400/30 bg-[#040c1a] px-2.5 py-1.5 font-mono text-[11px] text-cyan-100 focus:border-cyan-300 focus:outline-none"
                >
                  <option value="">
                    {activeTtsProviderId === 'kokoro-onnx'
                      ? 'Default (Heart — US Female)'
                      : 'System Default Voice'}
                  </option>
                  {availableVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.lang})
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="mb-1 block font-mono text-[11px] text-cyan-200/90">
                  Test Phrase
                </span>
                <input
                  type="text"
                  value={ttsInput}
                  onChange={(e) => setTtsInput(e.target.value)}
                  className="w-full rounded-lg border border-cyan-400/30 bg-[#040c1a] px-2.5 py-1.5 font-mono text-[11px] text-cyan-100 focus:border-cyan-300 focus:outline-none"
                />
              </label>

              <div className="flex flex-wrap gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => handleSpeak(ttsInput)}
                  className="flex items-center gap-1.5 rounded-lg border border-cyan-400/45 bg-cyan-400/15 px-3 py-1.5 font-mono text-[11px] text-cyan-50 transition hover:bg-cyan-400/25"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>Test Voice</span>
                </button>

                <button
                  type="button"
                  onClick={handleSampleAudioLipSync}
                  className="flex items-center gap-1.5 rounded-lg border border-cyan-400/30 bg-[#040c1a]/70 px-3 py-1.5 font-mono text-[11px] text-cyan-200 transition hover:border-cyan-300"
                >
                  <AudioLines className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Sample Lip-Sync Audio</span>
                </button>
              </div>
            </div>

            {/* Sliders & VAD Controls */}
            <div className="space-y-2">
              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[11px] text-cyan-200/90">
                  <span>Speed</span>
                  <span>{voiceSettings.rate.toFixed(2)}x</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2}
                  step={0.05}
                  value={voiceSettings.rate}
                  onChange={(e) =>
                    updateVoiceSettings({ rate: Number.parseFloat(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-cyan-400"
                />
              </label>

              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[11px] text-cyan-200/90">
                  <span>
                    Pitch{activeTtsProviderId === 'kokoro-onnx' ? ' (Browser only)' : ''}
                  </span>
                  <span>{voiceSettings.pitch.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2}
                  step={0.05}
                  disabled={activeTtsProviderId === 'kokoro-onnx'}
                  value={voiceSettings.pitch}
                  onChange={(e) =>
                    updateVoiceSettings({ pitch: Number.parseFloat(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-cyan-400 disabled:cursor-not-allowed disabled:opacity-45"
                />
              </label>

              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[11px] text-cyan-200/90">
                  <span>Volume</span>
                  <span>{Math.round(voiceSettings.volume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={voiceSettings.volume}
                  onChange={(e) =>
                    updateVoiceSettings({ volume: Number.parseFloat(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-cyan-400"
                />
              </label>

              <label className="block">
                <div className="mb-0.5 flex justify-between font-mono text-[11px] text-cyan-200/90">
                  <span>VAD Sensitivity</span>
                  <span>{voiceSettings.vadThreshold.toFixed(3)}</span>
                </div>
                <input
                  type="range"
                  min={0.015}
                  max={0.15}
                  step={0.005}
                  value={voiceSettings.vadThreshold}
                  onChange={(e) =>
                    updateVoiceSettings({ vadThreshold: Number.parseFloat(e.target.value) })
                  }
                  className="h-1.5 w-full cursor-pointer accent-cyan-400"
                />
              </label>

              <div className="flex items-center justify-between pt-1 font-mono text-[11px]">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={voiceSettings.bargeInEnabled}
                    onChange={(e) => updateVoiceSettings({ bargeInEnabled: e.target.checked })}
                    className="accent-cyan-400"
                  />
                  <span>Barge-In Interrupt</span>
                </label>

                <button
                  type="button"
                  onClick={resetVoiceSettings}
                  className="inline-flex items-center gap-1 text-[10px] text-cyan-300/80 hover:text-cyan-100"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reset</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Main Bottom AI Prompt + Voice Control Bar */}
      <footer className="space-y-2 rounded-xl border border-cyan-400/25 bg-[#061224]/75 px-4 py-2.5 backdrop-blur-md">
        {/* Live Streaming Subtitle & Emotion Pill */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] tracking-wider">
              <span
                className={`rounded px-1.5 py-0.5 ${
                  aiThinking
                    ? 'bg-amber-400/20 text-amber-200'
                    : ttsStatus === 'speaking'
                      ? 'bg-sky-500/25 text-sky-200'
                      : vadStatus === 'speaking'
                        ? 'bg-cyan-400/25 text-cyan-100'
                        : micActive
                          ? 'bg-cyan-950/60 text-cyan-300'
                          : 'bg-slate-800/70 text-cyan-300/60'
                }`}
              >
                {aiThinking
                  ? 'THINKING'
                  : ttsStatus === 'speaking'
                    ? 'SPEAKING'
                    : ttsStatus === 'paused'
                      ? 'PAUSED'
                      : vadStatus === 'speaking'
                        ? 'VOICE DETECTED'
                        : micActive
                          ? 'LISTENING'
                          : `IDLE · ${avatarState}`}
              </span>

              <span className="inline-flex items-center gap-1 rounded border border-cyan-400/25 bg-[#040c1a]/70 px-1.5 py-0.5 text-cyan-200/90">
                <Sparkles className="h-2.5 w-2.5 text-cyan-400" />
                {activeTurnEmotion.toUpperCase()}
              </span>

              {voiceNotice && (
                <span className="inline-flex items-center gap-1 truncate text-amber-300">
                  {voiceNotice}
                  <button
                    type="button"
                    aria-label="Dismiss notice"
                    onClick={() => setVoiceRuntimeState({ voiceNotice: null })}
                    className="rounded p-0.5 text-amber-200/75 hover:text-amber-50"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              )}

              {backendConnected && wsStatus !== 'connected' && (
                <button
                  type="button"
                  onClick={handleReconnectWs}
                  className="rounded border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/25"
                >
                  WS {wsStatus} · Reconnect
                </button>
              )}
            </div>

            {voiceError && (
              <div className="mt-1 flex items-center justify-between gap-2 rounded-md border border-rose-400/40 bg-rose-950/50 px-2.5 py-1 font-mono text-[11px] text-rose-200">
                <span className="break-words">{voiceError}</span>
                <button
                  type="button"
                  aria-label="Dismiss error"
                  onClick={() => setVoiceRuntimeState({ voiceError: null })}
                  className="shrink-0 rounded p-0.5 text-rose-200/75 hover:text-rose-50"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            <div className="mt-1 max-h-12 overflow-y-auto pr-1 font-mono text-xs leading-relaxed text-cyan-100/95">
              {displayReply ||
                (micActive
                  ? 'Listening for speech...'
                  : 'Ask HOLO by typing below or enabling your microphone.')}
            </div>
          </div>
        </div>

        {/* Prompt Input + Mic + Waveform + Playback Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Mic Activity Button */}
          <button
            type="button"
            onClick={handleToggleMic}
            title={
              micPermission === 'denied'
                ? 'Microphone permission denied'
                : micActive
                  ? 'Stop microphone'
                  : 'Start microphone & STT'
            }
            className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition ${
              micActive
                ? 'border-cyan-300 bg-cyan-400/20 text-cyan-50 shadow-[0_0_14px_rgba(0,240,255,0.4)]'
                : 'border-cyan-400/30 bg-[#040c1a]/75 text-cyan-300 hover:border-cyan-300/60'
            }`}
          >
            {micActive && vadStatus === 'speaking' && (
              <span className="absolute inset-0 animate-ping rounded-full border border-cyan-300/60" />
            )}
            {micActive ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
          </button>

          {/* Real-Time Waveform Canvas */}
          <canvas
            ref={canvasRef}
            width={132}
            height={28}
            className="h-7 w-28 shrink-0 rounded border border-cyan-400/15 bg-[#030812]/70 px-1"
          />

          {/* Text Message Composer */}
          <form onSubmit={handleSendPrompt} className="flex min-w-[240px] flex-1 items-center gap-1.5">
            <input
              type="text"
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              placeholder={
                wsStatus === 'connected'
                  ? `Message HOLO (${aiProvider === 'ollama' && !aiUsedFallback ? activeModelName : 'mock'})...`
                  : backendConnected
                    ? 'Connecting WebSocket session...'
                    : 'Start backend uvicorn on port 8000 to chat...'
              }
              className="h-9 w-full rounded-lg border border-cyan-400/35 bg-[#040c1a]/90 px-3 font-mono text-xs text-cyan-50 placeholder:text-cyan-300/40 focus:border-cyan-300 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!promptInput.trim() || wsStatus !== 'connected'}
              title={
                wsStatus === 'connected'
                  ? 'Send message to HOLO AI (Enter)'
                  : 'Waiting for backend WebSocket connection'
              }
              className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-cyan-400/50 bg-cyan-400/20 px-3 font-mono text-[11px] font-medium text-cyan-50 transition hover:bg-cyan-400/30 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Send</span>
            </button>
          </form>

          {/* Playback, Chat Drawer & Settings Controls */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setChatOpen((prev) => !prev);
                setSettingsOpen(false);
              }}
              title="Toggle conversation messages"
              className={`flex h-9 items-center gap-1.5 rounded-lg border px-2.5 font-mono text-[11px] transition ${
                chatOpen
                  ? 'border-cyan-300 bg-cyan-400/20 text-cyan-50'
                  : 'border-cyan-400/30 bg-[#040c1a]/75 text-cyan-200 hover:border-cyan-300/60'
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5 text-cyan-400" />
              <span>Chat{chatMessages.length > 0 ? ` (${chatMessages.length})` : ''}</span>
            </button>

            {ttsStatus === 'idle' ? (
              <button
                type="button"
                onClick={() => handleSpeak(ttsInput)}
                title="Test voice playback"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-400/30 bg-[#040c1a]/75 text-cyan-200 transition hover:border-cyan-300"
              >
                <Play className="h-3.5 w-3.5" />
              </button>
            ) : ttsStatus === 'speaking' ? (
              <button
                type="button"
                onClick={() => engineRef.current?.pauseSpeaking()}
                title="Pause TTS"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-400/40 bg-cyan-400/15 text-cyan-100 transition hover:bg-cyan-400/25"
              >
                <Pause className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => engineRef.current?.resumeSpeaking()}
                title="Resume TTS"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-400/40 bg-cyan-400/15 text-cyan-100 transition hover:bg-cyan-400/25"
              >
                <Play className="h-3.5 w-3.5" />
              </button>
            )}

            {isTurnBusy && (
              <button
                type="button"
                onClick={handleStopAll}
                title="Stop speech & cancel AI generation"
                className="flex h-9 items-center gap-1 rounded-lg border border-rose-400/45 bg-rose-500/20 px-2.5 font-mono text-[11px] text-rose-100 transition hover:bg-rose-500/30"
              >
                <Square className="h-3 w-3" />
                <span>Stop</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setSettingsOpen((prev) => !prev);
                setChatOpen(false);
              }}
              title="Voice & AI Brain Settings"
              className={`flex h-9 items-center gap-1.5 rounded-lg border px-2.5 font-mono text-[11px] transition ${
                settingsOpen
                  ? 'border-cyan-300 bg-cyan-400/20 text-cyan-50'
                  : 'border-cyan-400/30 bg-[#040c1a]/75 text-cyan-200 hover:border-cyan-300/60'
              }`}
            >
              <Settings2 className="h-3.5 w-3.5 text-cyan-400" />
              <span>AI / Voice</span>
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
