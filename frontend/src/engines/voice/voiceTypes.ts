export type MicPermissionState = 'unknown' | 'granted' | 'denied' | 'unsupported';

export type VadStatus = 'inactive' | 'silence' | 'speaking';

export type TtsPlaybackStatus = 'idle' | 'speaking' | 'paused';

export type TtsProviderMode = 'kokoro' | 'browser';

export interface VoiceOption {
  id: string;
  name: string;
  lang: string;
  localService: boolean;
  providerId: string;
}

export interface VoiceSettings {
  ttsProvider: TtsProviderMode;
  selectedVoiceId: string;
  rate: number;
  pitch: number;
  volume: number;
  lang: string;
  vadThreshold: number;
  bargeInEnabled: boolean;
  continuousListening: boolean;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  ttsProvider: 'kokoro',
  selectedVoiceId: 'af_heart',
  rate: 1.0,
  pitch: 1.0,
  volume: 0.9,
  lang: 'en-US',
  vadThreshold: 0.045,
  bargeInEnabled: true,
  continuousListening: true,
};

export interface BrowserVoiceCapabilities {
  microphone: boolean;
  webAudio: boolean;
  speechRecognition: boolean;
  speechSynthesis: boolean;
}

export interface TranscriptResult {
  text: string;
  isFinal: boolean;
  confidence?: number;
  providerId: string;
}

export interface SttProviderCallbacks {
  onTranscript: (result: TranscriptResult) => void;
  onError: (message: string, code?: string) => void;
  onStateChange: (listening: boolean) => void;
}

/**
 * Provider-independent Speech-to-Text adapter contract.
 * Browser Web Speech API implements this in M4; backend faster-whisper plugs in later.
 */
export interface SttProviderAdapter {
  readonly providerId: string;
  isSupported(): boolean;
  start(lang: string, continuous: boolean, callbacks: SttProviderCallbacks): Promise<void>;
  stop(): void;
}

export interface TtsSpeakOptions {
  text: string;
  voiceId?: string;
  rate: number;
  pitch: number;
  volume: number;
  lang?: string;
}

export interface TtsProviderCallbacks {
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onEnd: () => void;
  onWordBoundary?: (word: string, charIndex: number) => void;
  onError: (message: string) => void;
}

/**
 * Provider-independent Text-to-Speech adapter contract.
 * Browser SpeechSynthesis implements this in M4; Kokoro/cloud TTS plugs in later.
 */
export interface TtsProviderAdapter {
  readonly providerId: string;
  isSupported(): boolean;
  getVoices(): VoiceOption[];
  onVoicesChanged(cb: (voices: VoiceOption[]) => void): () => void;
  speak(options: TtsSpeakOptions, callbacks: TtsProviderCallbacks): Promise<void>;
  pause(): void;
  resume(): void;
  stop(): void;
}
