import type { DatabaseSync } from 'node:sqlite';
import type { ServerConfig } from './config';
import type { RealtimeHub } from './realtime/hub';

/**
 * Shared server dependency container injected into every route module (Lanes B, C, and D).
 */
export interface ServerContext {
  config: ServerConfig;
  db: DatabaseSync;
  hub: RealtimeHub;
}
