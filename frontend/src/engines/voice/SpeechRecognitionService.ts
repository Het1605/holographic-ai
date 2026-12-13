import type { SttProviderAdapter, SttProviderCallbacks } from './voiceTypes';

interface WebSpeechAlternative {
  transcript: string;
  confidence: number;
}

interface WebSpeechResultItem {
  isFinal: boolean;
  length: number;
  [index: number]: WebSpeechAlternative;
}

interface WebSpeechRecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: WebSpeechResultItem;
  };
}

interface WebSpeechRecognitionErrorEvent {
  error: string;
  message?: string;
}

interface WebSpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: WebSpeechRecognitionEvent) => void) | null;
  onerror: ((event: WebSpeechRecognitionErrorEvent) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type WebSpeechRecognitionCtor = new () => WebSpeechRecognitionInstance;

function getSpeechRecognitionCtor(): WebSpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: WebSpeechRecognitionCtor;
    webkitSpeechRecognition?: WebSpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

/**
 * Browser-native Web Speech API STT adapter (Chrome / Edge / Safari).
 */
export class BrowserWebSpeechSttAdapter implements SttProviderAdapter {
  readonly providerId = 'browser-web-speech';
  private recognition: WebSpeechRecognitionInstance | null = null;
  private shouldKeepListening = false;
  private callbacks: SttProviderCallbacks | null = null;

  isSupported(): boolean {
    return getSpeechRecognitionCtor() !== null;
  }

  async start(
    lang: string,
    continuous: boolean,
    callbacks: SttProviderCallbacks,
  ): Promise<void> {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      throw new Error(
        'SpeechRecognition API is not supported in this browser (mic waveform & VAD still work).',
      );
    }

    this.stop();
    this.callbacks = callbacks;
    this.shouldKeepListening = continuous;

    const instance = new Ctor();
    instance.lang = lang;
    instance.continuous = continuous;
    instance.interimResults = true;

    instance.onstart = () => {
      callbacks.onStateChange(true);
    };

    instance.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const alt = result[0];
        if (!alt) continue;
        if (result.isFinal) {
          callbacks.onTranscript({
            text: alt.transcript.trim(),
            isFinal: true,
            confidence: alt.confidence,
            providerId: this.providerId,
          });
        } else {
          interim += alt.transcript;
        }
      }
      if (interim.trim()) {
        callbacks.onTranscript({
          text: interim.trim(),
          isFinal: false,
          providerId: this.providerId,
        });
      }
    };

    instance.onerror = (event) => {
      if (event.error === 'aborted') return;
      if (event.error === 'no-speech') {
        // Silence timeout in Web Speech API is normal, not a fatal error
        return;
      }
      const messageMap: Record<string, string> = {
        'not-allowed': 'Speech recognition permission denied.',
        'audio-capture': 'No microphone available for speech recognition.',
        network: 'Browser speech recognition service is unreachable.',
        'service-not-allowed': 'Browser speech recognition service is blocked.',
      };
      callbacks.onError(
        messageMap[event.error] ?? `Speech recognition error: ${event.error}`,
        event.error,
      );
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        this.shouldKeepListening = false;
      }
    };

    instance.onend = () => {
      if (this.shouldKeepListening && this.recognition === instance) {
        try {
          instance.start();
          return;
        } catch {
          // Fall through if restart fails
        }
      }
      callbacks.onStateChange(false);
    };

    this.recognition = instance;
    instance.start();
  }

  stop(): void {
    this.shouldKeepListening = false;
    if (this.recognition) {
      const current = this.recognition;
      this.recognition = null;
      try {
        current.stop();
      } catch {
        // Ignore already-stopped recognition
      }
    }
    this.callbacks?.onStateChange(false);
    this.callbacks = null;
  }
}

/**
 * Provider-independent SpeechRecognitionService managing STT adapters.
 * Future faster-whisper / cloud STT adapters swap via setAdapter().
 */
export class SpeechRecognitionService {
  private adapter: SttProviderAdapter;
  private listening = false;

  constructor(adapter?: SttProviderAdapter) {
    this.adapter = adapter ?? new BrowserWebSpeechSttAdapter();
  }

  get providerId(): string {
    return this.adapter.providerId;
  }

  get isListening(): boolean {
    return this.listening;
  }

  isSupported(): boolean {
    return this.adapter.isSupported();
  }

  setAdapter(adapter: SttProviderAdapter): void {
    this.stop();
    this.adapter = adapter;
  }

  async start(
    lang: string,
    continuous: boolean,
    callbacks: SttProviderCallbacks,
  ): Promise<void> {
    await this.adapter.start(lang, continuous, {
      onTranscript: callbacks.onTranscript,
      onError: callbacks.onError,
      onStateChange: (active) => {
        this.listening = active;
        callbacks.onStateChange(active);
      },
    });
  }

  stop(): void {
    this.adapter.stop();
    this.listening = false;
  }
}
