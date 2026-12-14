import type { VadStatus } from './voiceTypes';

export interface VadCallbacks {
  onSpeechStart?: () => void;
  onSpeechEnd?: () => void;
  onSilence?: () => void;
  onStatusChange?: (status: VadStatus) => void;
}

export interface VadOptions {
  speechThreshold?: number;
  minSpeechMs?: number;
  silenceHangoverMs?: number;
  longSilenceMs?: number;
}

/**
 * Deterministic Voice Activity Detector with attack debounce and hangover smoothing.
 * Detects speech start, speech end, and sustained silence, providing the hook for
 * barge-in TTS interruption when the user speaks over the assistant.
 */
export class VoiceActivityDetector {
  private speechThreshold: number;
  private minSpeechMs: number;
  private silenceHangoverMs: number;
  private longSilenceMs: number;

  private status: VadStatus = 'inactive';
  private activeSpeechMs = 0;
  private silenceMs = 0;
  private silenceNotified = false;
  private callbacks: VadCallbacks;

  constructor(options?: VadOptions, callbacks: VadCallbacks = {}) {
    this.speechThreshold = options?.speechThreshold ?? 0.045;
    this.minSpeechMs = options?.minSpeechMs ?? 90;
    this.silenceHangoverMs = options?.silenceHangoverMs ?? 650;
    this.longSilenceMs = options?.longSilenceMs ?? 3000;
    this.callbacks = callbacks;
  }

  get currentStatus(): VadStatus {
    return this.status;
  }

  setThreshold(threshold: number): void {
    this.speechThreshold = Math.min(0.4, Math.max(0.01, threshold));
  }

  setMinSpeechMs(ms: number): void {
    this.minSpeechMs = Math.min(1000, Math.max(40, ms));
  }

  setCallbacks(callbacks: VadCallbacks): void {
    this.callbacks = callbacks;
  }

  activate(): void {
    this.activeSpeechMs = 0;
    this.silenceMs = 0;
    this.silenceNotified = false;
    this.setStatus('silence');
  }

  deactivate(): void {
    const wasSpeaking = this.status === 'speaking';
    this.activeSpeechMs = 0;
    this.silenceMs = 0;
    this.silenceNotified = false;
    if (wasSpeaking) {
      this.callbacks.onSpeechEnd?.();
    }
    this.setStatus('inactive');
  }

  private setStatus(next: VadStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.callbacks.onStatusChange?.(next);
  }

  /**
   * Feeds a live microphone RMS amplitude and elapsed deltaMs into the VAD state machine.
   */
  processRms(rms: number, deltaMs: number): VadStatus {
    if (this.status === 'inactive') return this.status;

    const isVoiceFrame = rms >= this.speechThreshold;

    if (isVoiceFrame) {
      this.silenceMs = 0;
      this.silenceNotified = false;
      this.activeSpeechMs += deltaMs;

      if (this.status !== 'speaking' && this.activeSpeechMs >= this.minSpeechMs) {
        this.setStatus('speaking');
        this.callbacks.onSpeechStart?.();
      }
      return this.status;
    }

    this.activeSpeechMs = 0;
    this.silenceMs += deltaMs;

    if (this.status === 'speaking' && this.silenceMs >= this.silenceHangoverMs) {
      this.setStatus('silence');
      this.callbacks.onSpeechEnd?.();
    } else if (
      this.status === 'silence' &&
      !this.silenceNotified &&
      this.silenceMs >= this.longSilenceMs
    ) {
      this.silenceNotified = true;
      this.callbacks.onSilence?.();
    }

    return this.status;
  }
}
