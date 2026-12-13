import type { VRMExpressionManager } from '@pixiv/three-vrm';

export type VrmVisemeName = 'aa' | 'ih' | 'ou' | 'ee' | 'oh';

export const VRM_VISEMES: readonly VrmVisemeName[] = ['aa', 'ih', 'ou', 'ee', 'oh'] as const;

export interface VisemeWeights {
  aa: number;
  ih: number;
  ou: number;
  ee: number;
  oh: number;
}

const MAX_SUMMED_VISEME_WEIGHT = 0.85;

/**
 * Normalizes and clamps viseme weights so combined mouth morph targets
 * never exceed safe deformation limits (prevents jaw/lip clipping).
 */
export function normalizeVisemeWeights(weights: VisemeWeights): void {
  let sum = 0;
  for (const key of VRM_VISEMES) {
    weights[key] = Math.min(1, Math.max(0, weights[key]));
    sum += weights[key];
  }
  if (sum > MAX_SUMMED_VISEME_WEIGHT && sum > 0.0001) {
    const scale = MAX_SUMMED_VISEME_WEIGHT / sum;
    for (const key of VRM_VISEMES) {
      weights[key] *= scale;
    }
  }
}

/**
 * Pure Web Audio API + VRM Viseme driver for real-time lip synchronization.
 * Supports live audio streams (M4 TTS integration), local audio files,
 * built-in synthesized sample speech, and individual viseme pulse tests.
 * Zero per-frame allocations in update().
 */
export class LipSyncVisemeDriver {
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeElementSource: MediaElementAudioSourceNode | null = null;
  private activeAudioElement: HTMLAudioElement | null = null;
  private activeObjectUrl: string | null = null;

  private readonly currentWeights: VisemeWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  private readonly targetWeights: VisemeWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

  private pulseViseme: VrmVisemeName | null = null;
  private pulseRemaining = 0;
  private isPlayingAudio = false;
  private onPlaybackStateChange?: (playing: boolean) => void;

  setOnPlaybackStateChange(cb?: (playing: boolean) => void): void {
    this.onPlaybackStateChange = cb;
  }

  get playing(): boolean {
    return this.isPlayingAudio;
  }

  private ensureAudioContext(): { ctx: AudioContext; analyser: AnalyserNode; freqData: Uint8Array<ArrayBuffer> } {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext();
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.65;
      this.analyser.connect(this.audioCtx.destination);
      this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    }
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume();
    }
    return {
      ctx: this.audioCtx,
      analyser: this.analyser!,
      freqData: this.freqData!,
    };
  }

  /**
   * Triggers a single VRM viseme pulse for visual verification (aa, ih, ou, ee, oh).
   */
  triggerVisemePulse(viseme: VrmVisemeName, durationSec = 0.65): void {
    this.pulseViseme = viseme;
    this.pulseRemaining = durationSec;
  }

  /**
   * Synthesizes a speech-cadence multi-vowel formant audio buffer in memory and routes it
   * through Web Audio AnalyserNode so M3 lip-sync is testable offline with real audio.
   */
  async playSampleSpeech(): Promise<void> {
    this.stop();
    const { ctx, analyser } = this.ensureAudioContext();

    const sampleRate = ctx.sampleRate;
    const duration = 3.1;
    const totalSamples = Math.floor(sampleRate * duration);
    const buffer = ctx.createBuffer(1, totalSamples, sampleRate);
    const data = buffer.getChannelData(0);

    // Syllable segments sweeping distinct formant bands to exercise aa, ih, ou, ee, oh
    const syllables: Array<{ start: number; end: number; f1: number; f2: number; pitch: number }> = [
      { start: 0.05, end: 0.34, f1: 780, f2: 1250, pitch: 215 }, // aa
      { start: 0.39, end: 0.68, f1: 420, f2: 2250, pitch: 230 }, // ee
      { start: 0.74, end: 1.05, f1: 360, f2: 880, pitch: 205 },  // ou
      { start: 1.18, end: 1.48, f1: 540, f2: 960, pitch: 220 },  // oh
      { start: 1.54, end: 1.85, f1: 390, f2: 2100, pitch: 235 }, // ih
      { start: 1.94, end: 2.32, f1: 760, f2: 1280, pitch: 225 }, // aa
      { start: 2.38, end: 2.88, f1: 510, f2: 920, pitch: 198 },  // oh -> ou settle
    ];

    for (const syl of syllables) {
      const startIdx = Math.floor(syl.start * sampleRate);
      const endIdx = Math.min(totalSamples, Math.floor(syl.end * sampleRate));
      const len = Math.max(1, endIdx - startIdx);

      for (let i = startIdx; i < endIdx; i += 1) {
        const localT = (i - startIdx) / sampleRate;
        const norm = (i - startIdx) / len;
        const env = Math.sin(norm * Math.PI);
        const f0 = Math.sin(2 * Math.PI * syl.pitch * localT) * 0.25;
        const formant1 = Math.sin(2 * Math.PI * syl.f1 * localT) * 0.45;
        const formant2 = Math.sin(2 * Math.PI * syl.f2 * localT) * 0.3;
        data[i] = (f0 + formant1 + formant2) * env * 0.42;
      }
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(analyser);

    this.activeSource = source;
    this.isPlayingAudio = true;
    this.onPlaybackStateChange?.(true);

    source.onended = () => {
      if (this.activeSource === source) {
        this.activeSource = null;
        this.isPlayingAudio = false;
        this.onPlaybackStateChange?.(false);
      }
    };

    source.start();
  }

  /**
   * Plays a user-selected local audio file (.wav/.mp3/.ogg) through Web Audio AnalyserNode.
   */
  async playAudioFile(file: File): Promise<void> {
    this.stop();
    const { ctx, analyser } = this.ensureAudioContext();

    const objectUrl = URL.createObjectURL(file);
    const audioEl = new Audio(objectUrl);
    audioEl.crossOrigin = 'anonymous';

    const mediaSource = ctx.createMediaElementSource(audioEl);
    mediaSource.connect(analyser);

    this.activeObjectUrl = objectUrl;
    this.activeAudioElement = audioEl;
    this.activeElementSource = mediaSource;
    this.isPlayingAudio = true;
    this.onPlaybackStateChange?.(true);

    audioEl.onended = () => {
      this.stop();
    };
    audioEl.onerror = () => {
      this.stop();
    };

    await audioEl.play();
  }

  /**
   * Connects an arbitrary external Web Audio node (ready for M4 TTS audio chunks).
   */
  attachExternalAudioNode(node: AudioNode): void {
    const { analyser } = this.ensureAudioContext();
    node.connect(analyser);
    this.isPlayingAudio = true;
    this.onPlaybackStateChange?.(true);
  }

  stop(): void {
    if (this.activeSource) {
      try {
        this.activeSource.stop();
      } catch {
        // Ignore already-stopped AudioBufferSourceNode
      }
      this.activeSource.disconnect();
      this.activeSource = null;
    }

    if (this.activeAudioElement) {
      this.activeAudioElement.pause();
      this.activeAudioElement.src = '';
      this.activeAudioElement = null;
    }

    if (this.activeElementSource) {
      this.activeElementSource.disconnect();
      this.activeElementSource = null;
    }

    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }

    if (this.isPlayingAudio) {
      this.isPlayingAudio = false;
      this.onPlaybackStateChange?.(false);
    }
  }

  dispose(): void {
    this.stop();
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
      this.analyser = null;
      this.freqData = null;
    }
  }

  /**
   * Computes smoothed viseme weights from active audio/pulse and applies them
   * cleanly to the VRMExpressionManager, respecting expression mouth-open attenuation.
   */
  update(
    delta: number,
    expressionManager: VRMExpressionManager | null | undefined,
    mouthAttenuation = 1.0,
  ): void {
    this.targetWeights.aa = 0;
    this.targetWeights.ih = 0;
    this.targetWeights.ou = 0;
    this.targetWeights.ee = 0;
    this.targetWeights.oh = 0;

    if (this.pulseRemaining > 0 && this.pulseViseme) {
      this.pulseRemaining = Math.max(0, this.pulseRemaining - delta);
      const envelope = this.pulseRemaining > 0.12 ? 0.78 : (this.pulseRemaining / 0.12) * 0.78;
      this.targetWeights[this.pulseViseme] = envelope;
      if (this.pulseRemaining === 0) {
        this.pulseViseme = null;
      }
    } else if (this.isPlayingAudio && this.analyser && this.freqData && this.audioCtx) {
      this.analyser.getByteFrequencyData(this.freqData);

      const nyquist = this.audioCtx.sampleRate / 2;
      const binHz = nyquist / this.freqData.length;

      let lowEnergy = 0;
      let lowCount = 0;
      let midEnergy = 0;
      let midCount = 0;
      let highEnergy = 0;
      let highCount = 0;

      for (let i = 1; i < this.freqData.length; i += 1) {
        const hz = i * binHz;
        const val = this.freqData[i] / 255;
        if (hz >= 180 && hz < 650) {
          lowEnergy += val;
          lowCount += 1;
        } else if (hz >= 650 && hz < 1550) {
          midEnergy += val;
          midCount += 1;
        } else if (hz >= 1550 && hz < 3400) {
          highEnergy += val;
          highCount += 1;
        }
      }

      const lowAvg = lowCount > 0 ? lowEnergy / lowCount : 0;
      const midAvg = midCount > 0 ? midEnergy / midCount : 0;
      const highAvg = highCount > 0 ? highEnergy / highCount : 0;
      const total = lowAvg * 0.35 + midAvg * 0.4 + highAvg * 0.25;

      // Noise gate keeps mouth naturally closed during silence/pauses
      if (total > 0.055) {
        const gain = Math.min(1.0, (total - 0.055) * 3.1);
        const bandSum = lowAvg + midAvg + highAvg + 0.0001;
        const lowShare = lowAvg / bandSum;
        const midShare = midAvg / bandSum;
        const highShare = highAvg / bandSum;

        // Map spectral formant balance across VRM 5-vowel visemes
        this.targetWeights.aa = gain * (midShare * 1.15);
        this.targetWeights.oh = gain * (lowShare * 0.72 + midShare * 0.35);
        this.targetWeights.ou = gain * (lowShare * 0.78);
        this.targetWeights.ee = gain * (highShare * 0.95);
        this.targetWeights.ih = gain * (highShare * 0.65 + midShare * 0.25);
      }
    }

    normalizeVisemeWeights(this.targetWeights);

    // Smooth attack (fast) and release (slightly softer) for organic speech cadence
    for (const key of VRM_VISEMES) {
      const target = this.targetWeights[key] * mouthAttenuation;
      const current = this.currentWeights[key];
      const speed = target > current ? 26 : 16;
      const alpha = 1 - Math.exp(-speed * delta);
      const next = current + (target - current) * alpha;
      this.currentWeights[key] = next < 0.002 ? 0 : next;

      expressionManager?.setValue(key, this.currentWeights[key]);
    }
  }
}
