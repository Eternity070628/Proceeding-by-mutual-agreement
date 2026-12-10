import { buildServer } from './app';

async function main(): Promise<void> {
  const { app, ctx } = await buildServer({ logger: true });

  const shutdown = async () => {
    try {
      await app.close();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });

  await app.listen({
    port: ctx.config.port,
    host: ctx.config.host,
  });
}

void main();
