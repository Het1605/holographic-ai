import type { MicPermissionState } from './voiceTypes';

export interface MicAudioFrame {
  rms: number;
  peak: number;
  bins: Float32Array;
}

/**
 * Manages browser microphone capture, permissions, Web Audio AnalyserNode telemetry,
 * and pre-allocated waveform bin extraction with zero per-frame GC allocations.
 */
export class AudioInputService {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private readonly waveformBins: Float32Array;
  private active = false;

  constructor(binCount = 24) {
    this.waveformBins = new Float32Array(binCount);
  }

  static isSupported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof AudioContext !== 'undefined'
    );
  }

  static async queryPermission(): Promise<MicPermissionState> {
    if (!AudioInputService.isSupported()) return 'unsupported';
    if (!navigator.permissions?.query) return 'unknown';
    try {
      const status = await navigator.permissions.query({
        name: 'microphone' as PermissionName,
      });
      if (status.state === 'granted' || status.state === 'denied') {
        return status.state;
      }
      return 'unknown';
    } catch {
      return 'unknown';
    }
  }

  get isActive(): boolean {
    return this.active;
  }

  get mediaStream(): MediaStream | null {
    return this.stream;
  }

  async start(): Promise<void> {
    if (this.active) return;
    if (!AudioInputService.isSupported()) {
      throw new Error('Microphone capture or Web Audio API is not supported in this browser.');
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (error) {
      if (error instanceof DOMException) {
        if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
          throw new Error('Microphone permission denied. Allow mic access in browser settings.');
        }
        if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
          throw new Error('No microphone input device was found.');
        }
        if (error.name === 'NotReadableError') {
          throw new Error('Microphone is currently busy or unreadable by another application.');
        }
      }
      throw new Error('Unable to access microphone input.');
    }

    const ctx = new AudioContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.72;
    source.connect(analyser);

    this.stream = stream;
    this.audioCtx = ctx;
    this.sourceNode = source;
    this.analyser = analyser;
    this.timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    this.freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    this.active = true;
  }

  /**
   * Samples live RMS, peak, and normalized 24-band waveform bins without allocations.
   */
  sampleFrame(): MicAudioFrame {
    if (!this.active || !this.analyser || !this.timeData || !this.freqData) {
      this.waveformBins.fill(0);
      return { rms: 0, peak: 0, bins: this.waveformBins };
    }

    this.analyser.getByteTimeDomainData(this.timeData);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < this.timeData.length; i += 1) {
      const centered = (this.timeData[i] - 128) / 128;
      const abs = Math.abs(centered);
      if (abs > peak) peak = abs;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);

    this.analyser.getByteFrequencyData(this.freqData);
    const binCount = this.waveformBins.length;
    const usableBins = Math.floor(this.freqData.length * 0.45);
    const step = Math.max(1, Math.floor(usableBins / binCount));

    for (let b = 0; b < binCount; b += 1) {
      let acc = 0;
      const start = b * step;
      for (let j = 0; j < step; j += 1) {
        acc += this.freqData[start + j] ?? 0;
      }
      this.waveformBins[b] = Math.min(1, acc / (step * 255) * 1.65);
    }

    return { rms, peak, bins: this.waveformBins };
  }

  stop(): void {
    this.active = false;
    this.waveformBins.fill(0);

    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.analyser) {
      this.analyser.disconnect();
      this.analyser = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
    this.timeData = null;
    this.freqData = null;
  }
}
