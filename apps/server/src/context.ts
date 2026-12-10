import type { DatabaseSync } from 'node:sqlite';
import type { ServerConfig } from './config';
import type { RealtimeHub } from './realtime/hub';

export interface ServerContext {
  config: ServerConfig;
  db: DatabaseSync;
  hub: RealtimeHub;
}
