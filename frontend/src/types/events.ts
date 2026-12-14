import type { AvatarExpressionName } from '@/engines/animation/ExpressionController';

export type DisplayProfile =
  | 'STANDARD_2D'
  | 'PEPPERS_GHOST_QUAD'
  | 'TRANSPARENT_OLED'
  | 'HOLO_FAN_POLAR';

export type AvatarFsmState =
  | 'BOOTING'
  | 'IDLE'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'REACTING'
  | 'SLEEP';

export interface BackendHealthStatus {
  status: string;
  service: string;
  ai_provider: string;
  milestone: string;
}

export interface ProviderSlotInfo {
  id: string;
  available: boolean;
}

export interface AiProvidersSnapshot {
  configured_provider: string;
  effective_provider: string;
  used_fallback: boolean;
  active_model: string;
  ollama_online: boolean;
  ollama_models: string[];
  providers: ProviderSlotInfo[];
}

export interface PersonaProfile {
  id: string;
  name: string;
  system_prompt: string;
  default_emotion: AvatarExpressionName;
  voice_id: string;
  temperature: number;
  max_history_messages: number;
}

export interface ChatHistoryEntry {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  emotion?: AvatarExpressionName;
  provider?: string;
}

export interface WsEnvelope<T = Record<string, unknown>> {
  v: number;
  type: string;
  turn_id?: string;
  ts: string;
  payload: T;
}

export interface AvatarDirectivePayload {
  state: AvatarFsmState;
  emotion: AvatarExpressionName;
  intensity: number;
  provider?: string;
  used_fallback?: boolean;
}

export interface AssistantTokenPayload {
  delta: string;
  is_final: boolean;
  provider: string;
  emotion?: AvatarExpressionName;
  intensity?: number;
  used_fallback?: boolean;
}
