import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioLines,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { useHoloStore } from '@/store/holoStore';
import { VoiceEngine } from './VoiceEngine';

const BAR_COUNT = 24;
const DEFAULT_TEST_TEXT =
  'Hello! HOLO AI voice engine and lip synchronization are now online.';

/**
 * M4 Bottom Voice Dock + Collapsible Voice Settings Drawer.
 * Renders a zero-React-rerender 24-bar canvas waveform visualizer, microphone/VAD status,
 * Speech-to-Text transcript readout, and Text-to-Speech playback/interruption controls.
 */
export function VoiceDock() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [ttsInput, setTtsInput] = useState(DEFAULT_TEST_TEXT);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<VoiceEngine | null>(null);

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

  const updateVoiceSettings = useHoloStore((s) => s.updateVoiceSettings);
  const resetVoiceSettings = useHoloStore((s) => s.resetVoiceSettings);
  const setVoiceRuntimeState = useHoloStore((s) => s.setVoiceRuntimeState);
  const setAvatarState = useHoloStore((s) => s.setAvatarState);

  const capabilities = useMemo(() => VoiceEngine.getCapabilities(), []);

  // Initialize VoiceEngine once and bind live canvas waveform drawing
  useEffect(() => {
    const engine = new VoiceEngine(useHoloStore.getState().voiceSettings);
    engineRef.current = engine;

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
          } else {
            setVoiceRuntimeState({ interimTranscript: interim });
          }
        },
        onTtsStatusChange: (status) => setVoiceRuntimeState({ ttsStatus: status }),
        onVoicesChange: (voices) => setVoiceRuntimeState({ availableVoices: voices }),
        onKokoroStatusChange: (ready, providerId) =>
          setVoiceRuntimeState({ kokoroReady: ready, activeTtsProviderId: providerId }),
        onAvatarStateRequest: (nextState) => setAvatarState(nextState),
        onError: (message) => setVoiceRuntimeState({ voiceError: message }),
        onInterrupted: () =>
          setVoiceRuntimeState({ voiceNotice: 'Speech interrupted by voice activity (barge-in).' }),
      },
      (frame) => {
        drawWaveform(
          frame.bins,
          useHoloStore.getState().ttsStatus === 'speaking',
          frame.vadStatus === 'speaking',
        );
      },
    );

    // Draw initial flat baseline
    drawWaveform(new Float32Array(BAR_COUNT), false, false);

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [setAvatarState, setVoiceRuntimeState]);

  // Sync persisted VoiceSettings changes to VoiceEngine
  useEffect(() => {
    engineRef.current?.updateSettings(voiceSettings);
  }, [voiceSettings]);

  // Refresh Kokoro neural TTS availability whenever backend comes online
  useEffect(() => {
    if (backendConnected) {
      void engineRef.current?.refreshKokoroVoices();
    }
  }, [backendConnected]);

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

  const activeTextPreview = interimTranscript || finalTranscript;

  return (
    <div className="pointer-events-auto relative mx-auto w-full max-w-3xl">
      {/* Collapsible Voice Settings Popover anchored cleanly ABOVE bottom dock */}
      {settingsOpen && (
        <section className="absolute bottom-full left-0 right-0 z-30 mb-3 max-h-[65vh] overflow-y-auto rounded-xl border border-cyan-400/35 bg-[#061224]/92 p-4 text-xs text-cyan-100 shadow-[0_0_32px_rgba(0,240,255,0.16)] backdrop-blur-md">
          <div className="mb-3 flex items-center justify-between border-b border-cyan-400/15 pb-2">
            <div className="flex items-center gap-2 font-mono text-xs font-semibold tracking-wider text-cyan-200">
              <Volume2 className="h-4 w-4 text-cyan-400" />
              <span>VOICE ENGINE SETTINGS</span>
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

          {/* Browser Capabilities Banner */}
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
              STT: {capabilities.speechRecognition ? 'WEB SPEECH' : 'UNAVAILABLE (USE CHROME/SAFARI)'}
            </span>
            <span
              className={`rounded border px-2 py-0.5 ${
                kokoroReady
                  ? 'border-cyan-400/45 bg-cyan-400/15 text-cyan-100'
                  : 'border-amber-400/40 bg-amber-500/15 text-amber-200'
              }`}
            >
              KOKORO NEURAL: {kokoroReady ? 'READY' : 'BACKEND OFFLINE (FALLBACK)'}
            </span>
            <span className="rounded border border-cyan-400/25 bg-[#040c1a]/70 px-2 py-0.5 text-cyan-300">
              ACTIVE: {activeTtsProviderId}
            </span>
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

      {/* Main Bottom Voice Control Bar */}
      <footer className="rounded-xl border border-cyan-400/25 bg-[#061224]/70 px-4 py-2.5 backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-3">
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
            width={156}
            height={28}
            className="h-7 w-36 shrink-0 rounded border border-cyan-400/15 bg-[#030812]/70 px-1"
          />

          {/* Live Transcript & Listening/Speaking Status */}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 font-mono text-[10px] tracking-wider">
              <span
                className={`rounded px-1.5 py-0.5 ${
                  ttsStatus === 'speaking'
                    ? 'bg-sky-500/25 text-sky-200'
                    : vadStatus === 'speaking'
                      ? 'bg-cyan-400/25 text-cyan-100'
                      : micActive
                        ? 'bg-cyan-950/60 text-cyan-300'
                        : 'bg-slate-800/70 text-cyan-300/60'
                }`}
              >
                {ttsStatus === 'speaking'
                  ? 'SPEAKING'
                  : ttsStatus === 'paused'
                    ? 'PAUSED'
                    : vadStatus === 'speaking'
                      ? 'VOICE DETECTED'
                      : micActive
                        ? 'LISTENING'
                        : `IDLE · ${avatarState}`}
              </span>
              {voiceNotice && <span className="truncate text-amber-300">{voiceNotice}</span>}
              {voiceError && <span className="truncate text-rose-300">{voiceError}</span>}
            </div>

            <p className="mt-0.5 truncate font-mono text-xs text-cyan-100/90">
              {activeTextPreview ||
                (micActive
                  ? 'Listening for speech...'
                  : 'Click Mic to speak, or open Settings to test TTS voice & lip-sync.')}
            </p>
          </div>

          {/* TTS Playback Controls */}
          <div className="flex shrink-0 items-center gap-1.5">
            {finalTranscript && ttsStatus === 'idle' && (
              <button
                type="button"
                onClick={() => handleSpeak(finalTranscript)}
                title="Speak recognized transcript"
                className="rounded-lg border border-cyan-400/35 bg-cyan-400/10 px-2.5 py-1.5 font-mono text-[11px] text-cyan-100 transition hover:bg-cyan-400/20"
              >
                Echo TTS
              </button>
            )}

            {ttsStatus === 'idle' ? (
              <button
                type="button"
                onClick={() => handleSpeak(ttsInput)}
                title="Speak test phrase"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/30 bg-[#040c1a]/75 text-cyan-200 transition hover:border-cyan-300"
              >
                <Play className="h-3.5 w-3.5" />
              </button>
            ) : ttsStatus === 'speaking' ? (
              <button
                type="button"
                onClick={() => engineRef.current?.pauseSpeaking()}
                title="Pause TTS"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/40 bg-cyan-400/15 text-cyan-100 transition hover:bg-cyan-400/25"
              >
                <Pause className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => engineRef.current?.resumeSpeaking()}
                title="Resume TTS"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-400/40 bg-cyan-400/15 text-cyan-100 transition hover:bg-cyan-400/25"
              >
                <Play className="h-3.5 w-3.5" />
              </button>
            )}

            {ttsStatus !== 'idle' && (
              <button
                type="button"
                onClick={() => engineRef.current?.stopSpeaking()}
                title="Stop / Interrupt speaking"
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-400/45 bg-rose-500/20 text-rose-100 transition hover:bg-rose-500/30"
              >
                <Square className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              title="Voice Engine Settings"
              className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 font-mono text-[11px] transition ${
                settingsOpen
                  ? 'border-cyan-300 bg-cyan-400/20 text-cyan-50'
                  : 'border-cyan-400/30 bg-[#040c1a]/75 text-cyan-200 hover:border-cyan-300/60'
              }`}
            >
              <Settings2 className="h-3.5 w-3.5 text-cyan-400" />
              <span>Voice</span>
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
