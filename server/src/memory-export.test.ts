import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import type { Credit } from './credit.ts';
import type { Explanations } from './explanations.ts';
import type { NewMemory, Origin } from './memory.ts';
import { createMemories } from './memory-changes.ts';
import { createMemoryExport } from './memory-export.ts';
import { checkNewMemory } from './memory-origin.ts';
import { createOwnerChanges } from './memory-owner.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import type { Replies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

/** What was taken of the files of an export, and what happens when one is taken. */
const files = vi.hoisted(() => ({ taken: [] as string[], onTake: (_count: number) => {} }));
vi.mock('./memory-export-files.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('./memory-export-files.ts')>();
  return {
    ...original,
    *exportFiles(...input: Parameters<typeof original.exportFiles>) {
      for (const file of original.exportFiles(...input)) {
        files.taken.push(file.name);
        files.onTake(files.taken.length);
        yield file;
      }
    },
  };
});

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const ORIGIN = 'https://gengar.example.com';
// Half past midnight on 2 February in India, and still 1 February in most other places.
const NOW = new Date('2027-02-01T19:00:00Z');
const SAVED = new Date('2027-01-20T09:00:00Z');
const MESSAGE = 'I grow beans behind the old mill.';
const EXPORT_MILLISECONDS = 20_000;

// Beside other work the inserts of a test can take long.
vi.setConfig({ testTimeout: 90_000 });

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
let memories: ReturnType<typeof createMemories>;
let memoryExport: ReturnType<typeof createMemoryExport>;
const apps: FastifyInstance[] = [];

beforeEach(async () => {
  files.taken = [];
  files.onTake = () => {};
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  const embedder = { embed: async () => undefined };
  memories = createMemories({ pool, check: checkNewMemory, embedder });
  memoryExport = createMemoryExport({ pool, origin: ORIGIN });
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (url === undefined) return;
  await dropSchema();
});

const running = () => new AbortController().signal;

/** A chat of its own with the message of the owner, and the reply that runs. */
async function openChat(title?: string): Promise<Origin> {
  const chatId = await store.createChat();
  await pool.query('update chats set title = $2 where id = $1', [chatId, title]);
  const { replyId, newSessionId } = await store.startReply({
    chatId,
    text: MESSAGE,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  return { chatId, replyId, sessionId: newSessionId ?? '' };
}

/** Saves as the agent does. Returns the id of the memory. */
async function remember(
  origin: Origin,
  text: string,
  members: Partial<NewMemory> = {},
  now = SAVED,
): Promise<string> {
  const input: NewMemory = {
    text,
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: MESSAGE,
    ...members,
  };
  const saved = await memories.save(input, origin, now);
  if ('refused' in saved) throw new Error(saved.sentence);
  return saved.memory.id;
}

/** The files of a zip by their names, found from the directory at its end. */
function readZip(zip: Buffer): Record<string, string> {
  const end = zip.length - 22;
  const read: Record<string, string> = {};
  let place = zip.readUInt32LE(end + 16);
  while (place < end) {
    const nameLength = zip.readUInt16LE(place + 28);
    const name = zip.toString('utf8', place + 46, place + 46 + nameLength);
    const start = zip.readUInt32LE(place + 42) + 30 + nameLength;
    const packed = zip.subarray(start, start + zip.readUInt32LE(place + 20));
    read[name] = inflateRawSync(packed).toString('utf8');
    place += 46 + nameLength;
  }
  return read;
}

async function exported(withReplaced = false, usedExport = memoryExport) {
  const made = await usedExport.make(withReplaced, NOW, running());
  if ('refused' in made) throw new Error(made.sentence);
  return readZip(made.zip);
}

/** The export on a connection that calls `afterStatement` once a statement has its answer. */
function exportWithStatements(
  afterStatement: (statement: string, client: PoolClient) => Promise<unknown>,
) {
  const connect = async () => {
    const client = await pool.connect();
    const originalRelease = client.release.bind(client);
    const originalQuery = client.query;
    const query = client.query.bind(client) as (...values: unknown[]) => Promise<unknown>;
    const queryAndCall = async (...values: unknown[]) => {
      const result = await query(...values);
      await afterStatement(String(values[0]), { query } as PoolClient);
      return result;
    };
    // The pool gives the same connection out again.
    const release = (...values: Parameters<PoolClient['release']>) => {
      Object.assign(client, { query: originalQuery, release: originalRelease });
      originalRelease(...values);
    };
    return Object.assign(client, { query: queryAndCall, release });
  };
  return createMemoryExport({ pool: { connect } as unknown as Pool, origin: ORIGIN });
}

/** Calls `afterSelect` once each `select` has its answer. */
function exportWithSelects(afterSelect: (count: number) => Promise<unknown>) {
  let count = 0;
  return exportWithStatements(async (statement) => {
    if (!statement.startsWith('select')) return;
    count += 1;
    await afterSelect(count);
  });
}

/** For tests of the size alone, whose large reads can take long on a busy machine. */
function exportWithoutTimeLimits() {
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(running);
  return exportWithStatements(async (statement, client) => {
    if (statement.includes('statement_timeout')) {
      await client.query('set local statement_timeout = 0');
    }
  });
}

/** An export that stands still after its first read until the test lets it go on. */
function heldExport() {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const held = exportWithSelects(async () => {
    reached.resolve();
    await release.promise;
  });
  return { held, reached: reached.promise, release: () => release.resolve() };
}

async function openRoutes(usedExport = memoryExport) {
  const app = buildApp({ mode: 'development' });
  addChatRoutes(app, {
    store: {} as Store,
    replies: { stopAll: async () => {} } as Replies,
    credit: {} as Credit,
    explanations: { stopAll: async () => {} } as Explanations,
    sessionFiles: { removeLeft: async () => {} },
    whyAgentCannotSend: () => undefined,
    memoryExport: usedExport,
  });
  apps.push(app);
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const requestExport = (signal?: AbortSignal) =>
    fetch(`${address}/api/memories/export`, {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ withReplaced: true }),
      signal,
    });
  return { app, requestExport };
}

databaseTest('without memories the zip holds the index alone', async () => {
  const made = await memoryExport.make(true, NOW, running());
  if ('refused' in made) throw new Error(made.sentence);
  expect(made.name).toBe('gengar-memories-2027-02-02.zip');
  expect(readZip(made.zip)).toEqual({
    'index.md': '# Memories\n\nMade on 2 February 2027. With the memories that were replaced.\n',
  });
});

databaseTest('every current memory stands in the zip with its dates and its chats', async () => {
  const garden = await openChat('The [garden]');
  const untitled = await openChat();
  await remember(garden, 'Plans to paint the shed', {
    kind: 'plan',
    subjects: ['shed', 'paint'],
    endsOn: '2027-03-31',
  });
  // Said again in another chat, and once more there, so that chat has two messages of it.
  await remember(untitled, 'Plans to paint the shed', {}, new Date('2027-01-25T09:00:00Z'));
  await pool.query(
    `insert into memory_sources
     select memory_id, chat_id, session_id, $1, added_at from memory_sources where chat_id = $2`,
    [untitled.replyId, untitled.chatId],
  );
  await insertTestMemory(pool, { text: 'Owns a ladder', isPinned: true, createdAt: SAVED });

  const read = await exported();
  expect(Object.keys(read)).toEqual(['index.md', 'paint.md', 'shed.md', 'no-topic.md']);
  expect(read['shed.md']).toBe(`# shed

## Plans to paint the shed

- Strength: Strong
- Kind: plan
- Learned: 20 January 2027
- Last used: 25 January 2027
- Ends: 31 March 2027
- Pinned: no
- Source: [Chat ${untitled.chatId}](${ORIGIN}/chats/${untitled.chatId})
- Source: [The \\[garden\\]](${ORIGIN}/chats/${garden.chatId})
`);
  expect(read['no-topic.md']).toContain('- Pinned: yes\n- Source: its chat was deleted\n');
});

databaseTest('no run chat', async () => {
  const chat = await openChat('The garden');
  const run = await openChat();
  await remember(chat, 'Plans to paint the shed');
  await remember(run, 'Plans to paint the shed');
  const loop = await pool.query(
    `insert into loops (name, task, when_kind, last_day, next_run_at, made_at)
     values ('Beans', 'Look at the beans', 'self', '2027-03-31', $1, $1) returning id`,
    [NOW],
  );
  await pool.query('update chats set loop_id = $2 where id = $1', [run.chatId, loop.rows[0].id]);

  const text = (await exported())['no-topic.md'] ?? '';
  expect(text.match(/- Source: .*/g)).toEqual([
    `- Source: [The garden](${ORIGIN}/chats/${chat.chatId})`,
  ]);
});

databaseTest('a memory without a source says why, also from an older version', async () => {
  const fact = await insertTestMemory(pool, { text: 'Rows on Sundays' });
  const newerFact = await insertTestMemory(pool, { text: 'Keeps bees' });
  const olderFact = await insertTestMemory(pool, {
    text: 'Keeps a bee',
    replacedAt: SAVED,
    replacedBy: newerFact,
  });
  const keptFact = await insertTestMemory(pool, { text: 'Bakes bread' });
  await pool.query(
    `insert into memory_events (memory_id, action, at)
     values ($1, 'from_fact', $4), ($2, 'from_fact', $4), ($3, 'from_fact', $4), ($3, 'kept', $4)`,
    [fact, olderFact, keptFact, SAVED],
  );
  await insertTestMemory(pool, { text: 'Owns a ladder' });

  const text = (await exported())['no-topic.md'] ?? '';
  const why = Object.fromEntries(
    text
      .split('\n## ')
      .slice(1)
      .map((section) => [section.split('\n')[0], section.match(/- Source: (.*)/)?.[1]]),
  );
  const before = 'it was saved before Gengar kept the chat of each memory';
  expect(why).toEqual({
    'Rows on Sundays': before,
    'Keeps bees': before,
    'Bakes bread': 'its chat was deleted',
    'Owns a ladder': 'its chat was deleted',
  });
});

databaseTest('replaced ones stand in the zip only when asked for, corrected ones too', async () => {
  const chat = await openChat();
  const first = await remember(chat, 'Grows beans');
  const day = (date: number) => new Date(Date.UTC(2027, 0, date, 9));
  const second = await remember(chat, 'Grows peas', { replaces: [first] }, day(22));
  const changes = createOwnerChanges({ pool, embedder: { embed: async () => undefined } });
  expect(await changes.correct(second, 'Grows sweet peas', day(24))).toHaveProperty('id');
  // Its newer version is gone, so it belongs to no current memory.
  await insertTestMemory(pool, { text: 'Grew leeks', replacedAt: SAVED });

  const { 'index.md': indexWithout, 'no-topic.md': without } = await exported(false);
  expect(indexWithout).not.toContain('replaced');
  expect(without).toContain('## Grows sweet peas\n');
  expect(without).not.toMatch(/Grows beans|Grows peas|Grew leeks|Replaced/);

  const { 'index.md': index, 'no-topic.md': withReplaced } = await exported(true);
  expect(index).toContain('With the memories that were replaced.\n');
  expect(withReplaced?.match(/^## .*/gm)).toEqual(['## Grows sweet peas']);
  expect(withReplaced).toMatch(
    `- Replaced:
  - Grows peas (learned 22 January 2027, replaced 24 January 2027)
  - Grows beans (learned 20 January 2027, replaced 22 January 2027)
`,
  );
  expect(withReplaced).not.toContain('Grew leeks');
});

databaseTest('an end day stands only at a plan or a project, as on the page', async () => {
  for (const kind of ['person', 'project', 'preference', 'plan', 'decision'] as const) {
    await insertTestMemory(pool, { kind, endsOn: '2027-03-31' });
  }
  const sections = (await exported())['no-topic.md']?.split('\n## ').slice(1) ?? [];
  const withDay = sections.filter((section) => section.includes('- Ends: 31 March 2027\n'));
  expect(withDay.map((section) => section.match(/- Kind: (.*)/)?.[1]).sort()).toEqual([
    'plan',
    'project',
  ]);
  expect(sections.filter((section) => section.includes('- Ends: no day given\n'))).toHaveLength(3);
});

databaseTest('the day of a memory that replaced another is called Changed', async () => {
  const chat = await openChat();
  const day = (date: number) => new Date(Date.UTC(2027, 0, date, 9));
  const beans = await remember(chat, 'Grows beans');
  await remember(chat, 'Grows peas', { replaces: [beans] }, day(22));
  // Corrected below, and its day stays that of the version before it.
  const hens = await remember(chat, 'Keeps hens');
  const ducks = await remember(chat, 'Keeps ducks', { replaces: [hens] }, day(23));
  const bike = await remember(chat, 'Owns a bike');
  // Known before it took the place of another, so its day is still when it was learned.
  const bread = await remember(chat, 'Bakes bread');
  const cake = await remember(chat, 'Bakes cake');
  expect(await remember(chat, 'Bakes bread', { replaces: [cake] }, day(23))).toBe(bread);
  // Last, since nothing more is saved from the message of a corrected memory.
  const changes = createOwnerChanges({ pool, embedder: { embed: async () => undefined } });
  expect(await changes.correct(ducks, 'Keeps two ducks', day(24))).toHaveProperty('id');
  expect(await changes.correct(bike, 'Owns a red bike', day(24))).toHaveProperty('id');

  for (const withReplaced of [false, true]) {
    const sections = (await exported(withReplaced))['no-topic.md']?.split('\n## ').slice(1) ?? [];
    const days = sections.map((section) => [
      section.split('\n')[0],
      section.match(/^- (Learned|Changed): .*/m)?.[0],
    ]);
    expect(Object.fromEntries(days)).toEqual({
      'Grows peas': '- Changed: 22 January 2027',
      'Keeps two ducks': '- Changed: 23 January 2027',
      'Owns a red bike': '- Learned: 20 January 2027',
      'Bakes bread': '- Learned: 20 January 2027',
    });
  }
});

databaseTest('the strongest stand first, then the newest, then the highest id', async () => {
  const newer = new Date('2027-01-21T09:00:00Z');
  await insertTestMemory(pool, { text: 'Newer', isPinned: true, createdAt: newer });
  await insertTestMemory(pool, { text: 'Newer too', isPinned: true, createdAt: newer });
  await insertTestMemory(pool, { text: 'Older', isPinned: true, createdAt: SAVED });
  await insertTestMemory(pool, { text: 'Weak', createdAt: NOW });
  const read = (await exported())['no-topic.md'];
  expect(read?.match(/(?<=## ).*/g)).toEqual(['Newer too', 'Newer', 'Older', 'Weak']);
});

databaseTest('an end day that cannot be read does not stop the export', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const bad = await insertTestMemory(pool, {
    text: 'Moves one day',
    kind: 'plan',
    endsOn: 'infinity',
  });
  await insertTestMemory(pool, { text: 'Keeps bees' });
  const read = (await exported())['no-topic.md'];
  expect(read?.match(/(?<=## ).*/g)).toEqual(['Keeps bees', 'Moves one day']);
  expect(log.mock.calls).toEqual([[`The strength of memory ${bad} cannot be worked out (Error)`]]);
});

/** Adds many current memories with the same text and topics. */
async function insertMany(count: number, text: string, topics: string[] = []) {
  await pool.query(
    `insert into memories (text, kind, subjects, search_words, created_at)
     select $2, 'person', $3, '', $4 from generate_series(1, $1::int)`,
    [count, text, topics, SAVED],
  );
}

databaseTest('a memory replaced during the read', async () => {
  const replaced = await insertTestMemory(pool, { text: 'Grows beans' });
  // More than are read at a time, so the new version would stand in a later part than the old one.
  await insertMany(600, 'Owns a ladder');
  const changing = exportWithSelects(async (count) => {
    if (count !== 1) return;
    const newer = await insertTestMemory(pool, { text: 'Grows runner beans' });
    await pool.query('update memories set replaced_at = $2, replaced_by = $3 where id = $1', [
      replaced,
      NOW,
      newer,
    ]);
  });
  const during = (await exported(true, changing))['no-topic.md'];
  expect(during?.match(/^## .*beans$/gm)).toEqual(['## Grows beans']);
  expect(during).not.toContain('Replaced');
  expect(during?.match(/^## /gm)).toHaveLength(601);

  const after = (await exported(true))['no-topic.md'];
  expect(after?.match(/^## .*beans$/gm)).toEqual(['## Grows runner beans']);
  expect(after).toContain('  - Grows beans (learned');
});

const FIVE_TOPICS = ['a', 'b', 'c', 'd', 'e'];

databaseTest('too much for one zip', async () => {
  // The inserts of this test are large, and nothing here searches.
  await pool.query('drop index memories_text_search_words_idx, memories_searchable_words_idx');
  const refusal = {
    refused: 'too_much',
    sentence: 'Not exported: the memories do not fit into 10,000 files and 32 MB of text.',
  };
  const unhurried = exportWithoutTimeLimits();
  const make = () => unhurried.make(false, NOW, running());

  // 8 MB of text that Markdown makes five times as long, so only the files show that it is too much.
  await insertMany(5_600, '&'.repeat(300), FIVE_TOPICS);
  expect(await make()).toEqual(refusal);
  expect(files.taken).toEqual(['index.md', 'a.md', 'b.md', 'c.md', 'd.md']);

  // 32 MB before any Markdown: the read ends, and no file is built.
  files.taken = [];
  await pool.query('update memories set text = $1', ['\u{1f330}'.repeat(300)]);
  expect(await make()).toEqual(refusal);
  expect(files.taken).toEqual([]);

  // 10,005 topics.
  await pool.query('delete from memories');
  await pool.query(
    `insert into memories (text, kind, subjects, search_words, created_at)
     select 'Owns a ladder', 'person',
       array(select number || '-' || part from generate_series(1, 5) as part), '', $1
     from generate_series(1, 2001) as number`,
    [SAVED],
  );
  expect(await make()).toEqual(refusal);
  expect(files.taken).toEqual([]);

  await pool.query('delete from memories where id > (select min(id) from memories)');
  expect(await make()).toHaveProperty('zip');
});

databaseTest('the texts of replaced ones count for what is too much', async () => {
  const current = await insertTestMemory(pool, { text: 'Owns a ladder', subjects: FIVE_TOPICS });
  await pool.query('drop index memories_text_search_words_idx, memories_searchable_words_idx');
  await insertMany(5_600, '\u{1f330}'.repeat(300));
  await pool.query('update memories set replaced_at = $2, replaced_by = $1 where id <> $1', [
    current,
    NOW,
  ]);
  const unhurried = exportWithoutTimeLimits();
  expect(await unhurried.make(true, NOW, running())).toMatchObject({ refused: 'too_much' });
  expect(files.taken).toEqual([]);
  expect(await unhurried.make(false, NOW, running())).toHaveProperty('zip');
});

databaseTest('the names of chats count for what is too much', async () => {
  const chat = await openChat('x'.repeat(7 * 1024 * 1024));
  await remember(chat, 'Grows beans', { subjects: FIVE_TOPICS });
  const unhurried = exportWithoutTimeLimits();
  expect(await unhurried.make(false, NOW, running())).toMatchObject({ refused: 'too_much' });
  expect(files.taken).toEqual([]);
});

databaseTest('one export at a time', async () => {
  await insertTestMemory(pool, { subjects: FIVE_TOPICS });
  const { held, reached, release } = heldExport();
  const make = (signal = running()) => held.make(false, NOW, signal);
  const busy = {
    refused: 'busy',
    sentence: 'Not exported: another export is being made. Try again when it is done.',
  };

  const first = make();
  await reached;
  expect(await make()).toEqual(busy);
  // The refused one has not freed the way for a third.
  expect(await make()).toEqual(busy);
  release();
  expect(await first).toHaveProperty('zip');
  expect(await make()).toHaveProperty('zip');
});

databaseTest('an export that fails lets the next one be made', async () => {
  let isDown = true;
  const connect = async () => {
    if (isDown) throw new Error('No database');
    return pool.connect();
  };
  const failing = createMemoryExport({
    pool: { connect } as unknown as Pool,
    origin: ORIGIN,
  });
  await expect(failing.make(false, NOW, running())).rejects.toThrow('No database');
  isDown = false;
  expect(await failing.make(false, NOW, running())).toHaveProperty('zip');
});

databaseTest('an export that takes too long ends its work', async () => {
  await insertTestMemory(pool, { subjects: FIVE_TOPICS });
  const tooLong = {
    refused: 'too_long',
    sentence: 'Not exported: it took longer than 20 seconds.',
  };
  let time = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => time.signal);

  // While the third file is taken.
  files.onTake = (count) => {
    if (count === 3) time.abort();
  };
  expect(await memoryExport.make(false, NOW, running())).toEqual(tooLong);
  expect(files.taken).toEqual(['index.md', 'a.md', 'b.md']);
  expect(timeout.mock.calls).toEqual([[EXPORT_MILLISECONDS]]);

  // During the read, after its first statement.
  files.taken = [];
  time = new AbortController();
  const selects: number[] = [];
  const reading = exportWithSelects(async (count) => {
    selects.push(count);
    time.abort();
  });
  expect(await reading.make(false, NOW, running())).toEqual(tooLong);
  expect(selects).toEqual([1]);
  expect(files.taken).toEqual([]);

  timeout.mockRestore();
  files.onTake = () => {};
  expect(await memoryExport.make(false, NOW, running())).toHaveProperty('zip');
});

databaseTest('a statement that takes too long ends the export', async () => {
  const blocker = await pool.connect();
  await blocker.query('begin; lock table memory_sources in access exclusive mode');
  const late = await memoryExport.make(false, NOW, running()).catch((error) => error);
  await blocker.query('rollback');
  blocker.release();
  expect(late).toMatchObject({ code: '57014' });
  expect(await memoryExport.make(false, NOW, running())).toHaveProperty('zip');
});

databaseTest('an export that is closed', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await insertTestMemory(pool, { subjects: FIVE_TOPICS });

  // While a file is taken: no other is.
  const closed = new AbortController();
  files.onTake = (count) => {
    if (count === 2) closed.abort();
  };
  await expect(memoryExport.make(false, NOW, closed.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(files.taken).toEqual(['index.md', 'a.md']);

  // The page closes its connection while the memories are read.
  files.taken = [];
  files.onTake = () => {};
  const { held, reached, release } = heldExport();
  const ended = Promise.withResolvers<unknown>();
  const watched = {
    make: (...input: Parameters<typeof held.make>) => {
      const making = held.make(...input);
      making.then(ended.resolve, ended.resolve);
      return making;
    },
  };
  const { app, requestExport } = await openRoutes(watched);
  const isClosed = Promise.withResolvers<void>();
  app.server.once('request', (_request, response) => response.once('close', isClosed.resolve));
  const page = new AbortController();
  const answer = requestExport(page.signal);
  answer.catch(() => {});
  await reached;
  page.abort();
  await isClosed.promise;
  release();
  expect(await ended.promise).toMatchObject({ name: 'AbortError' });
  expect(files.taken).toEqual([]);

  expect((await requestExport()).status).toBe(200);
  expect(files.taken).toHaveLength(6);
  // Looked at last, when the answer to the closed request is long over.
  expect(log).not.toHaveBeenCalled();
});

databaseTest('an export leaves no file', async () => {
  await insertTestMemory(pool, { subjects: FIVE_TOPICS });
  const temporaryFolder = await mkdtemp(join(tmpdir(), 'memory-export-'));
  vi.stubEnv('TMPDIR', temporaryFolder);
  expect(tmpdir()).toBe(temporaryFolder);
  const serverFolder = join(import.meta.dirname, '..');
  const filesOfServer = async () => (await readdir(serverFolder, { recursive: true })).sort();

  const before = await filesOfServer();
  expect(await exported(true)).toHaveProperty('a.md');
  expect(await filesOfServer()).toEqual(before);
  expect(await readdir(temporaryFolder)).toEqual([]);
  await rmdir(temporaryFolder);
});

databaseTest('an export counts as no use', async () => {
  const chat = await openChat();
  const first = await remember(chat, 'Grows beans');
  const id = await remember(chat, 'Grows peas', { replaces: [first], suggestPin: true });
  await pool.query('insert into session_memories values ($1, $2, $3)', [
    chat.sessionId,
    id,
    chat.replyId,
  ]);
  const before = await readRowVersions();
  expect(before.memories).toHaveLength(2);
  await exported(true);
  expect(await readRowVersions()).toEqual(before);
});

/** Every row of the tables with the transaction that wrote it, which each write changes. */
async function readRowVersions() {
  const tables = ['memories', 'memory_events', 'memory_sources', 'session_memories', 'chats'];
  const versions: Record<string, unknown[]> = {};
  for (const table of tables) {
    const { rows } = await pool.query(
      `select xmin::text, ctid::text, * from ${table} order by ctid`,
    );
    versions[table] = rows;
  }
  return versions;
}
