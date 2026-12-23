import Fastify, { type FastifyInstance } from 'fastify';
import type { JWTVerifyGetKey } from 'jose';
import { requireLogin } from './login.ts';
import type { LoginSettings } from './login-settings.ts';

export function buildApp(login: LoginSettings, keys?: JWTVerifyGetKey): FastifyInstance {
  const app = Fastify();
  requireLogin(app, login, keys);
  app.get('/healthz', async () => ({ ok: true }));
  return app;
}
