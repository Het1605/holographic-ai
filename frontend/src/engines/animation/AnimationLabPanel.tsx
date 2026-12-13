import { useRef, useState, type ChangeEvent } from 'react';
import { Activity, AudioLines, Sparkles, Square, Volume2 } from 'lucide-react';
import { animationBridge } from '@/engines/animation/animationBridge';
import {
  AVATAR_EXPRESSIONS,
  type AvatarExpressionName,
} from '@/engines/animation/ExpressionController';
import { VRM_VISEMES } from '@/engines/animation/LipSyncVisemeDriver';
import { useHoloStore } from '@/store/holoStore';
import type { AvatarFsmState } from '@/types/events';

const FSM_STATES: readonly AvatarFsmState[] = [
  'BOOTING',
  'IDLE',
  'LISTENING',
  'THINKING',
  'SPEAKING',
  'REACTING',
  'SLEEP',
] as const;

const EXPRESSION_LABELS: Record<AvatarExpressionName, string> = {
  neutral: 'Neutral',
  happy: 'Happy',
  sad: 'Sad',
  angry: 'Angry',
  relaxed: 'Relaxed',
  surprised: 'Surprised',
};

/**
 * Right-docked M3 Animation, Expression & Lip-Sync verification panel.
 * Triggers imperative updates through Zustand/animationBridge without touching M1 stage.
 */
export function AnimationLabPanel() {
  const [open, setOpen] = useState(true);
  const [audioError, setAudioError] = useState<string | null>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  const avatarState = useHoloStore((s) => s.avatarState);
  const avatarExpression = useHoloStore((s) => s.avatarExpression);
  const expressionIntensity = useHoloStore((s) => s.expressionIntensity);
  const springBonesEnabled = useHoloStore((s) => s.springBonesEnabled);
  const sampleAudioPlaying = useHoloStore((s) => s.sampleAudioPlaying);
  const capabilities = useHoloStore((s) => s.animationCapabilities);

  const setAvatarState = useHoloStore((s) => s.setAvatarState);
  const setAvatarExpression = useHoloStore((s) => s.setAvatarExpression);
  const setSpringBonesEnabled = useHoloStore((s) => s.setSpringBonesEnabled);

  async function handleSampleSpeech(): Promise<void> {
    setAudioError(null);
    try {
      if (sampleAudioPlaying) {
        animationBridge.stopAudio();
      } else {
        await animationBridge.playSampleSpeech();
      }
    } catch (error: unknown) {
      setAudioError(error instanceof Error ? error.message : 'Unable to start audio playback.');
    }
  }

  async function handleAudioFileChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setAudioError(null);
    try {
      await animationBridge.playAudioFile(file);
    } catch (error: unknown) {
      setAudioError(error instanceof Error ? error.message : 'Unable to play audio file.');
    }
  }

  return (
    <aside className="pointer-events-auto flex max-h-full flex-col self-start">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="ml-auto flex shrink-0 items-center gap-2 rounded-xl border border-cyan-400/30 bg-[#061224]/70 px-3.5 py-2 font-mono text-xs tracking-wider text-cyan-200 backdrop-blur-md transition hover:border-cyan-300/60 hover:text-cyan-50"
      >
        <Activity className="h-3.5 w-3.5 text-cyan-400" />
        <span>ANIMATION LAB</span>
      </button>

      {open && (
        <div className="mt-2.5 min-h-0 w-72 overflow-y-auto rounded-xl border border-cyan-400/25 bg-[#061224]/75 p-4 text-xs text-cyan-100 shadow-[0_0_24px_rgba(0,240,255,0.08)] backdrop-blur-md">
          {/* State Machine */}
          <div className="mb-3">
            <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] uppercase tracking-wider text-cyan-300/80">
              <span>State Machine</span>
              <span className="text-cyan-300">{avatarState}</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {FSM_STATES.map((st) => {
                const active = st === avatarState;
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setAvatarState(st)}
                    className={`rounded-lg border px-2 py-1.5 font-mono text-[10px] tracking-wide transition ${
                      active
                        ? 'border-cyan-400 bg-cyan-400/15 text-cyan-50 shadow-[0_0_10px_rgba(0,240,255,0.2)]'
                        : 'border-cyan-400/20 bg-[#040c1a]/60 text-cyan-200/75 hover:border-cyan-400/45'
                    }`}
                  >
                    {st}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Facial Expressions */}
          <div className="border-t border-cyan-400/15 pt-3">
            <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-cyan-300/80">
              <Sparkles className="h-3 w-3 text-cyan-400" />
              <span>Facial Expressions</span>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {AVATAR_EXPRESSIONS.map((expr) => {
                const active = expr === avatarExpression;
                const supported =
                  expr === 'neutral' ||
                  !capabilities ||
                  capabilities.availableExpressions.includes(expr);
                return (
                  <button
                    key={expr}
                    type="button"
                    onClick={() => setAvatarExpression(expr)}
                    title={supported ? EXPRESSION_LABELS[expr] : `${EXPRESSION_LABELS[expr]} (not in VRM)`}
                    className={`rounded-lg border px-2 py-1.5 font-mono text-[10px] transition ${
                      active
                        ? 'border-cyan-400 bg-cyan-400/15 text-cyan-50 shadow-[0_0_10px_rgba(0,240,255,0.2)]'
                        : 'border-cyan-400/20 bg-[#040c1a]/60 text-cyan-200/75 hover:border-cyan-400/45'
                    } ${!supported ? 'opacity-50' : ''}`}
                  >
                    {EXPRESSION_LABELS[expr]}
                  </button>
                );
              })}
            </div>

            <label className="mt-2.5 block">
              <div className="mb-1 flex justify-between font-mono text-[11px] text-cyan-200/90">
                <span>Expression Weight</span>
                <span>{Math.round(expressionIntensity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.25}
                max={1}
                step={0.05}
                value={expressionIntensity}
                onChange={(e) =>
                  setAvatarExpression(avatarExpression, Number.parseFloat(e.target.value))
                }
                className="h-1.5 w-full cursor-pointer accent-cyan-400"
              />
            </label>
          </div>

          {/* Lip Synchronization */}
          <div className="mt-3 border-t border-cyan-400/15 pt-3">
            <div className="mb-1.5 flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-cyan-300/80">
              <AudioLines className="h-3 w-3 text-cyan-400" />
              <span>Lip-Sync & Visemes</span>
            </div>

            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={handleSampleSpeech}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border py-1.5 font-mono text-[11px] transition ${
                  sampleAudioPlaying
                    ? 'border-amber-400/60 bg-amber-500/20 text-amber-100'
                    : 'border-cyan-400/35 bg-cyan-400/10 text-cyan-100 hover:border-cyan-300'
                }`}
              >
                {sampleAudioPlaying ? (
                  <>
                    <Square className="h-3 w-3" />
                    <span>Stop Sample</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="h-3.5 w-3.5 text-cyan-300" />
                    <span>Sample Audio</span>
                  </>
                )}
              </button>

              <input
                ref={audioInputRef}
                type="file"
                accept="audio/*"
                onChange={handleAudioFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => audioInputRef.current?.click()}
                className="rounded-lg border border-cyan-400/25 bg-[#040c1a]/70 px-2.5 py-1.5 font-mono text-[10px] text-cyan-200/85 transition hover:border-cyan-300/55"
              >
                Audio File
              </button>
            </div>

            {audioError && (
              <p className="mt-1.5 font-mono text-[10px] text-rose-300">{audioError}</p>
            )}

            <div className="mt-2 grid grid-cols-5 gap-1">
              {VRM_VISEMES.map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => animationBridge.triggerVisemePulse(v)}
                  className="rounded border border-cyan-400/25 bg-[#040c1a]/65 py-1 font-mono text-[10px] uppercase text-cyan-200 transition hover:border-cyan-300 hover:bg-cyan-400/15"
                >
                  {v}
                </button>
              ))}
            </div>
          </div>

          {/* Spring Bone Physics & Capabilities */}
          <div className="mt-3 space-y-2 border-t border-cyan-400/15 pt-3 font-mono text-[11px]">
            <label className="flex cursor-pointer items-center justify-between">
              <span className="text-cyan-200/90">Spring Bone Physics</span>
              <input
                type="checkbox"
                checked={springBonesEnabled}
                onChange={(e) => setSpringBonesEnabled(e.target.checked)}
                className="accent-cyan-400"
              />
            </label>

            {capabilities && (
              <div className="rounded-lg border border-cyan-400/15 bg-[#040c1a]/60 p-2 text-[10px] text-cyan-300/75">
                <div>Spring Joints: {capabilities.springBoneCount}</div>
                <div>LookAt Gaze: {capabilities.hasLookAt ? 'Active' : 'Unavailable'}</div>
                <div className="truncate">
                  Visemes: {capabilities.availableVisemes.join(', ') || 'None'}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}
