import type { AudioOutputService } from './AudioOutputService';
import type {
  TtsProviderAdapter,
  TtsProviderCallbacks,
  TtsSpeakOptions,
  VoiceOption,
} from './voiceTypes';

const API_BASE = import.meta.env?.VITE_API_BASE_URL ?? '';

interface KokoroVoicesPayload {
  available: boolean;
  provider: string;
  default_voice: string;
  voices: VoiceOption[];
}

/**
 * Local Neural TTS adapter backed by the FastAPI Kokoro-82M ONNX endpoint.
 * Streams synthesized WAV audio into AudioOutputService so Web Audio GainNode,
 * waveform visualizer, pause/stop/barge-in, and true FFT lip-sync work automatically.
 */
export class BackendKokoroTtsAdapter implements TtsProviderAdapter {
  readonly providerId = 'kokoro-onnx';
  private readonly audioOutput: AudioOutputService;
  private cachedVoices: VoiceOption[] = [];
  private available = false;
  private defaultVoice = 'af_heart';
  private activeAbort: AbortController | null = null;
  private listeners = new Set<(voices: VoiceOption[]) => void>();

  constructor(audioOutput: AudioOutputService) {
    this.audioOutput = audioOutput;
  }

  isSupported(): boolean {
    return typeof fetch !== 'undefined' && typeof AudioContext !== 'undefined';
  }

  get isBackendReady(): boolean {
    return this.available;
  }

  async refreshVoices(): Promise<boolean> {
    try {
      const resp = await fetch(`${API_BASE}/api/v1/voice/tts/voices`);
      if (!resp.ok) {
        this.available = false;
        return false;
      }
      const data = (await resp.json()) as KokoroVoicesPayload;
      this.available = Boolean(data.available);
      this.defaultVoice = data.default_voice || 'af_heart';
      this.cachedVoices = Array.isArray(data.voices) ? data.voices : [];
      for (const listener of this.listeners) {
        listener(this.cachedVoices);
      }
      return this.available;
    } catch {
      this.available = false;
      return false;
    }
  }

  getVoices(): VoiceOption[] {
    return this.cachedVoices;
  }

  onVoicesChanged(cb: (voices: VoiceOption[]) => void): () => void {
    this.listeners.add(cb);
    if (this.cachedVoices.length > 0) {
      cb(this.cachedVoices);
    }
    return () => {
      this.listeners.delete(cb);
    };
  }

  async synthesizeBlob(
    options: TtsSpeakOptions,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const cleanText = options.text.trim();
    if (!cleanText) {
      throw new Error('Cannot speak empty text.');
    }

    const chosenVoice =
      options.voiceId && this.cachedVoices.some((v) => v.id === options.voiceId)
        ? options.voiceId
        : this.defaultVoice;

    const resp = await fetch(`${API_BASE}/api/v1/voice/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        text: cleanText,
        voice: chosenVoice,
        speed: options.rate,
        lang: 'en-us',
      }),
    });

    if (!resp.ok) {
      let detail = `Kokoro TTS failed (${resp.status})`;
      try {
        const errJson = (await resp.json()) as { detail?: string };
        if (errJson.detail) detail = errJson.detail;
      } catch {
        // Ignore non-JSON error body
      }
      throw new Error(detail);
    }

    return resp.blob();
  }

  async speak(options: TtsSpeakOptions, callbacks: TtsProviderCallbacks): Promise<void> {
    const cleanText = options.text.trim();
    if (!cleanText) {
      throw new Error('Cannot speak empty text.');
    }

    this.stop();
    const controller = new AbortController();
    this.activeAbort = controller;

    let wavBlob: Blob;
    try {
      wavBlob = await this.synthesizeBlob(options, controller.signal);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        callbacks.onEnd();
        return;
      }
      const message = err instanceof Error ? err.message : 'Unable to reach Kokoro TTS backend.';
      callbacks.onError(message);
      throw err;
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }

    if (controller.signal.aborted) {
      callbacks.onEnd();
      return;
    }

    try {
      callbacks.onStart();
      await this.audioOutput.playBlob(wavBlob);
      callbacks.onEnd();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Kokoro audio playback failed.';
      callbacks.onError(message);
      throw err;
    }
  }

  pause(): void {
    this.audioOutput.pause();
  }

  resume(): void {
    this.audioOutput.resume();
  }

  stop(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.audioOutput.stop();
  }
}
