import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const PAGE_DOCUMENT = 'index.html';

const CONTENT_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const PAGE_HEADERS = {
  'content-security-policy': CONTENT_POLICY,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/** Serves the built page: its document at `/`, at the addresses of the chats, the memories, the reminders and the loops, and its files. */
export function addPage(app: FastifyInstance, pageFolder: string) {
  if (!existsSync(join(pageFolder, PAGE_DOCUMENT))) {
    throw new Error(`There is no built page in ${pageFolder}: run \`npm run build\` first`);
  }

  app.register(async (page) => {
    // Runs last on every answer of this group, also on a refused login or an unchanged file.
    page.addHook('onSend', async (_request, reply) => {
      reply.headers(PAGE_HEADERS);
    });

    // Without the wildcard only the files found now have a route, so no other path reaches the disk.
    page.register(fastifyStatic, { root: pageFolder, wildcard: false, index: false });
    page.get('/', sendPageDocument);
    page.get('/chats/:id(^[0-9]{1,18}$)', sendPageDocument);
    page.get('/memories', sendPageDocument);
    page.get('/memories/map', sendPageDocument);
    page.get('/memories/list', sendPageDocument);
    page.get('/memories/:id(^[0-9]{1,18}$)', sendPageDocument);
    page.get('/reminders', sendPageDocument);
    page.get('/reminders/:id(^[0-9]{1,18}$)', sendPageDocument);
    page.get('/loops', sendPageDocument);
    page.get('/loops/:id(^[0-9]{1,18}$)', sendPageDocument);
    page.get('/loops/:id(^[0-9]{1,18}$)/:runId(^[0-9]{1,18}$)', sendPageDocument);
  });
}

// The document names the current files, so a browser asks each time whether it has changed.
function sendPageDocument(_request: FastifyRequest, reply: FastifyReply) {
  return reply.header('cache-control', 'no-cache').sendFile(PAGE_DOCUMENT, { cacheControl: false });
}
