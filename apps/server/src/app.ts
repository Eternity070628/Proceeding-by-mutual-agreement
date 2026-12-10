import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCors from '@fastify/cors';
import fastifyWebsocket from '@fastify/websocket';
import { loadServerConfig, type ServerConfig } from './config';
import type { ServerContext } from './context';
import { openDatabase } from './db/database';
import { initializeSchema } from './db/schema';
import { registerErrorHandler } from './errors';
import { RealtimeHub } from './realtime/hub';
import { registerActivityRoutes } from './routes/activities';
import { registerAuthRoutes } from './routes/auth';
import { registerFriendsRoutes } from './routes/friends';
import { registerGroupRoutes } from './routes/group';
import { registerHealthRoutes } from './routes/health';
import { registerNegotiateRoutes } from './routes/negotiate';
import { registerPrivacyRoutes } from './routes/privacy';
import { registerTodoRoutes } from './routes/todos';

export type RouteRegistrar = (app: FastifyInstance, ctx: ServerContext) => void;

export interface BuildServerOptions {
  config?: Partial<ServerConfig>;
  logger?: boolean;
  /**
   * Extension hook allowing Lanes B (ai.ts) and C (itinerary.ts, versions.ts)
   * to register routes cleanly without modifying core server bootstrap.
   */
  extraRoutes?: RouteRegistrar[];
}

export interface BuiltServer {
  app: FastifyInstance;
  ctx: ServerContext;
}

/**
 * Constructs and wires the Fastify server, native Node SQLite database, WebSocket room hub,
 * and all platform/collaboration routes.
 */
export async function buildServer(options: BuildServerOptions = {}): Promise<BuiltServer> {
  const config = loadServerConfig(options.config);
  const db = openDatabase(config.dbPath);
  initializeSchema(db);

  const hub = new RealtimeHub(config.wsHeartbeatMs);
  const ctx: ServerContext = { config, db, hub };

  const app = Fastify({
    logger: options.logger ?? false,
  });

  await app.register(fastifyCors, {
    origin: true,
    credentials: true,
  });
  await app.register(fastifyWebsocket);

  registerErrorHandler(app);

  // Realtime room WebSocket endpoint (/ws)
  hub.registerRoute(app, db, config.jwtSecret);

  // Lane D platform, collaboration, and execution REST endpoints
  registerHealthRoutes(app, ctx);
  registerAuthRoutes(app, ctx);
  registerFriendsRoutes(app, ctx);
  registerActivityRoutes(app, ctx);
  registerGroupRoutes(app, ctx);
  registerNegotiateRoutes(app, ctx);
  registerTodoRoutes(app, ctx);
  registerPrivacyRoutes(app, ctx);

  // Extension point for sibling lanes (Lane B AI routes, Lane C itinerary/version routes)
  for (const registerExtra of options.extraRoutes ?? []) {
    registerExtra(app, ctx);
  }

  app.addHook('onClose', async () => {
    hub.close();
    db.close();
  });

  return { app, ctx };
}
