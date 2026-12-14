import { AnimationLabPanel } from '@/engines/animation/AnimationLabPanel';
import { AvatarControlPanel } from '@/engines/avatar/AvatarControlPanel';
import { VoiceDock } from '@/engines/voice/VoiceDock';
import { useHoloStore } from '@/store/holoStore';

export function HoloHudShell() {
  const backendConnected = useHoloStore((s) => s.backendConnected);
  const aiProvider = useHoloStore((s) => s.aiProvider);
  const activeModelName = useHoloStore((s) => s.activeModelName);
  const ollamaOnline = useHoloStore((s) => s.ollamaOnline);
  const wsStatus = useHoloStore((s) => s.wsStatus);
  const displayProfile = useHoloStore((s) => s.displayProfile);
  const avatarState = useHoloStore((s) => s.avatarState);
  const micActive = useHoloStore((s) => s.micActive);

  return (
    <div className="pointer-events-none relative z-10 flex h-full w-full flex-col justify-between gap-3 overflow-hidden p-4">
      {/* Top Status Telemetry Bar */}
      <header className="pointer-events-auto flex shrink-0 items-center justify-between rounded-xl border border-cyan-400/25 bg-[#061224]/60 px-4 py-2.5 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-cyan-400 shadow-[0_0_10px_#00f0ff]" />
          <span className="font-mono text-sm font-semibold tracking-widest text-cyan-200">
            HOLO AI // M5 AI BRAIN
          </span>
        </div>

        <div className="flex items-center gap-4 font-mono text-xs text-cyan-300/80">
          <span>
            STATE: <strong className="text-cyan-200">{avatarState}</strong>
          </span>
          <span>
            MIC:{' '}
            <strong className={micActive ? 'text-cyan-300' : 'text-cyan-300/60'}>
              {micActive ? 'ON' : 'OFF'}
            </strong>
          </span>
          <span>
            API:{' '}
            <strong className={backendConnected ? 'text-cyan-300' : 'text-amber-300'}>
              {backendConnected ? 'ONLINE' : 'OFFLINE'}
            </strong>
          </span>
          <span>
            WS:{' '}
            <strong className={wsStatus === 'connected' ? 'text-cyan-300' : 'text-cyan-300/60'}>
              {wsStatus === 'connected' ? 'READY' : wsStatus.toUpperCase()}
            </strong>
          </span>
          <span>
            BRAIN:{' '}
            <strong
              className={
                aiProvider === 'ollama' && !ollamaOnline ? 'text-rose-300' : 'text-cyan-200'
              }
            >
              {aiProvider === 'ollama'
                ? ollamaOnline
                  ? activeModelName.toUpperCase()
                  : 'OLLAMA OFFLINE'
                : 'MOCK'}
            </strong>
          </span>
          <span>PROFILE: {displayProfile}</span>
        </div>
      </header>

      {/* Left Avatar Controls + Right M3 Animation Lab (leaves center 3D stage clear) */}
      <div className="flex min-h-0 flex-1 items-start justify-between gap-4 overflow-hidden">
        <AvatarControlPanel />
        <AnimationLabPanel />
      </div>

      {/* Bottom M4 Voice Engine Dock & Visualizer */}
      <div className="shrink-0">
        <VoiceDock />
      </div>
    </div>
  );
}
