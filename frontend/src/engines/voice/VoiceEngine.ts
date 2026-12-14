import { animationBridge } from '@/engines/animation/animationBridge';
import type { AvatarFsmState } from '@/types/events';
import { AudioInputService } from './AudioInputService';
import { AudioOutputService } from './AudioOutputService';
import { BackendKokoroTtsAdapter } from './BackendKokoroTtsAdapter';
import { SpeechRecognitionService } from './SpeechRecognitionService';
import { BrowserSpeechSynthesisTtsAdapter, TextToSpeechService } from './TextToSpeechService';
import { VoiceActivityDetector } from './VoiceActivityDetector';
import type {
  BrowserVoiceCapabilities,
  MicPermissionState,
  TtsPlaybackStatus,
  TtsProviderMode,
  VadStatus,
  VoiceOption,
  VoiceSettings,
} from './voiceTypes';

export interface VoiceTelemetryFrame {
  micRms: number;
  bins: Float32Array;
  vadStatus: VadStatus;
}

interface SpeechQueueItem {
  text: string;
  generation: number;
  controller: AbortController;
  preparedAudio?: Promise<AudioBuffer | null>;
}

export interface VoiceEngineCallbacks {
  onMicActiveChange?: (active: boolean) => void;
  onPermissionChange?: (perm: MicPermissionState) => void;
  onVadChange?: (status: VadStatus) => void;
  onTranscript?: (interim: string, finalText?: string) => void;
  onTtsStatusChange?: (status: TtsPlaybackStatus) => void;
  onVoicesChange?: (voices: VoiceOption[]) => void;
  onKokoroStatusChange?: (ready: boolean, activeProviderId: string) => void;
  onAvatarStateRequest?: (state: AvatarFsmState) => void;
  onSpeechQueueDrained?: () => void;
  onError?: (message: string) => void;
  onInterrupted?: () => void;
}

/**
 * Central M4 VoiceEngine facade coordinating:
 * - AudioInputService (mic capture + waveform)
 * - VoiceActivityDetector (speech onset/end/silence + barge-in interrupt)
 * - SpeechRecognitionService (pluggable STT)
 * - TextToSpeechService & AudioOutputService (pluggable TTS + Web Audio playback)
 * - LipSyncVisemeDriver via animationBridge (mouth sync + neutral reset)
 */
export class VoiceEngine {
  readonly audioInput: AudioInputService;
  readonly audioOutput: AudioOutputService;
  readonly vad: VoiceActivityDetector;
  readonly stt: SpeechRecognitionService;
  readonly tts: TextToSpeechService;
  readonly kokoroAdapter: BackendKokoroTtsAdapter;
  readonly browserTtsAdapter: BrowserSpeechSynthesisTtsAdapter;

  private callbacks: VoiceEngineCallbacks = {};
  private settings: VoiceSettings;
  private rafId: number | null = null;
  private lastRafTime = 0;
  private micActive = false;
  private currentTtsStatus: TtsPlaybackStatus = 'idle';
  private unsubscribeVoices: (() => void) | null = null;
  private readonly emptyBins = new Float32Array(24);
  private onTelemetryFrame?: (frame: VoiceTelemetryFrame) => void;

  private speechQueue: SpeechQueueItem[] = [];
  private activeQueueItem: SpeechQueueItem | null = null;
  private drainingQueue = false;
  private queueGeneration = 0;
  private ttsEchoCooldownUntil = 0;

  constructor(initialSettings: VoiceSettings) {
    this.settings = initialSettings;
    this.audioInput = new AudioInputService(24);
    this.audioOutput = new AudioOutputService();
    this.vad = new VoiceActivityDetector({ speechThreshold: initialSettings.vadThreshold });
    this.stt = new SpeechRecognitionService();
    this.kokoroAdapter = new BackendKokoroTtsAdapter(this.audioOutput);
    this.browserTtsAdapter = new BrowserSpeechSynthesisTtsAdapter();
    this.tts = new TextToSpeechService(this.browserTtsAdapter);

    this.audioOutput.setVolume(initialSettings.volume);
    this.audioOutput.setOnStateChange((playing, paused) => {
      if (playing && !paused) {
        this.currentTtsStatus = 'speaking';
        this.callbacks.onTtsStatusChange?.('speaking');
        this.callbacks.onAvatarStateRequest?.('SPEAKING');
        animationBridge.setExternalAnalyser(
          this.audioOutput.analyserNode,
          this.audioOutput.sampleRate,
        );
      } else if (playing && paused) {
        this.currentTtsStatus = 'paused';
        this.callbacks.onTtsStatusChange?.('paused');
        animationBridge.setExternalAnalyser(null);
      } else {
        animationBridge.setExternalAnalyser(null);
        if (!this.drainingQueue) {
          this.ttsEchoCooldownUntil = performance.now() + 450;
          this.currentTtsStatus = 'idle';
          this.callbacks.onTtsStatusChange?.('idle');
          this.callbacks.onAvatarStateRequest?.(this.micActive ? 'LISTENING' : 'IDLE');
        }
      }
    });

    this.vad.setCallbacks({
      onStatusChange: (status) => {
        this.callbacks.onVadChange?.(status);
      },
      onSpeechStart: () => {
        // Barge-in interruption: halt active TTS/audio playback when user starts speaking
        if (this.settings.bargeInEnabled && this.currentTtsStatus !== 'idle') {
          this.interruptSpeaking();
        }
        this.callbacks.onAvatarStateRequest?.('LISTENING');
      },
      onSpeechEnd: () => {
        if (this.currentTtsStatus === 'idle') {
          this.callbacks.onAvatarStateRequest?.(this.micActive ? 'LISTENING' : 'IDLE');
        }
      },
      onSilence: () => {
        if (this.currentTtsStatus === 'idle' && this.micActive) {
          this.callbacks.onAvatarStateRequest?.('IDLE');
        }
      },
    });
  }

  static getCapabilities(): BrowserVoiceCapabilities {
    const tmpStt = new SpeechRecognitionService();
    const tmpTts = new TextToSpeechService();
    return {
      microphone: typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia),
      webAudio: typeof AudioContext !== 'undefined',
      speechRecognition: tmpStt.isSupported(),
      speechSynthesis: tmpTts.isSupported(),
    };
  }

  init(callbacks: VoiceEngineCallbacks, onTelemetryFrame?: (frame: VoiceTelemetryFrame) => void): void {
    this.callbacks = callbacks;
    this.onTelemetryFrame = onTelemetryFrame;

    this.applyTtsProvider(this.settings.ttsProvider);
    void this.refreshKokoroVoices();

    void AudioInputService.queryPermission().then((perm) => {
      this.callbacks.onPermissionChange?.(perm);
    });
  }

  private applyTtsProvider(mode: TtsProviderMode): void {
    this.unsubscribeVoices?.();

    const useKokoro = mode === 'kokoro' && this.kokoroAdapter.isBackendReady;
    const adapter = useKokoro ? this.kokoroAdapter : this.browserTtsAdapter;
    if (this.tts.providerId !== adapter.providerId) {
      this.tts.setAdapter(adapter);
    }

    this.unsubscribeVoices = this.tts.onVoicesChanged((voices) => {
      this.callbacks.onVoicesChange?.(voices);
    });
    this.callbacks.onKokoroStatusChange?.(this.kokoroAdapter.isBackendReady, this.tts.providerId);
  }

  async refreshKokoroVoices(): Promise<boolean> {
    const ready = await this.kokoroAdapter.refreshVoices();
    this.applyTtsProvider(this.settings.ttsProvider);
    return ready;
  }

  updateSettings(next: VoiceSettings): void {
    const providerChanged = next.ttsProvider !== this.settings.ttsProvider;
    this.settings = next;
    this.vad.setThreshold(next.vadThreshold);
    this.audioOutput.setVolume(next.volume);
    if (providerChanged) {
      this.applyTtsProvider(next.ttsProvider);
      if (next.ttsProvider === 'kokoro' && !this.kokoroAdapter.isBackendReady) {
        void this.refreshKokoroVoices();
      }
    }
  }

  private startMonitorLoop(): void {
    if (this.rafId !== null) return;
    this.lastRafTime = performance.now();

    const tick = (now: number) => {
      const deltaMs = Math.min(100, Math.max(1, now - this.lastRafTime));
      this.lastRafTime = now;

      if (this.micActive) {
        const micFrame = this.audioInput.sampleFrame();
        // Suppress speaker acoustic echo from triggering false self-barge-in on laptop mics
        const speakingNow = this.isSpeakingOrQueued;
        if (speakingNow) {
          this.vad.setThreshold(Math.max(0.16, this.settings.vadThreshold * 3.0));
          this.vad.setMinSpeechMs(220);
        } else {
          this.vad.setThreshold(this.settings.vadThreshold);
          this.vad.setMinSpeechMs(90);
        }
        const vadStatus =
          speakingNow && !this.settings.bargeInEnabled
            ? 'silence'
            : this.vad.processRms(micFrame.rms, deltaMs);
        this.onTelemetryFrame?.({
          micRms: micFrame.rms,
          bins: this.currentTtsStatus === 'speaking' && this.audioOutput.isPlaying
            ? this.audioOutput.sampleVisualizerBins()
            : micFrame.bins,
          vadStatus,
        });
      } else if (this.currentTtsStatus === 'speaking') {
        const bins = this.audioOutput.isPlaying
          ? this.audioOutput.sampleVisualizerBins()
          : this.emptyBins;
        this.onTelemetryFrame?.({
          micRms: 0,
          bins,
          vadStatus: 'inactive',
        });
      } else {
        this.onTelemetryFrame?.({
          micRms: 0,
          bins: this.emptyBins,
          vadStatus: 'inactive',
        });
        this.rafId = null;
        return;
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private stopMonitorLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.onTelemetryFrame?.({
      micRms: 0,
      bins: this.emptyBins,
      vadStatus: 'inactive',
    });
  }

  async startMicrophone(): Promise<void> {
    if (this.micActive) return;

    await this.audioInput.start();
    this.micActive = true;
    this.callbacks.onPermissionChange?.('granted');
    this.callbacks.onMicActiveChange?.(true);
    this.vad.activate();
    this.callbacks.onAvatarStateRequest?.('LISTENING');
    this.startMonitorLoop();

    if (this.stt.isSupported()) {
      try {
        await this.stt.start(this.settings.lang, this.settings.continuousListening, {
          onTranscript: (res) => {
            // Ignore speaker-leak transcripts while HOLO is speaking (or during brief post-speech echo decay)
            if (this.isSpeakingOrQueued || performance.now() < this.ttsEchoCooldownUntil) {
              return;
            }
            if (res.isFinal) {
              this.callbacks.onTranscript?.('', res.text);
            } else {
              this.callbacks.onTranscript?.(res.text);
            }
          },
          onError: (msg, code) => {
            if (code === 'not-allowed') {
              this.callbacks.onPermissionChange?.('denied');
            }
            this.callbacks.onError?.(msg);
          },
          onStateChange: () => {},
        });
      } catch (err) {
        this.callbacks.onError?.(
          err instanceof Error ? err.message : 'Speech recognition could not start.',
        );
      }
    }
  }

  stopMicrophone(): void {
    this.stt.stop();
    this.vad.deactivate();
    this.audioInput.stop();
    this.micActive = false;
    this.callbacks.onMicActiveChange?.(false);
    if (this.currentTtsStatus === 'idle') {
      this.callbacks.onAvatarStateRequest?.('IDLE');
      this.stopMonitorLoop();
    }
  }

  get isSpeakingOrQueued(): boolean {
    return this.currentTtsStatus !== 'idle' || this.drainingQueue || this.speechQueue.length > 0;
  }

  enqueueSpeechChunk(text: string): void {
    const clean = text.trim();
    if (!clean) return;

    const generation = this.queueGeneration;
    const controller = new AbortController();
    const useKokoro =
      this.settings.ttsProvider === 'kokoro' && this.kokoroAdapter.isBackendReady;

    const item: SpeechQueueItem = {
      text: clean,
      generation,
      controller,
    };

    if (useKokoro) {
      item.preparedAudio = this.kokoroAdapter
        .synthesizeBlob(
          {
            text: clean,
            voiceId: this.settings.selectedVoiceId || undefined,
            rate: this.settings.rate,
            pitch: this.settings.pitch,
            volume: this.settings.volume,
            lang: this.settings.lang,
          },
          controller.signal,
        )
        .then((blob) => {
          if (generation !== this.queueGeneration || controller.signal.aborted) {
            return null;
          }
          return this.audioOutput.decodeBlob(blob);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || generation !== this.queueGeneration) {
            return null;
          }
          this.callbacks.onError?.(
            err instanceof Error ? err.message : 'Kokoro synthesis chunk failed.',
          );
          return null;
        });
    }

    this.speechQueue.push(item);
    void this.drainSpeechQueue();
  }

  private async drainSpeechQueue(): Promise<void> {
    if (this.drainingQueue) return;
    this.drainingQueue = true;
    const activeGen = this.queueGeneration;

    this.currentTtsStatus = 'speaking';
    this.callbacks.onTtsStatusChange?.('speaking');
    this.callbacks.onAvatarStateRequest?.('SPEAKING');
    this.startMonitorLoop();

    try {
      while (this.speechQueue.length > 0 && activeGen === this.queueGeneration) {
        const item = this.speechQueue.shift()!;
        this.activeQueueItem = item;
        if (item.generation !== this.queueGeneration || item.controller.signal.aborted) {
          continue;
        }

        if (item.preparedAudio) {
          const decoded = await item.preparedAudio;
          if (!decoded || item.generation !== this.queueGeneration || item.controller.signal.aborted) {
            continue;
          }
          await this.audioOutput.playBuffer(decoded);
        } else {
          await new Promise<void>((resolve) => {
            void this.browserTtsAdapter
              .speak(
                {
                  text: item.text,
                  voiceId: this.settings.selectedVoiceId || undefined,
                  rate: this.settings.rate,
                  pitch: this.settings.pitch,
                  volume: this.settings.volume,
                  lang: this.settings.lang,
                },
                {
                  onStart: () => {
                    animationBridge.setSpeechSynthesisState(true, false, this.settings.rate);
                  },
                  onPause: () => {
                    this.currentTtsStatus = 'paused';
                    this.callbacks.onTtsStatusChange?.('paused');
                    animationBridge.setSpeechSynthesisState(true, true, this.settings.rate);
                  },
                  onResume: () => {
                    this.currentTtsStatus = 'speaking';
                    this.callbacks.onTtsStatusChange?.('speaking');
                    animationBridge.setSpeechSynthesisState(true, false, this.settings.rate);
                  },
                  onWordBoundary: (word) => {
                    animationBridge.triggerWordBoundaryViseme(word, this.settings.rate);
                  },
                  onEnd: () => {
                    animationBridge.setSpeechSynthesisState(false);
                    resolve();
                  },
                  onError: (msg) => {
                    animationBridge.setSpeechSynthesisState(false);
                    this.callbacks.onError?.(msg);
                    resolve();
                  },
                },
              )
              .catch(() => resolve());
          });
        }
      }
    } finally {
      this.activeQueueItem = null;
      this.drainingQueue = false;
      if (activeGen === this.queueGeneration) {
        this.ttsEchoCooldownUntil = performance.now() + 450;
        this.currentTtsStatus = 'idle';
        animationBridge.setExternalAnalyser(null);
        animationBridge.setSpeechSynthesisState(false);
        this.callbacks.onTtsStatusChange?.('idle');
        this.callbacks.onAvatarStateRequest?.(this.micActive ? 'LISTENING' : 'IDLE');
        this.callbacks.onSpeechQueueDrained?.();
        if (!this.micActive) {
          this.stopMonitorLoop();
        }
      }
    }
  }

  clearSpeechQueue(): void {
    this.queueGeneration += 1;
    if (this.activeQueueItem) {
      this.activeQueueItem.controller.abort();
      this.activeQueueItem = null;
    }
    for (const item of this.speechQueue) {
      item.controller.abort();
    }
    this.speechQueue = [];
    this.drainingQueue = false;
    this.stopSpeaking();
  }

  async speakText(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;

    this.clearSpeechQueue();

    if (this.settings.ttsProvider === 'kokoro' && !this.kokoroAdapter.isBackendReady) {
      await this.refreshKokoroVoices();
    }

    const usesBrowserSynth = this.tts.providerId === 'browser-speech-synthesis';

    await this.tts.speak(
      {
        text: clean,
        voiceId: this.settings.selectedVoiceId || undefined,
        rate: this.settings.rate,
        pitch: this.settings.pitch,
        volume: this.settings.volume,
        lang: this.settings.lang,
      },
      {
        onStart: () => {
          this.currentTtsStatus = 'speaking';
          this.callbacks.onTtsStatusChange?.('speaking');
          this.callbacks.onAvatarStateRequest?.('SPEAKING');
          if (usesBrowserSynth) {
            animationBridge.setSpeechSynthesisState(true, false, this.settings.rate);
          }
          this.startMonitorLoop();
        },
        onPause: () => {
          this.currentTtsStatus = 'paused';
          this.callbacks.onTtsStatusChange?.('paused');
          if (usesBrowserSynth) {
            animationBridge.setSpeechSynthesisState(true, true, this.settings.rate);
          }
        },
        onResume: () => {
          this.currentTtsStatus = 'speaking';
          this.callbacks.onTtsStatusChange?.('speaking');
          if (usesBrowserSynth) {
            animationBridge.setSpeechSynthesisState(true, false, this.settings.rate);
          }
        },
        onWordBoundary: (word) => {
          if (usesBrowserSynth) {
            animationBridge.triggerWordBoundaryViseme(word, this.settings.rate);
          }
        },
        onEnd: () => {
          this.currentTtsStatus = 'idle';
          this.callbacks.onTtsStatusChange?.('idle');
          if (usesBrowserSynth) {
            animationBridge.setSpeechSynthesisState(false);
          }
          this.callbacks.onAvatarStateRequest?.(this.micActive ? 'LISTENING' : 'IDLE');
          if (!this.micActive) {
            this.stopMonitorLoop();
          }
        },
        onError: (msg) => {
          this.currentTtsStatus = 'idle';
          this.callbacks.onTtsStatusChange?.('idle');
          if (usesBrowserSynth) {
            animationBridge.setSpeechSynthesisState(false);
          }
          this.callbacks.onError?.(msg);
          if (!this.micActive) {
            this.stopMonitorLoop();
          }
        },
      },
    );
  }

  async playSampleAudioLipSync(): Promise<void> {
    this.stopSpeaking();
    this.startMonitorLoop();
    await this.audioOutput.playSampleAudio();
  }

  pauseSpeaking(): void {
    if (this.audioOutput.isPlaying) {
      this.audioOutput.pause();
    } else {
      this.tts.pause();
    }
  }

  resumeSpeaking(): void {
    if (this.audioOutput.isPaused) {
      this.audioOutput.resume();
    } else {
      this.tts.resume();
    }
  }

  stopSpeaking(): void {
    this.tts.stop();
    this.audioOutput.stop();
    animationBridge.setSpeechSynthesisState(false);
    animationBridge.setExternalAnalyser(null);
    this.currentTtsStatus = 'idle';
    this.callbacks.onTtsStatusChange?.('idle');
    this.callbacks.onAvatarStateRequest?.(this.micActive ? 'LISTENING' : 'IDLE');
    if (!this.micActive) {
      this.stopMonitorLoop();
    }
  }

  interruptSpeaking(): void {
    if (!this.isSpeakingOrQueued) return;
    this.clearSpeechQueue();
    this.callbacks.onInterrupted?.();
  }

  dispose(): void {
    this.stopMicrophone();
    this.clearSpeechQueue();
    this.stopMonitorLoop();
    this.unsubscribeVoices?.();
    this.unsubscribeVoices = null;
    this.audioOutput.dispose();
  }
}
