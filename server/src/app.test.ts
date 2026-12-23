import { once } from 'node:events';
import { type AddressInfo, connect } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { buildApp } from './app.ts';

const app = buildApp({ mode: 'development' });
afterEach(() => app.close());

test('healthz answers ok', async () => {
  const reply = await app.inject('/healthz');
  expect(reply.statusCode).toBe(200);
  expect(reply.json()).toEqual({ ok: true });
});

test('a connection that sent no request does not hold up closing', async () => {
  const closing = buildApp({ mode: 'development' });
  await closing.listen({ port: 0, host: '127.0.0.1' });
  const { port } = closing.server.address() as AddressInfo;
  const accepted = once(closing.server, 'connection');
  const socket = connect(port, '127.0.0.1');
  try {
    await accepted;
    const waited = new Promise((resolve) => setTimeout(resolve, 1000, 'still open'));
    expect(await Promise.race([closing.close().then(() => 'closed'), waited])).toBe('closed');
  } finally {
    socket.destroy();
  }
});
