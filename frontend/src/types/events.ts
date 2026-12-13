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

export interface WsEnvelope<T = Record<string, unknown>> {
  v: number;
  type: string;
  turn_id?: string;
  ts: string;
  payload: T;
}
