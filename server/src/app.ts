import Fastify, { type FastifyInstance } from 'fastify';
import type { JWTVerifyGetKey } from 'jose';
import { requireLogin } from './login.ts';
import type { LoginSettings } from './login-settings.ts';

export function buildApp(login: LoginSettings, keys?: JWTVerifyGetKey): FastifyInstance {
  const app = Fastify({
    // A page that sends the wrong type or an unlisted property is told so. By default Fastify
    // changes the one and drops the other.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    // After the `preClose` hooks. A connection a browser opened ahead of use would hold up closing.
    forceCloseConnections: true,
  });
  requireLogin(app, login, keys);
  app.get('/healthz', async () => ({ ok: true }));
  return app;
}
