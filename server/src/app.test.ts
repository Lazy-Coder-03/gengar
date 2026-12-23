import { afterEach, expect, test } from 'vitest';
import { buildApp } from './app.ts';

const app = buildApp({ mode: 'development' });
afterEach(() => app.close());

test('healthz answers ok', async () => {
  const reply = await app.inject('/healthz');
  expect(reply.statusCode).toBe(200);
  expect(reply.json()).toEqual({ ok: true });
});
