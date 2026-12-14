import { create } from 'zustand';
import type { AvatarAnimationCapabilities } from '@/engines/animation/AnimationEngine';
import type { AvatarExpressionName } from '@/engines/animation/ExpressionController';
import {
  AVATAR_CATALOG,
  DEFAULT_AVATAR_APPEARANCE,
  type AvatarAppearanceSettings,
  type AvatarModelEntry,
} from '@/engines/avatar/avatarCatalog';
import {
  DEFAULT_VOICE_SETTINGS,
  type MicPermissionState,
  type TtsPlaybackStatus,
  type VadStatus,
  type VoiceOption,
  type VoiceSettings,
} from '@/engines/voice/voiceTypes';
import type { WsConnectionStatus } from '@/services/wsClient';
import type {
  AvatarFsmState,
  ChatHistoryEntry,
  DisplayProfile,
  PersonaProfile,
} from '@/types/events';

const APPEARANCE_STORAGE_KEY = 'holo_ai_avatar_appearance_v1';
const VOICE_STORAGE_KEY = 'holo_ai_voice_settings_v1';

function loadPersistedAppearance(): AvatarAppearanceSettings {
  if (typeof window === 'undefined') {
    return DEFAULT_AVATAR_APPEARANCE;
  }

  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return DEFAULT_AVATAR_APPEARANCE;

    const parsed = JSON.parse(raw) as Partial<AvatarAppearanceSettings>;
    const validAvatar = AVATAR_CATALOG.some((a) => a.id === parsed.selectedAvatarId)
      ? (parsed.selectedAvatarId as string)
      : DEFAULT_AVATAR_APPEARANCE.selectedAvatarId;

    return {
      selectedAvatarId: validAvatar,
      holoOpacity:
        typeof parsed.holoOpacity === 'number'
          ? Math.min(1, Math.max(0.35, parsed.holoOpacity))
          : DEFAULT_AVATAR_APPEARANCE.holoOpacity,
      holoTintHex:
        typeof parsed.holoTintHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.holoTintHex)
          ? parsed.holoTintHex
          : DEFAULT_AVATAR_APPEARANCE.holoTintHex,
      rimIntensity:
        typeof parsed.rimIntensity === 'number'
          ? Math.min(2, Math.max(0, parsed.rimIntensity))
          : DEFAULT_AVATAR_APPEARANCE.rimIntensity,
      scanlineIntensity:
        typeof parsed.scanlineIntensity === 'number'
          ? Math.min(1, Math.max(0, parsed.scanlineIntensity))
          : DEFAULT_AVATAR_APPEARANCE.scanlineIntensity,
      accessories: {
        hairVisible:
          typeof parsed.accessories?.hairVisible === 'boolean'
            ? parsed.accessories.hairVisible
            : DEFAULT_AVATAR_APPEARANCE.accessories.hairVisible,
        outfitAccent:
          typeof parsed.accessories?.outfitAccent === 'boolean'
            ? parsed.accessories.outfitAccent
            : DEFAULT_AVATAR_APPEARANCE.accessories.outfitAccent,
      },
    };
  } catch {
    return DEFAULT_AVATAR_APPEARANCE;
  }
}

function saveAppearance(settings: AvatarAppearanceSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota/private mode errors gracefully
  }
}

function loadPersistedVoiceSettings(): VoiceSettings {
  if (typeof window === 'undefined') {
    return DEFAULT_VOICE_SETTINGS;
  }

  try {
    const raw = window.localStorage.getItem(VOICE_STORAGE_KEY);
    if (!raw) return DEFAULT_VOICE_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<VoiceSettings>;
    return {
      ttsProvider:
        parsed.ttsProvider === 'browser' || parsed.ttsProvider === 'kokoro'
          ? parsed.ttsProvider
          : DEFAULT_VOICE_SETTINGS.ttsProvider,
      selectedVoiceId:
        typeof parsed.selectedVoiceId === 'string'
          ? parsed.selectedVoiceId
          : DEFAULT_VOICE_SETTINGS.selectedVoiceId,
      rate:
        typeof parsed.rate === 'number'
          ? Math.min(2, Math.max(0.5, parsed.rate))
          : DEFAULT_VOICE_SETTINGS.rate,
      pitch:
        typeof parsed.pitch === 'number'
          ? Math.min(2, Math.max(0.5, parsed.pitch))
          : DEFAULT_VOICE_SETTINGS.pitch,
      volume:
        typeof parsed.volume === 'number'
          ? Math.min(1, Math.max(0, parsed.volume))
          : DEFAULT_VOICE_SETTINGS.volume,
      lang: typeof parsed.lang === 'string' && parsed.lang ? parsed.lang : DEFAULT_VOICE_SETTINGS.lang,
      vadThreshold:
        typeof parsed.vadThreshold === 'number'
          ? Math.min(0.25, Math.max(0.01, parsed.vadThreshold))
          : DEFAULT_VOICE_SETTINGS.vadThreshold,
      bargeInEnabled:
        typeof parsed.bargeInEnabled === 'boolean'
          ? parsed.bargeInEnabled
          : DEFAULT_VOICE_SETTINGS.bargeInEnabled,
      continuousListening:
        typeof parsed.continuousListening === 'boolean'
          ? parsed.continuousListening
          : DEFAULT_VOICE_SETTINGS.continuousListening,
    };
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}

function saveVoiceSettings(settings: VoiceSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors gracefully
  }
}

export interface LoadedAvatarInfo {
  id: string;
  specVersion: '0' | '1';
  meshCount: number;
  hasHumanoid: boolean;
  expressionCount: number;
}

interface HoloState {
  backendConnected: boolean;
  aiProvider: string;
  displayProfile: DisplayProfile;
  avatarState: AvatarFsmState;
  avatarExpression: AvatarExpressionName;
  expressionIntensity: number;
  springBonesEnabled: boolean;
  sampleAudioPlaying: boolean;
  animationCapabilities: AvatarAnimationCapabilities | null;
  lastResponseText: string;

  customAvatars: AvatarModelEntry[];
  avatarAppearance: AvatarAppearanceSettings;
  avatarLoading: boolean;
  avatarLoadProgress: number;
  avatarError: string | null;
  loadedAvatarInfo: LoadedAvatarInfo | null;

  voiceSettings: VoiceSettings;
  micActive: boolean;
  micPermission: MicPermissionState;
  vadStatus: VadStatus;
  ttsStatus: TtsPlaybackStatus;
  kokoroReady: boolean;
  activeTtsProviderId: string;
  availableVoices: VoiceOption[];
  interimTranscript: string;
  finalTranscript: string;
  voiceError: string | null;
  voiceNotice: string | null;

  wsStatus: WsConnectionStatus;
  aiThinking: boolean;
  aiUsedFallback: boolean;
  activeModelName: string;
  ollamaOnline: boolean;
  ollamaModels: string[];
  personas: PersonaProfile[];
  selectedPersonaId: string;
  streamingReply: string;
  activeTurnEmotion: AvatarExpressionName;
  chatMessages: ChatHistoryEntry[];
  autoSpeakReplies: boolean;
  autoSendVoiceTranscripts: boolean;

  setBackendStatus: (connected: boolean, aiProvider: string) => void;
  setDisplayProfile: (profile: DisplayProfile) => void;
  setAvatarState: (state: AvatarFsmState) => void;
  setAvatarExpression: (expression: AvatarExpressionName, intensity?: number) => void;
  setSpringBonesEnabled: (enabled: boolean) => void;
  setSampleAudioPlaying: (playing: boolean) => void;
  setAnimationCapabilities: (caps: AvatarAnimationCapabilities | null) => void;
  setLastResponseText: (text: string) => void;

  updateAvatarAppearance: (patch: Partial<AvatarAppearanceSettings>) => void;
  resetAvatarAppearance: () => void;
  addCustomAvatar: (entry: AvatarModelEntry) => void;
  removeCustomAvatar: (id: string) => void;
  clearAvatarError: () => void;
  setAvatarLoadState: (state: {
    loading: boolean;
    progress?: number;
    error?: string | null;
    loadedInfo?: LoadedAvatarInfo | null;
  }) => void;

  updateVoiceSettings: (patch: Partial<VoiceSettings>) => void;
  resetVoiceSettings: () => void;
  setVoiceRuntimeState: (patch: {
    micActive?: boolean;
    micPermission?: MicPermissionState;
    vadStatus?: VadStatus;
    ttsStatus?: TtsPlaybackStatus;
    kokoroReady?: boolean;
    activeTtsProviderId?: string;
    availableVoices?: VoiceOption[];
    interimTranscript?: string;
    finalTranscript?: string;
    voiceError?: string | null;
    voiceNotice?: string | null;
  }) => void;

  setAiTurnState: (patch: {
    wsStatus?: WsConnectionStatus;
    aiThinking?: boolean;
    aiUsedFallback?: boolean;
    activeModelName?: string;
    ollamaOnline?: boolean;
    ollamaModels?: string[];
    personas?: PersonaProfile[];
    selectedPersonaId?: string;
    streamingReply?: string;
    activeTurnEmotion?: AvatarExpressionName;
    autoSpeakReplies?: boolean;
    autoSendVoiceTranscripts?: boolean;
  }) => void;
  appendChatMessage: (entry: ChatHistoryEntry) => void;
  clearChatMessages: () => void;
}

export const useHoloStore = create<HoloState>((set) => ({
  backendConnected: false,
  aiProvider: 'mock',
  displayProfile: 'STANDARD_2D',
  avatarState: 'BOOTING',
  avatarExpression: 'neutral',
  expressionIntensity: 0.85,
  springBonesEnabled: true,
  sampleAudioPlaying: false,
  animationCapabilities: null,
  lastResponseText: 'HOLO AI Stage Initialized — Milestone 5 AI Brain Ready.',

  customAvatars: [],
  avatarAppearance: loadPersistedAppearance(),
  avatarLoading: false,
  avatarLoadProgress: 0,
  avatarError: null,
  loadedAvatarInfo: null,

  voiceSettings: loadPersistedVoiceSettings(),
  micActive: false,
  micPermission: 'unknown',
  vadStatus: 'inactive',
  ttsStatus: 'idle',
  kokoroReady: false,
  activeTtsProviderId: 'browser-speech-synthesis',
  availableVoices: [],
  interimTranscript: '',
  finalTranscript: '',
  voiceError: null,
  voiceNotice: null,

  wsStatus: 'disconnected',
  aiThinking: false,
  aiUsedFallback: false,
  activeModelName: 'qwen3.5:latest',
  ollamaOnline: false,
  ollamaModels: [],
  personas: [],
  selectedPersonaId: 'holo-default',
  streamingReply: '',
  activeTurnEmotion: 'neutral',
  chatMessages: [],
  autoSpeakReplies: true,
  autoSendVoiceTranscripts: true,

  setBackendStatus: (backendConnected, aiProvider) => set({ backendConnected, aiProvider }),
  setDisplayProfile: (displayProfile) => set({ displayProfile }),
  setAvatarState: (avatarState) => set({ avatarState }),
  setAvatarExpression: (avatarExpression, intensity) =>
    set((state) => ({
      avatarExpression,
      expressionIntensity: intensity ?? state.expressionIntensity,
    })),
  setSpringBonesEnabled: (springBonesEnabled) => set({ springBonesEnabled }),
  setSampleAudioPlaying: (sampleAudioPlaying) => set({ sampleAudioPlaying }),
  setAnimationCapabilities: (animationCapabilities) => set({ animationCapabilities }),
  setLastResponseText: (lastResponseText) => set({ lastResponseText }),

  updateAvatarAppearance: (patch) =>
    set((state) => {
      const next: AvatarAppearanceSettings = {
        ...state.avatarAppearance,
        ...patch,
        accessories: {
          ...state.avatarAppearance.accessories,
          ...patch.accessories,
        },
      };
      const persistable: AvatarAppearanceSettings = {
        ...next,
        selectedAvatarId: AVATAR_CATALOG.some((a) => a.id === next.selectedAvatarId)
          ? next.selectedAvatarId
          : state.avatarAppearance.selectedAvatarId,
      };
      saveAppearance(persistable);
      return { avatarAppearance: next };
    }),

  resetAvatarAppearance: () =>
    set(() => {
      saveAppearance(DEFAULT_AVATAR_APPEARANCE);
      return { avatarAppearance: DEFAULT_AVATAR_APPEARANCE };
    }),

  addCustomAvatar: (entry) =>
    set((state) => ({
      customAvatars: [...state.customAvatars, entry],
      avatarError: null,
      avatarAppearance: {
        ...state.avatarAppearance,
        selectedAvatarId: entry.id,
      },
    })),

  removeCustomAvatar: (id) =>
    set((state) => {
      const target = state.customAvatars.find((a) => a.id === id);
      if (target?.modelUrl.startsWith('blob:')) {
        URL.revokeObjectURL(target.modelUrl);
      }
      const nextCustom = state.customAvatars.filter((a) => a.id !== id);
      const wasActive = state.avatarAppearance.selectedAvatarId === id;
      const nextAppearance = wasActive
        ? { ...state.avatarAppearance, selectedAvatarId: AVATAR_CATALOG[0].id }
        : state.avatarAppearance;
      if (wasActive) {
        saveAppearance(nextAppearance);
      }
      return {
        customAvatars: nextCustom,
        avatarAppearance: nextAppearance,
      };
    }),

  clearAvatarError: () => set({ avatarError: null }),

  setAvatarLoadState: ({ loading, progress, error, loadedInfo }) =>
    set((state) => ({
      avatarLoading: loading,
      avatarLoadProgress: progress ?? state.avatarLoadProgress,
      avatarError: error !== undefined ? error : state.avatarError,
      loadedAvatarInfo: loadedInfo !== undefined ? loadedInfo : state.loadedAvatarInfo,
    })),

  updateVoiceSettings: (patch) =>
    set((state) => {
      const next: VoiceSettings = { ...state.voiceSettings, ...patch };
      saveVoiceSettings(next);
      return { voiceSettings: next };
    }),

  resetVoiceSettings: () =>
    set(() => {
      saveVoiceSettings(DEFAULT_VOICE_SETTINGS);
      return { voiceSettings: DEFAULT_VOICE_SETTINGS };
    }),

  setVoiceRuntimeState: (patch) => set((state) => ({ ...state, ...patch })),

  setAiTurnState: (patch) => set((state) => ({ ...state, ...patch })),

  appendChatMessage: (entry) =>
    set((state) => ({
      chatMessages: [...state.chatMessages.slice(-39), entry],
    })),

  clearChatMessages: () => set({ chatMessages: [], streamingReply: '' }),
}));
