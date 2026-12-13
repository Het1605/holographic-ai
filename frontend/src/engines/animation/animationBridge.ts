import type { AnimationEngine } from './AnimationEngine';
import type { VrmVisemeName } from './LipSyncVisemeDriver';

let activeEngine: AnimationEngine | null = null;

/**
 * Imperative bridge connecting discrete UI/VoiceEngine triggers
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
    activeEngine?.lipSync.setSpeechSynthesisState(false);
  },
  triggerVisemePulse(viseme: VrmVisemeName): void {
    activeEngine?.lipSync.triggerVisemePulse(viseme);
  },
  setExternalAnalyser(analyser: AnalyserNode | null, sampleRate = 48000): void {
    activeEngine?.lipSync.setExternalAnalyser(analyser, sampleRate);
  },
  setSpeechSynthesisState(active: boolean, paused = false, rate = 1.0): void {
    activeEngine?.lipSync.setSpeechSynthesisState(active, paused, rate);
  },
  triggerWordBoundaryViseme(word: string, rate = 1.0): void {
    activeEngine?.lipSync.triggerWordBoundaryViseme(word, rate);
  },
};
