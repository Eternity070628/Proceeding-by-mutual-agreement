import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import type { ApiResponse, UserProfile, WsServerFrame } from '@agree-then-go/domain';
import { buildServer, type BuiltServer } from '../../src/app';

export interface TestServerHarness {
  built: BuiltServer;
  baseUrl: string;
  wsBaseUrl: string;
  tempDir: string;
  requestJson: <T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    routePath: string,
    options?: { token?: string; body?: unknown },
  ) => Promise<{ status: number; payload: ApiResponse<T> }>;
  registerUser: (input: {
    account: string;
    password: string;
    nickname: string;
  }) => Promise<{ token: string; user: UserProfile }>;
  connectWs: (params: {
    token: string;
    activityId: string;
    sinceSeq?: number;
  }) => Promise<{
    ws: WebSocket;
    frames: WsServerFrame[];
    waitForFrame: (
      predicate: (frame: WsServerFrame) => boolean,
      timeoutMs?: number,
    ) => Promise<WsServerFrame>;
    close: () => Promise<void>;
  }>;
  cleanup: () => Promise<void>;
}

/**
 * Boots an isolated server instance backed by a brand-new temporary SQLite file.
 * Tears down cleanly and deletes the temporary directory on cleanup.
 */
export async function createTestServerHarness(): Promise<TestServerHarness> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atg-server-test-'));
  const dbPath = path.join(tempDir, 'test.db');

  const built = await buildServer({
    config: {
      dbPath,
      port: 0,
      host: '127.0.0.1',
      jwtSecret: 'test-suite-jwt-secret-key',
      llmMode: 'rule-engine',
      searchEnabled: false,
      wsHeartbeatMs: 60_000,
    },
    logger: false,
  });

  const address = await built.app.listen({ port: 0, host: '127.0.0.1' });
  const baseUrl = address.replace(/\/$/, '');
  const wsBaseUrl = baseUrl.replace(/^http:\/\//, 'ws://');

  const requestJson = async <T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    routePath: string,
    options: { token?: string; body?: unknown } = {},
  ): Promise<{ status: number; payload: ApiResponse<T> }> => {
    const headers: Record<string, string> = {};
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${baseUrl}${routePath}`, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const payload = (await res.json()) as ApiResponse<T>;
    return { status: res.status, payload };
  };

  const registerUser = async (input: {
    account: string;
    password: string;
    nickname: string;
  }): Promise<{ token: string; user: UserProfile }> => {
    const res = await requestJson<{ token: string; user: UserProfile }>(
      'POST',
      '/api/v1/auth/register',
      { body: input },
    );
    if (!res.payload.ok) {
      throw new Error(`Failed to register test user: ${res.payload.error.message}`);
    }
    return res.payload.data;
  };

  const connectWs = async (params: {
    token: string;
    activityId: string;
    sinceSeq?: number;
  }) => {
    const query = new URLSearchParams({
      token: params.token,
      activityId: params.activityId,
      sinceSeq: String(params.sinceSeq ?? 0),
    });
    const ws = new WebSocket(`${wsBaseUrl}/ws?${query.toString()}`);
    const frames: WsServerFrame[] = [];
    const waiters: Array<{
      predicate: (frame: WsServerFrame) => boolean;
      resolve: (frame: WsServerFrame) => void;
      timer: NodeJS.Timeout;
    }> = [];

    ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString('utf8')) as WsServerFrame;
      frames.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const waiter = waiters[i]!;
        if (waiter.predicate(parsed)) {
          clearTimeout(waiter.timer);
          waiters.splice(i, 1);
          waiter.resolve(parsed);
        }
      }
    });

    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });

    const waitForFrame = (
      predicate: (frame: WsServerFrame) => boolean,
      timeoutMs = 3_000,
    ): Promise<WsServerFrame> => {
      const existing = frames.find(predicate);
      if (existing) {
        return Promise.resolve(existing);
      }
      return new Promise<WsServerFrame>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for WS frame (${frames.length} received)`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, timer });
      });
    };

    const close = () =>
      new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        ws.once('close', () => resolve());
        ws.close();
      });

    return { ws, frames, waitForFrame, close };
  };

  const cleanup = async () => {
    await built.app.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  };

  return {
    built,
    baseUrl,
    wsBaseUrl,
    tempDir,
    requestJson,
    registerUser,
    connectWs,
    cleanup,
  };
}
