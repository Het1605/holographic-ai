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
 * Extracts a short sequence of VRM mouth visemes from spoken word text
 * for smooth speechSynthesis boundary lip-sync.
 */
export function extractVisemesFromWord(word: string): VrmVisemeName[] {
  const lower = word.toLowerCase();
  const result: VrmVisemeName[] = [];
  for (let i = 0; i < lower.length && result.length < 3; i += 1) {
    const ch = lower[i];
    let v: VrmVisemeName | null = null;
    if (ch === 'a') v = 'aa';
    else if (ch === 'e') v = 'ee';
    else if (ch === 'i' || ch === 'y') v = 'ih';
    else if (ch === 'o') v = 'oh';
    else if (ch === 'u' || ch === 'w') v = 'ou';
    if (v && result[result.length - 1] !== v) {
      result.push(v);
    }
  }
  return result.length > 0 ? result : ['aa'];
}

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
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeElementSource: MediaElementAudioSourceNode | null = null;
  private activeAudioElement: HTMLAudioElement | null = null;
  private activeObjectUrl: string | null = null;

  private readonly currentWeights: VisemeWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  private readonly targetWeights: VisemeWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  private readonly formantScores: VisemeWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

  private pulseViseme: VrmVisemeName | null = null;
  private pulseRemaining = 0;
  private isPlayingAudio = false;
  private externalAnalyser: AnalyserNode | null = null;
  private externalSampleRate = 48000;
  private externalFreqData: Uint8Array<ArrayBuffer> | null = null;
  private externalTimeData: Uint8Array<ArrayBuffer> | null = null;
  private speechPeakRms = 0.08;

  private synthActive = false;
  private synthPaused = false;
  private synthRate = 1.0;
  private synthClock = 0;
  private synthWordSeq: VrmVisemeName[] = ['aa'];
  private synthWordTimer = 0;
  private synthWordDuration = 0.25;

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
      this.analyser.smoothingTimeConstant = 0.25;
      this.analyser.connect(this.audioCtx.destination);
      this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.timeData = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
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

  /**
   * Binds an external AudioOutputService AnalyserNode for FFT-driven lip-sync.
   */
  setExternalAnalyser(analyser: AnalyserNode | null, sampleRate = 48000): void {
    this.externalAnalyser = analyser;
    this.externalSampleRate = sampleRate;
    this.externalFreqData = analyser
      ? new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
      : null;
    this.externalTimeData = analyser
      ? new Uint8Array(new ArrayBuffer(analyser.fftSize))
      : null;
    if (!analyser) {
      this.speechPeakRms = 0.08;
    }
  }

  /**
   * Drives organic syllable lip-sync during browser SpeechSynthesis playback
   * (which cannot expose an AnalyserNode stream in browsers).
   */
  setSpeechSynthesisState(active: boolean, paused = false, rate = 1.0): void {
    this.synthActive = active;
    this.synthPaused = paused;
    this.synthRate = Math.max(0.5, Math.min(2.0, rate));
    if (!active) {
      this.synthWordTimer = 0;
      this.synthClock = 0;
    }
  }

  triggerWordBoundaryViseme(word: string, rate = 1.0): void {
    this.synthRate = Math.max(0.5, Math.min(2.0, rate));
    this.synthWordSeq = extractVisemesFromWord(word);
    this.synthWordDuration = Math.max(0.14, Math.min(0.42, (0.12 + word.length * 0.032) / this.synthRate));
    this.synthWordTimer = this.synthWordDuration;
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
      this.timeData = null;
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
    } else {
      const activeAnalyser = this.externalAnalyser ?? (this.isPlayingAudio ? this.analyser : null);
      const activeFreqData =
        this.externalAnalyser && this.externalFreqData
          ? this.externalFreqData
          : this.isPlayingAudio
            ? this.freqData
            : null;
      const activeTimeData =
        this.externalAnalyser && this.externalTimeData
          ? this.externalTimeData
          : this.isPlayingAudio
            ? this.timeData
            : null;
      const sampleRate = this.externalAnalyser
        ? this.externalSampleRate
        : (this.audioCtx?.sampleRate ?? 48000);

      if (activeAnalyser && activeFreqData && activeTimeData) {
        // 1. Instantaneous time-domain RMS for sharp syllable open/close transitions
        activeAnalyser.getByteTimeDomainData(activeTimeData);
        let sumSq = 0;
        for (let i = 0; i < activeTimeData.length; i += 1) {
          const sample = (activeTimeData[i] - 128) / 128;
          sumSq += sample * sample;
        }
        const rms = Math.sqrt(sumSq / activeTimeData.length);

        // Adaptive peak envelope tracks voice dynamics so syllables clearly open & close
        if (rms > this.speechPeakRms) {
          this.speechPeakRms = rms;
        } else {
          this.speechPeakRms = Math.max(
            0.08,
            this.speechPeakRms * Math.exp(-0.9 * delta),
          );
        }

        const noiseFloor = 0.018;
        const normalizedRms =
          rms > noiseFloor
            ? Math.min(1, (rms - noiseFloor) / Math.max(0.06, this.speechPeakRms - noiseFloor))
            : 0;
        // Nonlinear curve keeps consonants/micro-pauses nearly closed while syllables pop cleanly
        const jawOpen = Math.pow(normalizedRms, 1.25);

        if (jawOpen > 0.04) {
          activeAnalyser.getByteFrequencyData(activeFreqData);
          const nyquist = sampleRate / 2;
          const binHz = nyquist / activeFreqData.length;

          let lowEnergy = 0;
          let lowCount = 0;
          let midEnergy = 0;
          let midCount = 0;
          let highEnergy = 0;
          let highCount = 0;

          for (let i = 1; i < activeFreqData.length; i += 1) {
            const hz = i * binHz;
            const val = activeFreqData[i] / 255;
            if (hz >= 180 && hz < 650) {
              lowEnergy += val;
              lowCount += 1;
            } else if (hz >= 650 && hz < 1650) {
              midEnergy += val;
              midCount += 1;
            } else if (hz >= 1650 && hz < 3800) {
              highEnergy += val;
              highCount += 1;
            }
          }

          const lowAvg = lowCount > 0 ? lowEnergy / lowCount : 0;
          const midAvg = midCount > 0 ? midEnergy / midCount : 0;
          const highAvg = highCount > 0 ? highEnergy / highCount : 0;
          const bandSum = lowAvg + midAvg + highAvg + 0.0001;

          const lowShare = lowAvg / bandSum;
          const midShare = midAvg / bandSum;
          const highShare = highAvg / bandSum;

          // Score all 5 vowels then keep only dominant + secondary shape for clear lip contrast
          this.formantScores.aa = midShare * 1.2;
          this.formantScores.oh = lowShare * 0.72 + midShare * 0.42;
          this.formantScores.ou = lowShare * 1.05;
          this.formantScores.ee = highShare * 1.15;
          this.formantScores.ih = highShare * 0.62 + midShare * 0.45;

          let topKey: VrmVisemeName = 'aa';
          let topScore = -1;
          let secondKey: VrmVisemeName = 'oh';
          let secondScore = -1;
          for (const key of VRM_VISEMES) {
            const sc = this.formantScores[key];
            if (sc > topScore) {
              secondKey = topKey;
              secondScore = topScore;
              topKey = key;
              topScore = sc;
            } else if (sc > secondScore) {
              secondKey = key;
              secondScore = sc;
            }
          }

          this.targetWeights[topKey] = jawOpen * 0.78;
          this.targetWeights[secondKey] = jawOpen * 0.22;
        }
      } else if (this.synthActive && !this.synthPaused) {
        this.synthClock += delta * this.synthRate;
        if (this.synthWordTimer > 0) {
          this.synthWordTimer = Math.max(0, this.synthWordTimer - delta);
          const progress = 1 - this.synthWordTimer / Math.max(0.05, this.synthWordDuration);
          const idx = Math.min(
            this.synthWordSeq.length - 1,
            Math.floor(progress * this.synthWordSeq.length),
          );
          const viseme = this.synthWordSeq[idx];
          const syllableWave = Math.sin(progress * Math.PI);
          this.targetWeights[viseme] = 0.28 + syllableWave * 0.42;
        } else {
          // Gentle cadence fallback for browsers/voices that omit word boundary events
          const pulse = Math.max(0, Math.sin(this.synthClock * 11.5));
          const cycleIdx = Math.floor(this.synthClock * 3.2) % VRM_VISEMES.length;
          const fallbackViseme = VRM_VISEMES[cycleIdx];
          this.targetWeights[fallbackViseme] = pulse * 0.46;
        }
      }
    }

    normalizeVisemeWeights(this.targetWeights);

    // Snappy syllable attack/release so mouth closes crisply between spoken words
    for (const key of VRM_VISEMES) {
      const target = this.targetWeights[key] * mouthAttenuation;
      const current = this.currentWeights[key];
      const speed = target > current ? 34 : 24;
      const alpha = 1 - Math.exp(-speed * delta);
      const next = current + (target - current) * alpha;
      this.currentWeights[key] = next < 0.002 ? 0 : next;

      expressionManager?.setValue(key, this.currentWeights[key]);
    }
  }
}
