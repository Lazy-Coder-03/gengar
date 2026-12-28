import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createMeaningClient, MEANING_WAIT_MILLISECONDS } from './meaning-client.ts';
import type { Embedder } from './memory.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { embedMissing } from './memory-vectors.ts';
import { applyMigrations } from './migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

let pool: Pool;
let dropSchema: () => Promise<void>;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

/** A different vector for each text, so a test can tell which text a vector is of. */
function vectorOf(text: string): number[] {
  const vector = new Array<number>(384).fill(0);
  vector[0] = 1;
  for (let place = 0; place < text.length; place += 1) {
    vector[1 + place] = text.charCodeAt(place);
  }
  return vector;
}

/** Keeps the texts of each call. `beforeAnswer` may refuse by giving `false`. */
function fakeEmbedder(beforeAnswer: (call: number) => Promise<boolean> | boolean = () => true) {
  const calls: string[][] = [];
  const embedder: Embedder = {
    async embed(texts, as) {
      expect(as).toBe('passage');
      calls.push(texts);
      if (!(await beforeAnswer(calls.length))) return undefined;
      return texts.map(vectorOf);
    },
  };
  return { embedder, calls };
}

async function storedVectors() {
  const { rows } = await pool.query(
    `select text, text_vector::text as "textVector", words_vector::text as "wordsVector"
     from memories order by id`,
  );
  return rows;
}

function stored(text: string): string {
  return JSON.stringify(vectorOf(text));
}

async function insertMemories(count: number): Promise<string[]> {
  const texts: string[] = [];
  for (let number = 1; number <= count; number += 1) {
    texts.push(`Memory ${number}`);
    await insertTestMemory(pool, { text: `Memory ${number}` });
  }
  return texts;
}

databaseTest('embeds the text, and the search words where there are any', async () => {
  await insertTestMemory(pool, { text: 'Grows okra', searchWords: 'garden vegetable' });
  await insertTestMemory(pool, { text: 'Plays chess' });
  const { embedder, calls } = fakeEmbedder();
  await embedMissing(pool, embedder);
  expect(calls).toEqual([['Grows okra', 'garden vegetable', 'Plays chess']]);
  expect(await storedVectors()).toEqual([
    {
      text: 'Grows okra',
      textVector: stored('Grows okra'),
      wordsVector: stored('garden vegetable'),
    },
    { text: 'Plays chess', textVector: stored('Plays chess'), wordsVector: null },
  ]);
});

databaseTest('leaves replaced memories and vectors that are there', async () => {
  await insertTestMemory(pool, { text: 'Old one', replacedAt: new Date('2027-01-16T00:00:00Z') });
  await insertTestMemory(pool, {
    text: 'Made one',
    searchWords: 'words',
    textVector: vectorOf('kept'),
  });
  const { embedder, calls } = fakeEmbedder();
  await embedMissing(pool, embedder);
  expect(calls).toEqual([['words']]);
  expect(await storedVectors()).toEqual([
    { text: 'Old one', textVector: null, wordsVector: null },
    { text: 'Made one', textVector: stored('kept'), wordsVector: stored('words') },
  ]);
});

databaseTest('takes the oldest first, at most 4 texts at a time', async () => {
  await insertTestMemory(pool, { text: 'New', createdAt: new Date('2027-01-20T00:00:00Z') });
  for (const day of [14, 11, 13, 12]) {
    await insertTestMemory(pool, {
      text: `Day ${day}`,
      createdAt: new Date(`2027-01-${day}T00:00:00Z`),
    });
  }
  const { embedder, calls } = fakeEmbedder();
  await embedMissing(pool, embedder);
  expect(calls).toEqual([['Day 11', 'Day 12', 'Day 13', 'Day 14'], ['New']]);
});

databaseTest('reaches the row behind 33 that have no search words', async () => {
  const texts = await insertMemories(33);
  await insertTestMemory(pool, { text: 'Ordinary', searchWords: 'usual' });
  const { embedder, calls } = fakeEmbedder();
  await embedMissing(pool, embedder);
  expect(calls.flat()).toEqual([...texts, 'Ordinary', 'usual']);
  expect(Math.max(...calls.map((call) => call.length))).toBe(4);
});

databaseTest('stops at the first answer that is missing, and goes on later', async () => {
  const texts = await insertMemories(10);
  const down = fakeEmbedder((call) => call < 2);
  await embedMissing(pool, down.embedder);
  expect(down.calls).toHaveLength(2);
  const filled = (await storedVectors()).filter(({ textVector }) => textVector !== null);
  expect(filled).toHaveLength(4);

  const up = fakeEmbedder();
  await embedMissing(pool, up.embedder);
  expect(up.calls.flat()).toEqual(texts.slice(4));
});

databaseTest('stops when the answer has another number of vectors', async () => {
  await insertMemories(1);
  let calls = 0;
  await embedMissing(pool, {
    async embed() {
      calls += 1;
      return [];
    },
  });
  expect(calls).toBe(1);
  expect(await storedVectors()).toEqual([
    { text: 'Memory 1', textVector: null, wordsVector: null },
  ]);
});

databaseTest('writes each vector once when it runs twice at once', async () => {
  const texts = await insertMemories(6);
  await pool.query(`create table writes (id bigint);
    create function count_write() returns trigger language plpgsql as
      'begin insert into writes values (new.id); return new; end';
    create trigger count_write after update on memories for each row execute function count_write()`);
  // Both have read the same rows before either writes.
  let waiting = 0;
  let release = () => {};
  const bothAsked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { embedder } = fakeEmbedder(async () => {
    waiting += 1;
    if (waiting === 2) release();
    await bothAsked;
    return true;
  });
  await Promise.all([embedMissing(pool, embedder), embedMissing(pool, embedder)]);
  const { rows } = await pool.query(
    'select count(*)::int as all, count(distinct id)::int as rows from writes',
  );
  expect(rows).toEqual([{ all: 6, rows: 6 }]);
  expect((await storedVectors()).map(({ textVector }) => textVector)).toEqual(texts.map(stored));
});

databaseTest('writes no stale vector beside a delete, a replace and a change', async () => {
  const deleted = await insertTestMemory(pool, { text: 'Deleted' });
  const replaced = await insertTestMemory(pool, { text: 'Replaced' });
  const changed = await insertTestMemory(pool, { text: 'Changed', searchWords: 'before' });
  const { embedder, calls } = fakeEmbedder(async (call) => {
    if (call > 1) return true;
    await pool.query('delete from memories where id = $1', [deleted]);
    await pool.query('update memories set replaced_at = created_at where id = $1', [replaced]);
    await pool.query(`update memories set search_words = 'after' where id = $1`, [changed]);
    return true;
  });
  await embedMissing(pool, embedder);
  expect(calls).toEqual([['Deleted', 'Replaced', 'Changed', 'before'], ['after']]);
  expect(await storedVectors()).toEqual([
    { text: 'Replaced', textVector: null, wordsVector: null },
    { text: 'Changed', textVector: stored('Changed'), wordsVector: stored('after') },
  ]);
});

databaseTest('holds no database connection while the model works', async () => {
  await insertMemories(1);
  let busyConnections: number | undefined;
  const { embedder } = fakeEmbedder(() => {
    busyConnections = pool.totalCount - pool.idleCount;
    return true;
  });
  await embedMissing(pool, embedder);
  expect(busyConnections).toBe(0);
});

databaseTest(
  'gives every row its vector from a model that needs 150 ms a text',
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'vectors-'));
    const socketPath = join(folder, 'socket');
    const server = createServer((connection) => {
      connection.once('data', (data) => {
        const { id, texts } = JSON.parse(String(data));
        const answer = `${JSON.stringify({ id, vectors: texts.map(vectorOf) })}\n`;
        setTimeout(() => connection.end(answer), 150 * texts.length);
      });
    }).listen(socketPath);
    await once(server, 'listening');
    // 32 texts together would take longer than the wait.
    const texts = await insertMemories(32);
    const client = createMeaningClient({ socketPath, waitMilliseconds: MEANING_WAIT_MILLISECONDS });
    await embedMissing(pool, client);
    server.close();
    await rm(folder, { recursive: true });
    expect((await storedVectors()).map(({ textVector }) => textVector)).toEqual(texts.map(stored));
  },
  20_000,
);
