import assert from 'node:assert/strict';
import { once } from 'node:events';
import { it } from 'node:test';
import WebSocket from 'ws';
import { buildServer } from '../src/app';
import { loadServerConfig } from '../src/config';

it('rejects absent, blank and old example secrets before opening the database', () => {
  const original = process.env.JWT_SECRET;
  try {
    delete process.env.JWT_SECRET;
    assert.throws(() => loadServerConfig(), /JWT_SECRET/);
    for (const secret of ['   ', 'agree-then-go-dev-secret-change-in-production']) {
      process.env.JWT_SECRET = secret;
      assert.throws(() => loadServerConfig(), /JWT_SECRET/);
    }
    assert.equal(loadServerConfig({ jwtSecret: 'test-only' }).jwtSecret, 'test-only');
  } finally {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  }
});

it('logs the WebSocket handshake path without query values', async () => {
  let logs = '';
  const { app } = await buildServer({
    config: { dbPath: ':memory:', jwtSecret: 'test-only' },
    logger: true,
    logStream: { write: (line) => { logs += line; } },
  });
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const ws = new WebSocket(origin.replace('http:', 'ws:') + '/ws?token=LOG_MARKER&activityId=PRIVATE_ID');
    await once(ws, 'close');
    assert.match(logs, /"url":"\/ws"/);
    assert.doesNotMatch(logs, /LOG_MARKER|PRIVATE_ID|token=/);
  } finally {
    await app.close();
  }
});
