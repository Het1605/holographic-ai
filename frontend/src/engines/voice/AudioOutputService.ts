/**
 * Unified Web Audio output service supporting GainNode volume control, pause/resume,
 * stop/barge-in, and an AnalyserNode tap for synchronized M3 LipSyncVisemeDriver & visualizers.
 */
export class AudioOutputService {
  private audioCtx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private readonly visualizerBins = new Float32Array(24);

  private activeSource: AudioBufferSourceNode | null = null;
  private activePlaybackResolve: (() => void) | null = null;
  private playbackToken = 0;

  private volume = 0.9;
  private playing = false;
  private paused = false;
  private onStateChange?: (playing: boolean, paused: boolean) => void;

  setOnStateChange(cb?: (playing: boolean, paused: boolean) => void): void {
    this.onStateChange = cb;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get currentVolume(): number {
    return this.volume;
  }

  get analyserNode(): AnalyserNode | null {
    return this.analyser;
  }

  get sampleRate(): number {
    return this.audioCtx?.sampleRate ?? 48000;
  }

  ensureContext(): { ctx: AudioContext; gain: GainNode; analyser: AnalyserNode } {
    if (!this.audioCtx) {
      this.audioCtx = new AudioContext();
      this.gainNode = this.audioCtx.createGain();
      this.gainNode.gain.value = this.volume;

      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.25;

      // Route audio -> analyser -> gain -> destination so FFT lip-sync stays crisp at any volume
      this.analyser.connect(this.gainNode);
      this.gainNode.connect(this.audioCtx.destination);
      this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    }

    if (this.audioCtx.state === 'suspended' && !this.paused) {
      void this.audioCtx.resume();
    }

    return {
      ctx: this.audioCtx,
      gain: this.gainNode!,
      analyser: this.analyser!,
    };
  }

  setVolume(volume: number): void {
    this.volume = Math.min(1, Math.max(0, volume));
    if (this.gainNode) {
      this.gainNode.gain.value = this.volume;
    }
  }

  async playBuffer(buffer: AudioBuffer): Promise<void> {
    this.stop();
    const { ctx, analyser } = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(analyser);

    this.activeSource = source;
    this.playing = true;
    this.paused = false;
    this.onStateChange?.(true, false);

    return new Promise<void>((resolve) => {
      this.activePlaybackResolve = resolve;
      source.onended = () => {
        if (this.activeSource === source) {
          this.activeSource = null;
          this.playing = false;
          this.paused = false;
          this.onStateChange?.(false, false);
        }
        if (this.activePlaybackResolve === resolve) {
          this.activePlaybackResolve = null;
        }
        resolve();
      };
      source.start();
    });
  }

  async decodeBlob(blob: Blob): Promise<AudioBuffer> {
    const { ctx } = this.ensureContext();
    const arrayBuffer = await blob.arrayBuffer();
    return ctx.decodeAudioData(arrayBuffer);
  }

  async playBlob(blob: Blob): Promise<void> {
    this.stop();
    const token = ++this.playbackToken;
    const { ctx } = this.ensureContext();
    const arrayBuffer = await blob.arrayBuffer();
    if (token !== this.playbackToken) return;
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    if (token !== this.playbackToken) return;
    await this.playBuffer(audioBuffer);
  }

  /**
   * Generates a clean speech-like multi-vowel audio buffer to test AudioOutputService + lip-sync.
   */
  async playSampleAudio(): Promise<void> {
    const { ctx } = this.ensureContext();
    const sampleRate = ctx.sampleRate;
    const duration = 2.8;
    const total = Math.floor(sampleRate * duration);
    const buffer = ctx.createBuffer(1, total, sampleRate);
    const data = buffer.getChannelData(0);

    const syllables = [
      { start: 0.05, end: 0.34, f1: 780, f2: 1250, pitch: 215 },
      { start: 0.4, end: 0.72, f1: 420, f2: 2250, pitch: 230 },
      { start: 0.8, end: 1.12, f1: 360, f2: 880, pitch: 205 },
      { start: 1.24, end: 1.56, f1: 540, f2: 960, pitch: 220 },
      { start: 1.65, end: 2.02, f1: 390, f2: 2100, pitch: 235 },
      { start: 2.1, end: 2.65, f1: 740, f2: 1200, pitch: 210 },
    ];

    for (const syl of syllables) {
      const s = Math.floor(syl.start * sampleRate);
      const e = Math.min(total, Math.floor(syl.end * sampleRate));
      const len = Math.max(1, e - s);
      for (let i = s; i < e; i += 1) {
        const lt = (i - s) / sampleRate;
        const env = Math.sin(((i - s) / len) * Math.PI);
        data[i] =
          (Math.sin(2 * Math.PI * syl.pitch * lt) * 0.25 +
            Math.sin(2 * Math.PI * syl.f1 * lt) * 0.45 +
            Math.sin(2 * Math.PI * syl.f2 * lt) * 0.3) *
          env *
          0.42;
      }
    }

    await this.playBuffer(buffer);
  }

  pause(): void {
    if (!this.playing || this.paused) return;
    if (this.audioCtx && this.audioCtx.state === 'running') {
      void this.audioCtx.suspend();
    }
    this.paused = true;
    this.onStateChange?.(true, true);
  }

  resume(): void {
    if (!this.playing || !this.paused) return;
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume();
    }
    this.paused = false;
    this.onStateChange?.(true, false);
  }

  sampleVisualizerBins(): Float32Array {
    if (!this.playing || this.paused || !this.analyser || !this.freqData) {
      this.visualizerBins.fill(0);
      return this.visualizerBins;
    }

    this.analyser.getByteFrequencyData(this.freqData);
    const binCount = this.visualizerBins.length;
    const usable = Math.floor(this.freqData.length * 0.45);
    const step = Math.max(1, Math.floor(usable / binCount));

    for (let b = 0; b < binCount; b += 1) {
      let acc = 0;
      const start = b * step;
      for (let j = 0; j < step; j += 1) {
        acc += this.freqData[start + j] ?? 0;
      }
      this.visualizerBins[b] = Math.min(1, (acc / (step * 255)) * 1.5);
    }

    return this.visualizerBins;
  }

  stop(): void {
    this.playbackToken += 1;
    if (this.activeSource) {
      const source = this.activeSource;
      this.activeSource = null;
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Ignore already stopped buffer source
      }
      source.disconnect();
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume();
    }
    if (this.playing || this.paused) {
      this.playing = false;
      this.paused = false;
      this.onStateChange?.(false, false);
    }
    if (this.activePlaybackResolve) {
      const resolve = this.activePlaybackResolve;
      this.activePlaybackResolve = null;
      resolve();
    }
  }

  dispose(): void {
    this.stop();
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
      this.gainNode = null;
      this.analyser = null;
      this.freqData = null;
    }
  }
}
