import {
  WS_CLOSE_ACTIVITY_DELETED,
  WS_CLOSE_ACTIVITY_FORBIDDEN,
  WS_CLOSE_AUTH_UNAUTHORIZED,
  type AnyRealtimeEvent,
  type WsClientFrame,
  type WsServerFrame,
} from '@agree-then-go/domain';
import { getWsEndpointUrl } from './config';

export type WsConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface RealtimeRoomCallbacks {
  onStateChange?: (state: WsConnectionState) => void;
  onEvent?: (event: AnyRealtimeEvent) => void;
  onActivityDeleted?: (activityId: string) => void;
  onResyncRequired?: (activityId: string, currentSeq: number) => void;
}

const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 15_000;

/**
 * Activity-scoped WebSocket synchronization manager with exponential backoff reconnect,
 * heartbeat ping/pong handling, and monotonic sequence gap detection.
 */
export class RealtimeRoomManager {
  private socket: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private state: WsConnectionState = 'disconnected';
  private retryAttempt = 0;
  private manualDisconnect = false;

  private token: string | null = null;
  private activityId: string | null = null;
  private lastSeq = 0;

  private readonly callbacks: RealtimeRoomCallbacks;

  constructor(callbacks: RealtimeRoomCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public getState(): WsConnectionState {
    return this.state;
  }

  public getLastSeq(): number {
    return this.lastSeq;
  }

  public updateSeq(seq: number): void {
    if (Number.isFinite(seq) && seq > this.lastSeq) {
      this.lastSeq = seq;
    }
  }

  public connect(token: string, activityId: string, sinceSeq = 0): void {
    const sameRoom =
      this.token === token &&
      this.activityId === activityId &&
      this.socket !== null &&
      (this.state === 'connected' || this.state === 'connecting');

    if (sameRoom) {
      this.updateSeq(sinceSeq);
      return;
    }

    this.disconnect();
    this.manualDisconnect = false;
    this.token = token;
    this.activityId = activityId;
    this.lastSeq = Math.max(0, Math.floor(sinceSeq));
    this.retryAttempt = 0;
    this.openSocket();
  }

  public disconnect(): void {
    this.manualDisconnect = true;
    this.token = null;
    this.activityId = null;
    this.lastSeq = 0;
    this.clearReconnectTimer();
    if (this.socket) {
      try {
        this.socket.onopen = null;
        this.socket.onmessage = null;
        this.socket.onerror = null;
        this.socket.onclose = null;
        this.socket.close(1000, 'Client disconnect');
      } catch {
        this.socket = null;
      }
      this.socket = null;
    }
    this.setState('disconnected');
  }

  private openSocket(): void {
    if (!this.token || !this.activityId) {
      return;
    }
    this.setState(this.retryAttempt > 0 ? 'reconnecting' : 'connecting');

    const url = getWsEndpointUrl(this.token, this.activityId, this.lastSeq);
    const ws = new WebSocket(url);
    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.retryAttempt = 0;
      this.setState('connected');
    };

    ws.onmessage = (msgEvent) => {
      if (this.socket === ws) this.handleRawMessage(msgEvent.data);
    };

    ws.onclose = (closeEvent) => {
      if (this.socket !== ws) return;
      this.socket = null;
      if (closeEvent.code === WS_CLOSE_ACTIVITY_DELETED && this.activityId) {
        const id = this.activityId;
        this.disconnect();
        this.callbacks.onActivityDeleted?.(id);
        return;
      }
      const isAuthRejected =
        closeEvent.code === WS_CLOSE_AUTH_UNAUTHORIZED ||
        closeEvent.code === WS_CLOSE_ACTIVITY_FORBIDDEN;
      if (this.manualDisconnect || isAuthRejected) {
        this.setState('disconnected');
        return;
      }
      this.scheduleReconnect();
    };
  }

  private handleRawMessage(rawData: unknown): void {
    if (typeof rawData !== 'string') {
      return;
    }
    let frame: WsServerFrame;
    try {
      frame = JSON.parse(rawData) as WsServerFrame;
    } catch {
      return;
    }

    if (frame.type === 'ping') {
      const pong: WsClientFrame = { type: 'pong', timestamp: new Date().toISOString() };
      if (this.socket && this.socket.readyState === 1) {
        this.socket.send(JSON.stringify(pong));
      }
      return;
    }

    if ('activityId' in frame && frame.activityId !== this.activityId) return;

    if (frame.type === 'connected') {
      if (frame.needsResync && this.activityId) {
        this.callbacks.onResyncRequired?.(this.activityId, frame.currentSeq);
      } else {
        this.updateSeq(frame.currentSeq);
      }
      return;
    }

    if (frame.type === 'resync_required') {
      this.callbacks.onResyncRequired?.(frame.activityId, frame.currentSeq);
      return;
    }

    if (frame.type === 'event') {
      const { event } = frame;
      if (event.activityId !== this.activityId || event.seq <= this.lastSeq) {
        return;
      }
      const hadGap = this.lastSeq > 0 && event.seq > this.lastSeq + 1;
      this.lastSeq = event.seq;
      this.callbacks.onEvent?.(event);

      if (event.type === 'activity.deleted') {
        this.disconnect();
        return;
      }
      if (hadGap) {
        this.callbacks.onResyncRequired?.(event.activityId, event.seq);
      }
    }
  }

  private scheduleReconnect(): void {
    this.clearReconnectTimer();
    const delayMs = Math.min(BASE_BACKOFF_MS * Math.pow(2, this.retryAttempt), MAX_BACKOFF_MS);
    this.retryAttempt += 1;
    this.setState('reconnecting');

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect) {
        this.openSocket();
      }
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private setState(next: WsConnectionState): void {
    if (this.state !== next) {
      this.state = next;
      this.callbacks.onStateChange?.(next);
    }
  }
}
