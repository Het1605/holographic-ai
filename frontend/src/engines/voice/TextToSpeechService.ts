import type {
  TtsPlaybackStatus,
  TtsProviderAdapter,
  TtsProviderCallbacks,
  TtsSpeakOptions,
  VoiceOption,
} from './voiceTypes';

const ENGLISH_FEMALE_VOICE_PATTERNS = [
  'samantha',
  'ava',
  'allison',
  'susan',
  'victoria',
  'karen',
  'tessa',
  'moira',
  'fiona',
  'serena',
  'kate',
  'stephanie',
  'zoe',
  'nicky',
  'shelley',
  'sandy',
  'kathy',
  'google us english',
  'google uk english female',
  'aria',
  'jenny',
  'zira',
  'female',
];

function isEnglishFemaleSystemVoice(voice: SpeechSynthesisVoice): boolean {
  const lang = voice.lang.toLowerCase();
  if (!lang.startsWith('en')) return false;
  const name = voice.name.toLowerCase();
  if (name.includes('male') && !name.includes('female')) return false;
  return ENGLISH_FEMALE_VOICE_PATTERNS.some((pattern) => name.includes(pattern));
}

/**
 * Browser-native Web SpeechSynthesis TTS adapter.
 * Filters to clean English female voices and supports voice selection,
 * rate, pitch, volume, pause/resume/stop, and word-boundary lip-sync callbacks.
 */
export class BrowserSpeechSynthesisTtsAdapter implements TtsProviderAdapter {
  readonly providerId = 'browser-speech-synthesis';
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private intentionalCancel = false;
  private cachedVoices: VoiceOption[] = [];

  isSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  private getFilteredNativeVoices(): SpeechSynthesisVoice[] {
    if (!this.isSupported()) return [];
    const all = window.speechSynthesis.getVoices();
    const filtered = all.filter(isEnglishFemaleSystemVoice);
    if (filtered.length > 0) {
      return filtered;
    }
    // Minimal fallback if platform exposes non-standard English voice names
    return all.filter((v) => v.lang.toLowerCase().startsWith('en')).slice(0, 8);
  }

  private mapVoices(): VoiceOption[] {
    const list = this.getFilteredNativeVoices();
    this.cachedVoices = list.map((v) => ({
      id: v.voiceURI,
      name: v.name,
      lang: v.lang,
      localService: v.localService,
      providerId: this.providerId,
    }));
    return this.cachedVoices;
  }

  getVoices(): VoiceOption[] {
    return this.mapVoices();
  }

  onVoicesChanged(cb: (voices: VoiceOption[]) => void): () => void {
    if (!this.isSupported()) return () => {};
    const handler = () => {
      cb(this.mapVoices());
    };
    window.speechSynthesis.addEventListener('voiceschanged', handler);
    // Emit immediately in case voices are already loaded
    cb(this.mapVoices());
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', handler);
    };
  }

  async speak(options: TtsSpeakOptions, callbacks: TtsProviderCallbacks): Promise<void> {
    if (!this.isSupported()) {
      throw new Error('Browser SpeechSynthesis API is not supported.');
    }
    const cleanText = options.text.trim();
    if (!cleanText) {
      throw new Error('Cannot speak empty text.');
    }

    this.stop();

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.rate = Math.min(2, Math.max(0.5, options.rate));
    utterance.pitch = Math.min(2, Math.max(0.5, options.pitch));
    utterance.volume = Math.min(1, Math.max(0, options.volume));

    const nativeVoices = this.getFilteredNativeVoices();
    const matchedVoice =
      (options.voiceId ? nativeVoices.find((v) => v.voiceURI === options.voiceId) : undefined) ??
      nativeVoices[0];
    if (matchedVoice) {
      utterance.voice = matchedVoice;
      utterance.lang = matchedVoice.lang;
    } else if (options.lang) {
      utterance.lang = options.lang;
    }

    this.activeUtterance = utterance;
    this.intentionalCancel = false;

    return new Promise<void>((resolve, reject) => {
      utterance.onstart = () => {
        callbacks.onStart();
      };

      utterance.onpause = () => {
        callbacks.onPause();
      };

      utterance.onresume = () => {
        callbacks.onResume();
      };

      utterance.onboundary = (event) => {
        if (event.name === 'word' || event.charLength > 0) {
          const len = event.charLength > 0 ? event.charLength : 6;
          const slice = cleanText.slice(event.charIndex, event.charIndex + len).trim();
          if (slice) {
            callbacks.onWordBoundary?.(slice, event.charIndex);
          }
        }
      };

      utterance.onend = () => {
        if (this.activeUtterance === utterance) {
          this.activeUtterance = null;
        }
        callbacks.onEnd();
        resolve();
      };

      utterance.onerror = (event) => {
        if (this.activeUtterance === utterance) {
          this.activeUtterance = null;
        }
        if (
          this.intentionalCancel ||
          event.error === 'interrupted' ||
          event.error === 'canceled'
        ) {
          callbacks.onEnd();
          resolve();
          return;
        }
        const message = `Text-to-speech playback failed (${event.error}).`;
        callbacks.onError(message);
        reject(new Error(message));
      };

      window.speechSynthesis.speak(utterance);
    });
  }

  pause(): void {
    if (!this.isSupported() || !this.activeUtterance) return;
    window.speechSynthesis.pause();
  }

  resume(): void {
    if (!this.isSupported() || !this.activeUtterance) return;
    window.speechSynthesis.resume();
  }

  stop(): void {
    if (!this.isSupported()) return;
    this.intentionalCancel = true;
    this.activeUtterance = null;
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
    }
  }
}

/**
 * Provider-independent TextToSpeechService wrapping TtsProviderAdapter.
 * Future Kokoro-ONNX or cloud TTS adapters swap cleanly via setAdapter().
 */
export class TextToSpeechService {
  private adapter: TtsProviderAdapter;
  private status: TtsPlaybackStatus = 'idle';

  constructor(adapter?: TtsProviderAdapter) {
    this.adapter = adapter ?? new BrowserSpeechSynthesisTtsAdapter();
  }

  get providerId(): string {
    return this.adapter.providerId;
  }

  get playbackStatus(): TtsPlaybackStatus {
    return this.status;
  }

  isSupported(): boolean {
    return this.adapter.isSupported();
  }

  setAdapter(adapter: TtsProviderAdapter): void {
    this.stop();
    this.adapter = adapter;
  }

  getVoices(): VoiceOption[] {
    return this.adapter.getVoices();
  }

  onVoicesChanged(cb: (voices: VoiceOption[]) => void): () => void {
    return this.adapter.onVoicesChanged(cb);
  }

  async speak(options: TtsSpeakOptions, callbacks: TtsProviderCallbacks): Promise<void> {
    await this.adapter.speak(options, {
      onStart: () => {
        this.status = 'speaking';
        callbacks.onStart();
      },
      onPause: () => {
        this.status = 'paused';
        callbacks.onPause();
      },
      onResume: () => {
        this.status = 'speaking';
        callbacks.onResume();
      },
      onWordBoundary: callbacks.onWordBoundary,
      onEnd: () => {
        this.status = 'idle';
        callbacks.onEnd();
      },
      onError: (msg) => {
        this.status = 'idle';
        callbacks.onError(msg);
      },
    });
  }

  pause(): void {
    this.adapter.pause();
    if (this.status === 'speaking') {
      this.status = 'paused';
    }
  }

  resume(): void {
    this.adapter.resume();
    if (this.status === 'paused') {
      this.status = 'speaking';
    }
  }

  stop(): void {
    this.adapter.stop();
    this.status = 'idle';
  }
}
