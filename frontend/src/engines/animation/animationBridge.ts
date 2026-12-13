import type { AnimationEngine } from './AnimationEngine';
import type { VrmVisemeName } from './LipSyncVisemeDriver';

let activeEngine: AnimationEngine | null = null;

/**
 * Imperative bridge connecting discrete UI/future-voice test triggers
 * to the active AnimationEngine without introducing React re-renders in useFrame.
 */
export const animationBridge = {
  register(engine: AnimationEngine | null): void {
    activeEngine = engine;
  },
  async playSampleSpeech(): Promise<void> {
    await activeEngine?.lipSync.playSampleSpeech();
  },
  async playAudioFile(file: File): Promise<void> {
    await activeEngine?.lipSync.playAudioFile(file);
  },
  stopAudio(): void {
    activeEngine?.lipSync.stop();
  },
  triggerVisemePulse(viseme: VrmVisemeName): void {
    activeEngine?.lipSync.triggerVisemePulse(viseme);
  },
};
