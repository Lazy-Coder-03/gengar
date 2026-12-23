import Fastify, { type FastifyInstance } from 'fastify';

export function buildApp(): FastifyInstance {
  const app = Fastify();
  app.get('/healthz', async () => ({ ok: true }));
  return app;
}
