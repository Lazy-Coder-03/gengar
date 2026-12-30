import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import type { Credit } from './credit.ts';
import type { Explanations } from './explanations.ts';
import { createMemoryExport } from './memory-export.ts';
import { MATCH_LIMITS } from './memory-match-limits.ts';
import { createMemoryReads } from './memory-reads.ts';
import { createMemorySearch } from './memory-search.ts';
import { loadYear } from './memory-year/load.ts';
import { madeUpYear, YEAR_START } from './memory-year/year.ts';
import { applyMigrations } from './migrate.ts';
import type { Replies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import type { Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const EXPORT_MILLISECONDS = 20_000;
const LIST_MILLISECONDS = 1_500;

// Beside other work the inserts of the year can take long.
vi.setConfig({ testTimeout: 90_000 });

let pool: Pool;
let dropSchema: () => Promise<void>;
let app: FastifyInstance | undefined;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
});

afterEach(async () => {
  await app?.close();
  if (url === undefined) return;
  await dropSchema();
});

/** Returns the address of a server with the routes that list and export the memories. */
async function openRoutes(): Promise<string> {
  app = buildApp({ mode: 'development' });
  const search = createMemorySearch(pool, { embed: async () => undefined }, MATCH_LIMITS);
  addChatRoutes(app, {
    store: {} as Store,
    replies: { stopAll: async () => {} } as Replies,
    credit: {} as Credit,
    explanations: { stopAll: async () => {} } as Explanations,
    sessionFiles: { removeLeft: async () => {} },
    whyAgentCannotSend: () => undefined,
    memoryReads: createMemoryReads({ pool, search }),
    memoryExport: createMemoryExport({ pool, origin: 'https://gengar.example.com' }),
  });
  return app.listen({ host: '127.0.0.1', port: 0 });
}

databaseTest('a year is exported and the server answers meanwhile', async () => {
  const embedder = { embed: async (texts: string[]) => texts.map(() => Array(384).fill(0.05)) };
  await loadYear({ pool, embedder }, madeUpYear(1).slice(0, 2_100), { now: YEAR_START });
  // Few facts of the made-up year change, so each memory gets two older versions.
  await pool.query(
    `with older as (
       insert into memories
         (text, kind, subjects, search_words, created_at, replaced_at, replaced_by)
       select 'Before: ' || left(text, 200), kind, subjects, '', created_at, created_at, id
       from memories where replaced_at is null
       returning *
     )
     insert into memories (text, kind, subjects, search_words, created_at, replaced_at, replaced_by)
     select 'First: ' || left(text, 200), kind, subjects, '', created_at, created_at, id
     from older`,
  );
  const address = await openRoutes();

  /** The milliseconds until the whole zip was there, its status and its size. */
  async function requestExport(withReplaced: boolean) {
    const startedAt = performance.now();
    const answer = await fetch(`${address}/api/memories/export`, {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ withReplaced }),
    });
    const bytes = (await answer.arrayBuffer()).byteLength;
    return { status: answer.status, bytes, milliseconds: performance.now() - startedAt };
  }

  let hasEnded = false;
  const exporting = requestExport(true).finally(() => {
    hasEnded = true;
  });
  // One list after the other, so that one waits at every moment of the export.
  const waits: number[] = [];
  let count = 0;
  while (!hasEnded) {
    const askedAt = performance.now();
    const listed = await fetch(`${address}/api/memories`);
    count = ((await listed.json()) as { count: number }).count;
    waits.push(performance.now() - askedAt);
  }

  const { status, bytes, milliseconds } = await exporting;
  const longestWait = Math.max(...waits);
  console.log(
    `${count} memories were exported in ${milliseconds.toFixed(0)} ms, ${bytes} bytes. ` +
      `The longest of ${waits.length} lists meanwhile took ${longestWait.toFixed(0)} ms.`,
  );
  expect(status).toBe(200);
  expect(count).toBeGreaterThanOrEqual(2_000);
  // The history is in it.
  expect(bytes).toBeGreaterThan((await requestExport(false)).bytes);
  expect(milliseconds).toBeLessThan(EXPORT_MILLISECONDS);
  expect(longestWait).toBeLessThan(LIST_MILLISECONDS);
});
