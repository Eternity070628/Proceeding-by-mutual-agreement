import type { FastifyInstance } from 'fastify';
import type { HealthStatus } from '@agree-then-go/domain';
import type { ServerContext } from '../context';
import { sendOk } from '../errors';

export function registerHealthRoutes(app: FastifyInstance, ctx: ServerContext): void {
  app.get('/api/v1/health', async (_request, reply) => {
    const payload: HealthStatus = {
      status: 'ok',
      llmMode: ctx.config.llmMode,
      searchEnabled: ctx.config.searchEnabled,
      serverTime: new Date().toISOString(),
    };
    return sendOk(reply, payload);
  });
}
