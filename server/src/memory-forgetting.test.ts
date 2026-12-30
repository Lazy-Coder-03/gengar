import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { inTransaction } from './database.ts';
import type { NewMemory, Origin } from './memory.ts';
import { ChatMemoriesChangedError, type ConfirmedMemories } from './memory-delete.ts';
import { forgetSourcesOf, isForgotten } from './memory-forgetting.ts';
import { checkNewMemory } from './memory-origin.ts';
import { createMemorySaving } from './memory-save.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const LATER = new Date('2027-02-03T09:00:00Z');
const MESSAGE = 'I keep bees behind the shed.';
const MANY_ROUNDS = { timeout: 60_000 };

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

type Said = { origin: Origin; messageId: string };

/** A chat with a message of the owner, and the reply that runs. */
async function say(): Promise<Said> {
  const chatId = await store.createChat();
  const { userMessageId, replyId, newSessionId } = await store.startReply({
    chatId,
    text: MESSAGE,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  return { origin: { chatId, replyId, sessionId: newSessionId ?? '' }, messageId: userMessageId };
}

async function memoryFrom(said: Said[], text = 'Keeps bees'): Promise<string> {
  const id = await insertTestMemory(pool, { text });
  for (const { origin, messageId } of said) {
    await pool.query('insert into memory_sources values ($1, $2, $3, $4, $5)', [
      id,
      origin.chatId,
      origin.sessionId,
      messageId,
      NOW,
    ]);
  }
  return id;
}

async function forgottenMessages() {
  const { rows } = await pool.query(
    'select message_id as id, forgotten_at as at from forgotten_memory_messages order by message_id',
  );
  return rows;
}

/** As an owner's delete does it: the memory is locked before its messages are forgotten. */
async function forgetAndDelete(client: PoolClient, memoryId: string): Promise<void> {
  await client.query('select from memories where id = $1 for update', [memoryId]);
  await forgetSourcesOf(client, [memoryId], LATER);
  await client.query('delete from memories where id = $1', [memoryId]);
}

/** The keys of the message locks that wait or are held, in the order of the keys. */
async function messageLocks(isGranted: boolean) {
  const { rows } = await pool.query(
    `select objid::bigint as key, mode from pg_locks
     where locktype = 'advisory' and classid = 4313 and granted = $1
       and database = (select oid from pg_database where datname = current_database())
       and objid::bigint in (
         select hashtext(concat(current_schema(), ' ', id))::bigint & 4294967295 from messages
       )
     order by objid::bigint`,
    [isGranted],
  );
  return rows;
}

databaseTest('the source messages of the memories are stored once each', async () => {
  const [first, second, other] = [await say(), await say(), await say()];
  const both = await memoryFrom([first, second]);
  const one = await memoryFrom([second], 'Keeps hens');
  await memoryFrom([other], 'Keeps geese');
  await inTransaction(pool, (client) => forgetSourcesOf(client, [both, one], NOW));
  const expected = [first, second].map(({ messageId }) => ({ id: messageId, at: NOW }));
  expect(await forgottenMessages()).toEqual(expected);

  // The first time stays.
  await inTransaction(pool, (client) => forgetSourcesOf(client, [one], LATER));
  expect(await forgottenMessages()).toEqual(expected);
  const isKnown = (messageId: string) =>
    inTransaction(pool, (client) => isForgotten(client, messageId));
  expect(await isKnown(first.messageId)).toBe(true);
  expect(await isKnown(other.messageId)).toBe(false);
});

databaseTest('a memory without a source forgets nothing', async () => {
  const id = await memoryFrom([]);
  await inTransaction(pool, (client) => forgetSourcesOf(client, [id], NOW));
  expect(await forgottenMessages()).toEqual([]);
});

databaseTest('the message locks are taken in the order of their keys', async () => {
  const said: Said[] = [];
  while (said.length < 6) said.push(await say());
  const id = await memoryFrom(said);
  const { rows } = await pool.query<{ id: string; key: number }>(
    `select id, hashtext(concat(current_schema(), ' ', id)) as key
     from messages where role = 'user' order by key`,
  );
  const middle = rows[3];
  const holder = await pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select pg_advisory_xact_lock_shared(4313, $1)', [middle?.key]);
    const forgetting = inTransaction(pool, (client) => forgetSourcesOf(client, [id], NOW));
    await expect.poll(() => messageLocks(false)).toHaveLength(1);
    const held = (await messageLocks(true)).filter(({ mode }) => mode === 'ExclusiveLock');
    // The database shows a key without its sign.
    const lower = rows.slice(0, 3).map(({ key }) => String(BigInt.asUintN(32, BigInt(key))));
    expect(held.map(({ key }) => key).toSorted()).toEqual(lower.toSorted());
    expect(await forgottenMessages()).toEqual([]);
    await holder.query('commit');
    await forgetting;
  } finally {
    holder.release(true);
  }
  expect(await forgottenMessages()).toHaveLength(6);
});

databaseTest('whoever asks waits for a message that is being forgotten', async () => {
  const said = await say();
  const id = await memoryFrom([said]);
  const forgetting = await pool.connect();
  try {
    await forgetting.query('begin');
    await forgetSourcesOf(forgetting, [id], NOW);
    const asking = inTransaction(pool, (client) => isForgotten(client, said.messageId));
    await expect.poll(() => messageLocks(false)).toMatchObject([{ mode: 'ShareLock' }]);
    await forgetting.query('commit');
    expect(await asking).toBe(true);
  } finally {
    forgetting.release(true);
  }
});

/** How many connections wait for a lock that one of this schema's transactions holds or waits for. */
async function waitingCount(): Promise<number> {
  const { rowCount } = await pool.query(
    `select distinct waiting.pid from pg_locks as waiting join pg_locks as works using (pid)
     where not waiting.granted and works.relation = 'memories'::regclass`,
  );
  return rowCount ?? 0;
}

// Chance alone could let the same one win every round.
const ROUNDS_IN_CERTAIN_ORDER = 8;

/** Starts both, the second once the first waits for the message. So the first one gets it first. */
async function inOrder<First, Second>(
  messageId: string,
  startFirst: () => Promise<First>,
  startSecond: () => Promise<Second>,
): Promise<[First, Second]> {
  const holder = await pool.connect();
  try {
    await holder.query('begin');
    await holder.query(
      "select pg_advisory_xact_lock(4313, hashtext(concat(current_schema(), ' ', $1::bigint)))",
      [messageId],
    );
    const first = startFirst();
    await expect.poll(waitingCount).toBe(1);
    const second = startSecond();
    await expect.poll(waitingCount).toBe(2);
    await holder.query('commit');
    return await Promise.all([first, second]);
  } finally {
    holder.release(true);
  }
}

databaseTest('forgetting and a save at once, 100 rounds', MANY_ROUNDS, async () => {
  const { save } = createMemorySaving({
    pool,
    check: checkNewMemory,
    embedder: { embed: async () => undefined },
    replaceInside: async () => undefined,
  });
  for (let round = 0; round < 100; round += 1) {
    const said = await say();
    const text = `Keeps bees ${round}`;
    const id = await memoryFrom([said], text);
    const input: NewMemory = {
      text: round % 2 === 0 ? text : `Has hives ${round}`,
      kind: 'person',
      subjects: [],
      searchWords: '',
      quote: MESSAGE,
    };
    // A deadlock (40P01) rejects one of these, and so ends the test.
    const startSave = () => save(input, said.origin, LATER);
    const startForgetting = () => inTransaction(pool, (client) => forgetAndDelete(client, id));
    let saved: Awaited<ReturnType<typeof save>>;
    if (round >= ROUNDS_IN_CERTAIN_ORDER) {
      [saved] = await Promise.all([startSave(), startForgetting()]);
    } else if (round % 4 < 2) {
      [saved] = await inOrder(said.messageId, startSave, startForgetting);
      expect(saved).not.toHaveProperty('refused');
    } else {
      [, saved] = await inOrder(said.messageId, startForgetting, startSave);
      expect(saved).toHaveProperty('refused');
    }
    if ('refused' in saved) {
      expect(saved.refused).toBe('forgotten_message');
      const { rows } = await pool.query('select from memory_sources where message_id = $1', [
        said.messageId,
      ]);
      expect(rows).toEqual([]);
    }
    const again = { ...input, text: `Likes honey ${round}` };
    expect(await save(again, said.origin, LATER)).toMatchObject({ refused: 'forgotten_message' });
  }
});

/** Deletes the chat as a page does that shows the new list each time it changed. */
async function deleteUntilGone(chatId: string, shown: string[]): Promise<void> {
  let confirmed: ConfirmedMemories = { deletedMemoryIds: shown, keptMemoryIds: [], now: LATER };
  for (;;) {
    try {
      return await store.deleteChat(chatId, confirmed);
    } catch (error) {
      if (!(error instanceof ChatMemoriesChangedError)) throw error;
      const deletedMemoryIds = error.memories.deleted.map(({ id }) => id);
      confirmed = { ...confirmed, deletedMemoryIds };
    }
  }
}

databaseTest('forgetting and a chat delete at once, 100 rounds', MANY_ROUNDS, async () => {
  for (let round = 0; round < 100; round += 1) {
    const here = await say();
    const elsewhere = await say();
    // In every other round the memory stays when the chat goes.
    const id = await memoryFrom(round % 2 === 0 ? [here] : [here, elsewhere]);
    await store.finishReply({ replyId: here.origin.replyId, status: 'done' });
    await Promise.all([
      deleteUntilGone(here.origin.chatId, round % 2 === 0 ? [id] : []),
      inTransaction(pool, (client) => forgetAndDelete(client, id)),
    ]);
    const { rows } = await pool.query(
      `select from forgotten_memory_messages
       where message_id not in (select id from messages)`,
    );
    expect(rows).toEqual([]);
  }
});
