import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { NewMemory } from './memory.ts';
import { createMemoryParts } from './memory-parts.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { createStore } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const databaseUrl = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(databaseUrl === undefined);

const agentSdk = vi.hoisted(() => ({ isLoaded: false }));
vi.mock('@anthropic-ai/claude-agent-sdk', (importOriginal) => {
  agentSdk.isLoaded = true;
  return importOriginal();
});

type Request = { id: number; as: 'query' | 'passage'; texts: string[] };

let folder: string;
let socketPath: string;
let model: Server | undefined;
/** What the stand-in for the meaning model was asked, the oldest first. */
let requests: Request[];
let pool: Pool;
let dropSchema: (() => Promise<void>) | undefined;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'memory-parts-'));
  socketPath = join(folder, 'model.sock');
  model = undefined;
  requests = [];
  dropSchema = undefined;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  if (databaseUrl === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(databaseUrl));
  await applyMigrations(pool);
});

afterEach(async () => {
  vi.restoreAllMocks();
  model?.close();
  await dropSchema?.();
  await rm(folder, { recursive: true });
});

/** Starts the stand-in. It gives no answer to a request that `answers` returns false for. */
async function startModel(answers: (request: Request) => boolean | Promise<boolean> = () => true) {
  model = createServer((connection) => {
    connection.once('data', async (line) => {
      const request: Request = JSON.parse(line.toString());
      requests.push(request);
      const vectors = request.texts.map(() => Array(384).fill(0.05));
      if (await answers(request))
        connection.end(`${JSON.stringify({ id: request.id, vectors })}\n`);
      else connection.destroy();
    });
  });
  model.listen(socketPath);
  await once(model, 'listening');
}

async function memoriesWithoutVector(): Promise<string[]> {
  const { rows } = await pool.query('select text from memories where text_vector is null');
  return rows.map(({ text }) => text);
}

function askedAs(): string[] {
  return requests.map(({ as }) => as);
}

databaseTest('the Agent SDK is loaded with the tools of the agent and not before', async () => {
  const parts = createMemoryParts(pool);
  await parts.wakeMeaningModel();
  await parts.fillMissingVectors();
  expect(agentSdk.isLoaded).toBe(false);
  await parts.loadAgentTools();
  expect(agentSdk.isLoaded).toBe(true);
});

databaseTest('a memory saved while the model is down gets its vectors after a wake', async () => {
  const { memories, wakeMeaningModel } = createMemoryParts(pool, socketPath);
  const store = createStore(pool);
  const chatId = await store.createChat();
  const text = 'My neighbour Odalys plays the harp';
  const message = { chatId, text, sendId: randomUUID(), model: 'sonnet', effort: 'low' } as const;
  const { replyId } = await store.startReply(message);
  const input: NewMemory = {
    text,
    quote: text,
    kind: 'person',
    subjects: [],
    searchWords: 'music',
  };
  const origin = { chatId, replyId, sessionId: randomUUID() };
  expect(await memories.save(input, origin, new Date())).toMatchObject({
    isRepeat: false,
  });
  await wakeMeaningModel();
  expect(await memoriesWithoutVector()).toEqual([text]);

  await startModel();
  await wakeMeaningModel();
  expect(await memoriesWithoutVector()).toEqual([]);
  expect(requests).toMatchObject([
    { as: 'query', texts: ['hello'] },
    { as: 'passage', texts: [text, 'music'] },
  ]);
});

databaseTest('a wake that the model does not answer fills nothing', async () => {
  await insertTestMemory(pool);
  await startModel(({ as }) => as === 'passage');
  await createMemoryParts(pool, socketPath).wakeMeaningModel();
  expect(askedAs()).toEqual(['query']);
  expect(await memoriesWithoutVector()).toHaveLength(1);
});

databaseTest('one filling runs at a time', async () => {
  await insertTestMemory(pool);
  const release = Promise.withResolvers<boolean>();
  await startModel(({ as }) => (as === 'query' ? true : release.promise));
  const { fillMissingVectors, wakeMeaningModel } = createMemoryParts(pool, socketPath);

  const first = wakeMeaningModel();
  await vi.waitFor(() => expect(askedAs()).toEqual(['query', 'passage']));
  // These end while the first one still waits for the model.
  await wakeMeaningModel();
  await fillMissingVectors();
  expect(askedAs()).toEqual(['query', 'passage', 'query']);

  release.resolve(true);
  await first;
  expect(await memoriesWithoutVector()).toEqual([]);
  expect(askedAs()).toEqual(['query', 'passage', 'query']);
});

databaseTest.each(['the model', 'the database'])(
  'a filling that fails at %s ends quietly, and the next wake tries again',
  async (failing) => {
    const text = 'Odalys plays the harp';
    await insertTestMemory(pool, { text });
    let isDown = failing === 'the model';
    await startModel(({ as }) => as === 'query' || !isDown);
    if (failing === 'the database') {
      vi.spyOn(pool, 'query').mockImplementationOnce(() => Promise.reject(new Error(text)));
    }
    const { wakeMeaningModel } = createMemoryParts(pool, socketPath);

    await wakeMeaningModel();
    expect(await memoriesWithoutVector()).toEqual([text]);
    const logged = vi.mocked(console.error).mock.calls.flat();
    expect(logged).toEqual([
      failing === 'the model'
        ? 'The meaning model gave no usable answer (a close without a whole answer)'
        : 'Not every memory got its vectors (Error)',
    ]);

    isDown = false;
    await wakeMeaningModel();
    expect(await memoriesWithoutVector()).toEqual([]);
  },
);

databaseTest('the reads see what was saved', async () => {
  const id = await insertTestMemory(pool, { text: 'Odalys plays the harp' });
  const { memories, count } = await createMemoryParts(pool).memoryReads.all(new Date());
  expect({ ids: memories.map((memory) => memory.id), count }).toEqual({ ids: [id], count: 1 });
});

databaseTest('a search of the page asks the meaning model once, for the query', async () => {
  const id = await insertTestMemory(pool, {
    text: 'Odalys plays the harp',
    textVector: Array(384).fill(0.05),
  });
  await startModel();
  const { memoryReads } = createMemoryParts(pool, socketPath);
  // It shares no word with the memory, so only the meaning finds it.
  const found = await memoryReads.search('strings', new Date());
  expect(found.map((memory) => memory.id)).toEqual([id]);
  expect(requests).toMatchObject([{ as: 'query', texts: ['strings'] }]);
});

databaseTest('hands out the search', async () => {
  const id = await insertTestMemory(pool, {
    text: 'Odalys plays the harp',
    textVector: Array(384).fill(0.05),
  });
  await startModel();
  // It shares no word with the memory, so the search has the meaning model too.
  const { search } = createMemoryParts(pool, socketPath);
  const found = await search.search({ query: 'strings', limit: 5 });
  expect(found.map((memory) => memory.id)).toEqual([id]);
});

databaseTest('the owner deletes what was saved', async () => {
  const id = await insertTestMemory(pool, { text: 'Odalys plays the harp' });
  const { ownerChanges, memoryReads } = createMemoryParts(pool);
  expect(await ownerChanges.delete(id, 0, new Date())).toBeUndefined();
  expect((await memoryReads.all(new Date())).count).toBe(0);
});

databaseTest('a correction gets its vectors from the meaning model', async () => {
  const id = await insertTestMemory(pool, { text: 'Odalys plays the harp', searchWords: 'music' });
  await startModel();
  const { ownerChanges, memoryReads } = createMemoryParts(pool, socketPath);
  const corrected = await ownerChanges.correct(id, 'Odalys plays the lute', new Date());
  expect(requests).toMatchObject([{ as: 'passage', texts: ['Odalys plays the lute', 'music'] }]);
  expect(await memoriesWithoutVector()).toEqual(['Odalys plays the harp']);
  expect((await memoryReads.all(new Date())).memories).toMatchObject([corrected]);
});
