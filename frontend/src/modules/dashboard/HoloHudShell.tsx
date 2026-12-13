import { AnimationLabPanel } from '@/engines/animation/AnimationLabPanel';
import { AvatarControlPanel } from '@/engines/avatar/AvatarControlPanel';
import { useHoloStore } from '@/store/holoStore';

export function HoloHudShell() {
  const backendConnected = useHoloStore((s) => s.backendConnected);
  const aiProvider = useHoloStore((s) => s.aiProvider);
  const displayProfile = useHoloStore((s) => s.displayProfile);
  const avatarState = useHoloStore((s) => s.avatarState);
  const lastResponseText = useHoloStore((s) => s.lastResponseText);

  return (
    <div className="pointer-events-none relative z-10 flex h-full w-full flex-col justify-between p-5">
      {/* Top Status Telemetry Bar */}
      <header className="pointer-events-auto flex items-center justify-between rounded-xl border border-cyan-400/25 bg-[#061224]/60 px-4 py-2.5 backdrop-blur-md">
        <div className="flex items-center gap-3">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-cyan-400 shadow-[0_0_10px_#00f0ff]" />
          <span className="font-mono text-sm font-semibold tracking-widest text-cyan-200">
            HOLO AI // M3 ANIMATION
          </span>
        </div>

        <div className="flex items-center gap-4 font-mono text-xs text-cyan-300/80">
          <span>
            STATE: <strong className="text-cyan-200">{avatarState}</strong>
          </span>
          <span>
            API:{' '}
            <strong className={backendConnected ? 'text-cyan-300' : 'text-amber-300'}>
              {backendConnected ? 'ONLINE' : 'OFFLINE'}
            </strong>
          </span>
          <span>PROVIDER: {aiProvider.toUpperCase()}</span>
          <span>PROFILE: {displayProfile}</span>
        </div>
      </header>

      {/* Left Avatar Controls + Right M3 Animation Lab (leaves center 3D stage clear) */}
      <div className="my-auto flex items-start justify-between gap-4">
        <AvatarControlPanel />
        <AnimationLabPanel />
      </div>

      {/* Bottom HUD Status Strip */}
      <footer className="pointer-events-auto mx-auto w-full max-w-2xl rounded-xl border border-cyan-400/25 bg-[#061224]/65 px-4 py-3 text-center backdrop-blur-md">
        <p className="font-mono text-xs tracking-wide text-cyan-100/90">{lastResponseText}</p>
      </footer>
    </div>
  );
}
