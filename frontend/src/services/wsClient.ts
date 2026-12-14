import type { WsEnvelope } from '@/types/events';

export type WsConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface HoloWsClientCallbacks {
  onStatusChange?: (status: WsConnectionStatus) => void;
  onMessage?: (envelope: WsEnvelope<Record<string, unknown>>) => void;
  onError?: (message: string) => void;
}

/**
 * Lightweight WebSocket session client connecting to FastAPI `/ws/session`
 * (via Vite `/ws` proxy in dev) with bounded reconnect backoff when enabled.
 */
export class HoloWsClient {
  private ws: WebSocket | null = null;
  private status: WsConnectionStatus = 'disconnected';
  private callbacks: HoloWsClientCallbacks = {};
  private sessionId: string;
  private personaId: string;
  private shouldStayConnected = false;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;

  constructor(sessionId = 'holo_main_session', personaId = 'holo-default') {
    this.sessionId = sessionId;
    this.personaId = personaId;
  }

  get currentStatus(): WsConnectionStatus {
    return this.status;
  }

  setSessionContext(sessionId: string, personaId: string): void {
    const changed = this.sessionId !== sessionId;
    this.sessionId = sessionId;
    this.personaId = personaId;
    if (changed && this.shouldStayConnected) {
      this.disconnect();
      this.connect(this.callbacks);
    }
  }

  private setStatus(next: WsConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.callbacks.onStatusChange?.(next);
  }

  private buildWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams({
      session_id: this.sessionId,
      persona_id: this.personaId,
    });
    return `${proto}//${window.location.host}/ws/session?${params.toString()}`;
  }

  connect(callbacks: HoloWsClientCallbacks = {}): void {
    this.callbacks = callbacks;
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      return;
    }

    this.shouldStayConnected = true;
    this.clearReconnectTimer();

    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    this.setStatus('connecting');
    const socket = new WebSocket(this.buildWsUrl());
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.reconnectAttempt = 0;
      this.setStatus('connected');
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      try {
        const parsed = JSON.parse(String(event.data)) as WsEnvelope<Record<string, unknown>>;
        this.callbacks.onMessage?.(parsed);
      } catch {
        this.callbacks.onError?.('Received malformed WebSocket message.');
      }
    };

    socket.onerror = () => {
      if (this.ws !== socket) return;
      this.callbacks.onError?.('WebSocket session transport error.');
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.setStatus('disconnected');
      if (this.shouldStayConnected) {
        const delayMs = Math.min(8000, 1500 * Math.pow(1.6, this.reconnectAttempt));
        this.reconnectAttempt += 1;
        this.reconnectTimer = window.setTimeout(() => {
          if (this.shouldStayConnected) {
            this.connect(this.callbacks);
          }
        }, delayMs);
      }
    };
  }

  disconnect(): void {
    this.shouldStayConnected = false;
    this.clearReconnectTimer();
    if (this.ws) {
      const current = this.ws;
      this.ws = null;
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.onclose = null;
      if (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING) {
        current.close();
      }
    }
    this.setStatus('disconnected');
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  sendUserMessage(params: {
    text: string;
    modality: 'text' | 'voice';
    turnId: string;
    personaId?: string;
  }): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(
      JSON.stringify({
        v: 1,
        type: 'user.message',
        turn_id: params.turnId,
        ts: new Date().toISOString(),
        payload: {
          text: params.text,
          modality: params.modality,
          persona_id: params.personaId ?? this.personaId,
        },
      }),
    );
    return true;
  }

  sendInterrupt(reason: 'vad_barge_in' | 'ui_cancel' | 'superseded', turnId?: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(
      JSON.stringify({
        v: 1,
        type: 'session.interrupt',
        turn_id: turnId,
        ts: new Date().toISOString(),
        payload: { reason },
      }),
    );
    return true;
  }
}
