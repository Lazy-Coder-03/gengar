import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMeetings } from './meetings.ts';
import { applyMigrations } from './migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const databaseUrl = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(databaseUrl === undefined);

/** What `main.ts` made when it was imported. */
const server = vi.hoisted((): { app?: FastifyInstance } => ({}));
vi.mock('./app.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./app.ts')>();
  const buildApp: typeof original.buildApp = (...input) => {
    server.app = original.buildApp(...input);
    return server.app;
  };
  return { ...original, buildApp };
});
// The page is not built when the tests run on CI.
vi.mock('./page.ts', () => ({ addPage: () => {} }));

let pool: Pool;
let dropSchema: (() => Promise<void>) | undefined;

beforeEach(async () => {
  for (const name of ['warn', 'log'] as const) vi.spyOn(console, name).mockImplementation(() => {});
  if (databaseUrl === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(databaseUrl));
  await applyMigrations(pool);
});

afterEach(async () => {
  await server.app?.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await dropSchema?.();
});

/** Imports `main.ts`, which starts the server in development mode on the database of this test. */
async function startServer(): Promise<FastifyInstance> {
  const { rows } = await pool.query('select current_schema() as schema');
  const url = new URL(databaseUrl ?? '');
  url.searchParams.set('options', `-c search_path=${rows[0].schema}`);
  const placeholder = createServer().listen(0, '127.0.0.1');
  await once(placeholder, 'listening');
  const { port } = placeholder.address() as AddressInfo;
  placeholder.close();
  await once(placeholder, 'close');
  vi.stubEnv('GENGAR_DEV_NO_LOGIN', '1');
  vi.stubEnv('GENGAR_DATABASE_URL', url.href);
  vi.stubEnv('GENGAR_PORT', String(port));
  await import('./main.ts');
  if (server.app === undefined) throw new Error('The server did not start');
  return server.app;
}

databaseTest('the running server saves the kept points of a meeting', async () => {
  const chatId = await createMeetings({ pool }).start(new Date());
  const { rows } = await pool.query(
    `with message as (
       insert into messages (chat_id, role, text) values ($1, 'user', 'Call me Robin') returning id
     ), reply as (
       insert into messages (chat_id, role, text, status) values ($1, 'assistant', '', 'done')
       returning id
     )
     insert into meeting_lists (chat_id, reply_id, session_id, points, created_at)
     select $1, reply.id, 'session-1', json_build_array(json_build_object(
         'id', 'point-1', 'text', 'Is called Robin', 'kind', 'person', 'subjects', '{}'::text[],
         'searchWords', '', 'replaces', '{}'::text[], 'suggestPin', false,
         'sourceMessageId', message.id::text
       )), now()
     from message, reply returning id`,
    [chatId],
  );
  const app = await startServer();
  const saved = await app.inject({
    method: 'POST',
    url: `/api/chats/${chatId}/meeting/lists/${rows[0].id}/save`,
    headers: { origin: 'http://localhost' },
    payload: { kept: ['point-1'] },
  });
  expect(saved.json()).toEqual({ savedCount: 1, isRepeat: false });
  const memories = await pool.query('select text from memories');
  expect(memories.rows).toEqual([{ text: 'Is called Robin' }]);
});
