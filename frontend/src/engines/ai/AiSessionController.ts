import type { AvatarExpressionName } from '@/engines/animation/ExpressionController';
import type { VoiceEngine } from '@/engines/voice/VoiceEngine';
import type { HoloWsClient } from '@/services/wsClient';
import { useHoloStore } from '@/store/holoStore';
import type { AssistantTokenPayload, AvatarDirectivePayload, WsEnvelope } from '@/types/events';
import { SentenceBuffer } from './SentenceBuffer';

const VALID_EXPRESSIONS = new Set<AvatarExpressionName>([
  'neutral',
  'happy',
  'sad',
  'angry',
  'relaxed',
  'surprised',
]);

function normalizeExpression(raw?: string): AvatarExpressionName {
  if (raw && VALID_EXPRESSIONS.has(raw as AvatarExpressionName)) {
    return raw as AvatarExpressionName;
  }
  return 'neutral';
}

/**
 * Coordinates WebSocket AI streaming turns with SentenceBuffer, VoiceEngine TTS queue,
 * live ExpressionController directives, and barge-in interruption cleanup.
 */
export class AiSessionController {
  private readonly wsClient: HoloWsClient;
  private readonly getVoiceEngine: () => VoiceEngine | null;
  private readonly sentenceBuffer = new SentenceBuffer(18);
  private activeTurnId: string | null = null;
  private activeReplyBuffer = '';
  private activeEmotion: AvatarExpressionName = 'neutral';
  private activeProvider = 'ollama';

  constructor(wsClient: HoloWsClient, getVoiceEngine: () => VoiceEngine | null) {
    this.wsClient = wsClient;
    this.getVoiceEngine = getVoiceEngine;
  }

  sendPrompt(rawText: string, modality: 'text' | 'voice'): boolean {
    const clean = rawText.trim();
    if (!clean) return false;

    const voice = this.getVoiceEngine();
    voice?.clearSpeechQueue();
    this.sentenceBuffer.reset();

    const turnId = `turn_${Date.now()}`;
    this.activeTurnId = turnId;
    this.activeReplyBuffer = '';
    this.activeEmotion = 'neutral';

    const store = useHoloStore.getState();
    store.appendChatMessage({
      id: `${turnId}-user`,
      role: 'user',
      text: clean,
    });
    store.setAiTurnState({
      streamingReply: '',
      aiThinking: true,
      activeTurnEmotion: 'neutral',
    });
    store.setAvatarState('THINKING');

    const sent = this.wsClient.sendUserMessage({
      text: clean,
      modality,
      turnId,
      personaId: store.selectedPersonaId,
    });

    if (!sent) {
      store.setAiTurnState({
        aiThinking: false,
        streamingReply: '',
      });
      store.setAvatarState(store.micActive ? 'LISTENING' : 'IDLE');
      store.setVoiceRuntimeState({
        voiceError: 'Backend WebSocket is offline. Start uvicorn to chat with HOLO AI.',
      });
      this.activeTurnId = null;
      return false;
    }

    return true;
  }

  interruptTurn(reason: 'vad_barge_in' | 'ui_cancel' = 'ui_cancel'): void {
    const turnId = this.activeTurnId;
    this.sentenceBuffer.reset();
    this.getVoiceEngine()?.clearSpeechQueue();

    const store = useHoloStore.getState();
    const partial = this.activeReplyBuffer.trim();
    if (turnId && partial) {
      store.appendChatMessage({
        id: `${turnId}-assistant`,
        role: 'assistant',
        text: `${partial} ...`,
        emotion: this.activeEmotion,
        provider: this.activeProvider,
      });
      store.setLastResponseText(partial);
    }

    this.activeTurnId = null;
    this.activeReplyBuffer = '';
    store.setAiTurnState({
      aiThinking: false,
      streamingReply: '',
    });
    store.setAvatarState(store.micActive ? 'LISTENING' : 'IDLE');

    if (turnId) {
      this.wsClient.sendInterrupt(reason, turnId);
    }
  }

  handleWsEnvelope(envelope: WsEnvelope<Record<string, unknown>>): void {
    const store = useHoloStore.getState();

    if (envelope.type === 'avatar.directive') {
      const payload = envelope.payload as unknown as AvatarDirectivePayload;
      const emotion = normalizeExpression(payload.emotion);
      const intensity =
        typeof payload.intensity === 'number' ? Math.min(1, Math.max(0.1, payload.intensity)) : 0.78;
      this.activeEmotion = emotion;
      if (payload.provider) {
        this.activeProvider = payload.provider;
      }

      store.setAvatarExpression(emotion, intensity);
      store.setAiTurnState({
        activeTurnEmotion: emotion,
        activeModelName:
          payload.provider === 'mock' ? 'mock-holo-v1' : store.activeModelName,
        aiUsedFallback: Boolean(payload.used_fallback),
      });

      if (payload.state === 'THINKING') {
        store.setAvatarState('THINKING');
      } else if (payload.state === 'SPEAKING') {
        store.setAvatarState('SPEAKING');
      } else if (payload.state === 'IDLE' && !this.getVoiceEngine()?.isSpeakingOrQueued) {
        store.setAvatarState(store.micActive ? 'LISTENING' : 'IDLE');
      }
      return;
    }

    if (envelope.type === 'assistant.token') {
      if (envelope.turn_id && this.activeTurnId && envelope.turn_id !== this.activeTurnId) {
        return;
      }
      const payload = envelope.payload as unknown as AssistantTokenPayload;
      if (payload.provider) {
        this.activeProvider = payload.provider;
      }
      if (payload.emotion) {
        this.activeEmotion = normalizeExpression(payload.emotion);
      }

      if (payload.delta) {
        this.activeReplyBuffer += payload.delta;
        store.setAiTurnState({
          aiThinking: false,
          streamingReply: this.activeReplyBuffer,
          aiUsedFallback: Boolean(payload.used_fallback),
        });
        store.setLastResponseText(this.activeReplyBuffer);

        if (store.autoSpeakReplies) {
          const sentences = this.sentenceBuffer.push(payload.delta);
          const voice = this.getVoiceEngine();
          for (const sentence of sentences) {
            voice?.enqueueSpeechChunk(sentence);
          }
        }
      }

      if (payload.is_final) {
        if (store.autoSpeakReplies) {
          const remainder = this.sentenceBuffer.flush();
          if (remainder) {
            this.getVoiceEngine()?.enqueueSpeechChunk(remainder);
          }
        }

        const full = this.activeReplyBuffer.trim();
        if (full) {
          store.appendChatMessage({
            id: `${envelope.turn_id ?? Date.now()}-assistant`,
            role: 'assistant',
            text: full,
            emotion: this.activeEmotion,
            provider: this.activeProvider,
          });
          store.setLastResponseText(full);
        }

        this.activeTurnId = null;
        this.activeReplyBuffer = '';
        store.setAiTurnState({
          aiThinking: false,
          streamingReply: '',
          aiUsedFallback: Boolean(payload.used_fallback),
        });

        const voice = this.getVoiceEngine();
        if (!store.autoSpeakReplies || !voice?.isSpeakingOrQueued) {
          store.setAvatarState(store.micActive ? 'LISTENING' : 'IDLE');
        }
      }
      return;
    }

    if (envelope.type === 'session.interrupted') {
      this.sentenceBuffer.reset();
      if (envelope.turn_id === this.activeTurnId) {
        this.activeTurnId = null;
        this.activeReplyBuffer = '';
        store.setAiTurnState({
          aiThinking: false,
          streamingReply: '',
        });
      }
      return;
    }

    if (envelope.type === 'error') {
      const msg = typeof envelope.payload.message === 'string'
        ? envelope.payload.message
        : 'AI model error.';
      const code = typeof envelope.payload.code === 'string' ? envelope.payload.code : '';
      this.sentenceBuffer.reset();
      this.getVoiceEngine()?.clearSpeechQueue();
      this.activeTurnId = null;
      this.activeReplyBuffer = '';
      store.setAiTurnState({
        aiThinking: false,
        streamingReply: '',
        ...(code === 'MODEL_UNAVAILABLE' ? { ollamaOnline: false } : {}),
      });
      store.setAvatarState(store.micActive ? 'LISTENING' : 'IDLE');
      store.setVoiceRuntimeState({ voiceError: msg });
    }
  }
}
