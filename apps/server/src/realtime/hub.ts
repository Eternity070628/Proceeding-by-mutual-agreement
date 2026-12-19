import type { FastifyInstance } from 'fastify';
import type WebSocket from 'ws';
import {
  WS_CLOSE_ACTIVITY_DELETED,
  WS_CLOSE_ACTIVITY_FORBIDDEN,
  WS_CLOSE_AUTH_UNAUTHORIZED,
  WS_CLOSE_MISSING_ACTIVITY_ID,
  type AnyRealtimeEvent,
  type RealtimeEvent,
  type RealtimeEventPayloadMap,
  type RealtimeEventType,
  type WsServerFrame,
} from '@agree-then-go/domain';
import type { DatabaseSync } from 'node:sqlite';
import { authenticateToken, requireActivityMember } from '../auth/guards';
import { queryOne } from '../db/database';
import { generateId, mapRowToPrivacy, type PrivacyRow } from '../db/helpers';
import { AppError } from '../errors';

interface ConnectedClient {
  socket: WebSocket;
  userId: string;
  activityId: string;
  alive: boolean;
}

/**
 * Manages activity-scoped WebSocket rooms, periodic heartbeats, sequence-based resync,
 * and atomic event broadcasting after database transaction commits.
 */
export class RealtimeHub {
  private readonly rooms = new Map<string, Set<ConnectedClient>>();
  private readonly heartbeatMs: number;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(heartbeatMs = 25_000) {
    this.heartbeatMs = heartbeatMs;
  }

  public startHeartbeat(): void {
    if (this.heartbeatTimer || this.heartbeatMs <= 0) {
      return;
    }
    this.heartbeatTimer = setInterval(() => {
      const nowIso = new Date().toISOString();
      const pingFrame: WsServerFrame = { type: 'ping', timestamp: nowIso };
      const encoded = JSON.stringify(pingFrame);

      for (const [activityId, clients] of this.rooms) {
        for (const client of clients) {
          if (client.socket.readyState !== 1) {
            clients.delete(client);
            continue;
          }
          if (!client.alive) {
            client.socket.terminate();
            clients.delete(client);
            continue;
          }
          client.alive = false;
          client.socket.send(encoded);
        }
        if (clients.size === 0) {
          this.rooms.delete(activityId);
        }
      }
    }, this.heartbeatMs);
    this.heartbeatTimer.unref();
  }

  public registerRoute(app: FastifyInstance, db: DatabaseSync, jwtSecret: string): void {
    this.startHeartbeat();

    app.get('/ws', { websocket: true }, (socket, request) => {
      const query = (request.query ?? {}) as Record<string, unknown>;
      const token = typeof query.token === 'string' ? query.token.trim() : null;
      const activityId = typeof query.activityId === 'string' ? query.activityId.trim() : '';
      const sinceSeqRaw = Number(query.sinceSeq ?? '0');
      const sinceSeq = Number.isFinite(sinceSeqRaw) && sinceSeqRaw >= 0 ? Math.floor(sinceSeqRaw) : 0;

      if (!activityId) {
        this.sendFrame(socket, {
          type: 'error',
          code: 'VALIDATION_ERROR',
          message: '缺少有效的 activityId 参数',
        });
        socket.close(WS_CLOSE_MISSING_ACTIVITY_ID, 'Missing activityId');
        return;
      }

      let userId: string;
      let currentSeq: number;
      try {
        const authUser = authenticateToken(db, jwtSecret, token);
        const { activity } = requireActivityMember(db, activityId, authUser.id);
        userId = authUser.id;
        currentSeq = activity.eventSeq;
      } catch (error) {
        const code = error instanceof AppError ? error.code : 'AUTH_TOKEN_INVALID';
        const message = error instanceof Error ? error.message : '认证失败';
        const closeCode = code === 'RESOURCE_NOT_FOUND'
          ? WS_CLOSE_ACTIVITY_DELETED
          : error instanceof AppError && error.statusCode === 403
            ? WS_CLOSE_ACTIVITY_FORBIDDEN
            : WS_CLOSE_AUTH_UNAUTHORIZED;
        this.sendFrame(socket, { type: 'error', code, message });
        socket.close(closeCode, code);
        return;
      }

      const client: ConnectedClient = {
        socket,
        userId,
        activityId,
        alive: true,
      };

      const room = this.rooms.get(activityId) ?? new Set<ConnectedClient>();
      room.add(client);
      this.rooms.set(activityId, room);

      const needsResync = sinceSeq > 0 && sinceSeq < currentSeq;
      this.sendFrame(socket, {
        type: 'connected',
        activityId,
        currentSeq,
        needsResync,
      });

      if (needsResync) {
        this.sendFrame(socket, {
          type: 'resync_required',
          activityId,
          sinceSeq,
          currentSeq,
        });
      }

      // A reconnect can miss an opt-out even when the room sequence has no gaps.
      const row = queryOne<PrivacyRow>(db,
        'SELECT privacy_revision, privacy_revisions_json, privacy_settings_json FROM users WHERE id = ?',
        userId,
      );
      if (row) {
        const user = mapRowToPrivacy(row);
        if (!user.privacySettings.enableLocalNotifications) {
          this.sendFrame(socket, {
            type: 'notifications.disabled', revision: user.privacyRevisions.enableLocalNotifications,
          });
        }
      }

      socket.on('message', (rawData) => {
        client.alive = true;
        try {
          const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
          const parsed: unknown = JSON.parse(text);
          if (typeof parsed === 'object' && parsed !== null) {
            const frame = parsed as { type?: unknown };
            if (frame.type === 'ping') {
              this.sendFrame(socket, { type: 'pong', timestamp: new Date().toISOString() });
            }
          }
        } catch {
          return;
        }
      });

      socket.on('close', () => {
        this.removeClient(client);
      });

      socket.on('error', () => {
        this.removeClient(client);
      });
    });
  }

  public broadcast<T extends RealtimeEventType>(
    activityId: string,
    seq: number,
    type: T,
    actorId: string,
    payload: RealtimeEventPayloadMap[T],
  ): RealtimeEvent<T> {
    const event: RealtimeEvent<T> = {
      eventId: generateId('evt'),
      seq,
      type,
      activityId,
      actorId,
      timestamp: new Date().toISOString(),
      payload,
    };

    const clients = this.rooms.get(activityId);
    if (!clients || clients.size === 0) {
      return event;
    }

    const frame: WsServerFrame = {
      type: 'event',
      event: event as AnyRealtimeEvent,
    };
    const encoded = JSON.stringify(frame);

    for (const client of clients) {
      if (client.socket.readyState === 1) {
        client.socket.send(encoded);
      }
    }

    return event;
  }

  // Account-scoped revocation, never a room event or part of its sequence.
  public notifyRemindersDisabled(userId: string, revision: number): void {
    for (const clients of this.rooms.values()) {
      for (const client of clients) {
        if (client.userId === userId) {
          this.sendFrame(client.socket, { type: 'notifications.disabled', revision });
        }
      }
    }
  }

  public closeDeletedRoom(activityId: string): void {
    const clients = this.rooms.get(activityId);
    this.rooms.delete(activityId);
    for (const { socket } of clients ?? []) {
      if (socket.readyState === 1) {
        socket.close(WS_CLOSE_ACTIVITY_DELETED, 'Activity deleted');
      }
    }
  }

  public getRoomSize(activityId: string): number {
    return this.rooms.get(activityId)?.size ?? 0;
  }

  public close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const clients of this.rooms.values()) {
      for (const client of clients) {
        if (client.socket.readyState === 1) {
          client.socket.close(1001, 'Server shutting down');
        }
      }
    }
    this.rooms.clear();
  }

  private removeClient(client: ConnectedClient): void {
    const room = this.rooms.get(client.activityId);
    if (!room) {
      return;
    }
    room.delete(client);
    if (room.size === 0) {
      this.rooms.delete(client.activityId);
    }
  }

  private sendFrame(socket: WebSocket, frame: WsServerFrame): void {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(frame));
    }
  }
}
