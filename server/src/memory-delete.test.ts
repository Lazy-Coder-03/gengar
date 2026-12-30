import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { NewMemory, Origin, ReplaceInside } from './memory.ts';
import {
  ChatMemoriesChangedError,
  ChatMemoriesUnconfirmedError,
  type ConfirmedMemories,
} from './memory-delete.ts';
import { checkNewMemory } from './memory-origin.ts';
import { createOwnerChanges } from './memory-owner.ts';
import { createMemorySaving } from './memory-save.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { createMemoryUndo } from './memory-undo.ts';
import { applyMigrations } from './migrate.ts';
import { ChatBusyError, ChatNotFoundError, createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const LATER = new Date('2027-02-03T09:00:00Z');
const TEXT = 'Raises marigolds beside the gate';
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

type Said = { origin: Origin; chatId: string; messageId: string };

/** A chat with a message of the owner that says it, and the reply that runs. */
async function say(text = 'I raise marigolds beside the gate.'): Promise<Said> {
  const chatId = await store.createChat();
  const { userMessageId, replyId, newSessionId } = await store.startReply({
    chatId,
    text,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  const origin = { chatId, replyId, sessionId: newSessionId ?? '' };
  return { origin, chatId, messageId: userMessageId };
}

async function endReply({ origin }: Said): Promise<void> {
  await store.finishReply({ replyId: origin.replyId, status: 'done' });
}

/** A chat whose reply has ended, so that it can be deleted. */
async function sayAndEnd(): Promise<Said> {
  const said = await say();
  await endReply(said);
  return said;
}

/** A memory with a source in each of these chats. */
async function memoryFrom(
  chats: Said[],
  members: Parameters<typeof insertTestMemory>[1] = {},
): Promise<string> {
  const id = await insertTestMemory(pool, members);
  for (const said of chats) await addSource(id, said);
  return id;
}

async function addSource(memoryId: string, { chatId, messageId, origin }: Said): Promise<void> {
  await pool.query(
    `insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
     values ($1, $2, $3, $4, $5)`,
    [memoryId, chatId, origin.sessionId, messageId, NOW],
  );
}

async function addEvent(memoryId: string, action: string): Promise<void> {
  await pool.query('insert into memory_events (memory_id, action, at) values ($1, $2, $3)', [
    memoryId,
    action,
    NOW,
  ]);
}

async function addLink(lowerId: string, higherId: string): Promise<void> {
  await pool.query('insert into memory_links values ($1, $2)', [lowerId, higherId]);
}

function confirm(deletedMemoryIds: string[], keptMemoryIds: string[] = []): ConfirmedMemories {
  return { deletedMemoryIds, keptMemoryIds, now: LATER };
}

async function listedIds(chatId: string) {
  const { deleted, staying } = await store.readChatMemories(chatId);
  return { deleted: deleted.map(({ id }) => id), staying: staying.map(({ id }) => id) };
}

async function readMemoryTables() {
  const memories = await pool.query('select * from memories order by id');
  const sources = await pool.query('select * from memory_sources order by memory_id, message_id');
  const events = await pool.query('select * from memory_events order by id');
  const links = await pool.query('select * from memory_links order by memory_id, linked_memory_id');
  const given = await pool.query('select * from session_memories order by session_id, memory_id');
  return {
    memories: memories.rows,
    sources: sources.rows,
    events: events.rows,
    links: links.rows,
    given: given.rows,
  };
}

async function readEverything() {
  const chats = await pool.query('select * from chats order by id');
  const messages = await pool.query('select * from messages order by id');
  const sessions = await pool.query('select * from chat_sessions order by session_id');
  return {
    ...(await readMemoryTables()),
    chats: chats.rows,
    messages: messages.rows,
    sessions: sessions.rows,
  };
}

async function memoryIds(): Promise<string[]> {
  const { rows } = await pool.query('select id from memories order by id');
  return rows.map(({ id }) => id);
}

databaseTest('the list has the memories that came up only in this chat', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const at = (day: string) => ({ createdAt: new Date(`2027-01-${day}T09:00:00Z`) });
  const older = await memoryFrom([here], at('10'));
  const newer = await memoryFrom([here], { ...at('20'), text: 'Sows okra', kind: 'plan' });
  const pinned = await memoryFrom([here], { ...at('05'), isPinned: true });
  const olderInBoth = await memoryFrom([here, elsewhere], at('11'));
  const newerInBoth = await memoryFrom([elsewhere, here], at('12'));
  const pinnedInBoth = await memoryFrom([here, elsewhere], { ...at('01'), isPinned: true });
  await memoryFrom([elsewhere]);
  await insertTestMemory(pool);

  expect(await listedIds(here.chatId)).toEqual({
    deleted: [pinned, newer, older],
    staying: [pinnedInBoth, newerInBoth, olderInBoth],
  });
  expect((await store.readChatMemories(here.chatId)).deleted[1]).toEqual({
    id: newer,
    text: 'Sows okra',
    kind: 'plan',
    isPinned: false,
    isReplaced: false,
    ...at('20'),
  });
  expect(await store.readChatMemories('999')).toEqual({ deleted: [], staying: [] });
});

databaseTest('a memory from a fact and a kept one stay, also when repeated here', async () => {
  const here = await sayAndEnd();
  const repeated = await memoryFrom([here]);
  await addEvent(repeated, 'created');
  await addEvent(repeated, 'repeated');
  const fromFact = await memoryFrom([here]);
  await addEvent(fromFact, 'from_fact');
  const kept = await memoryFrom([here]);
  await addEvent(kept, 'created');
  await addEvent(kept, 'kept');
  expect(await listedIds(here.chatId)).toEqual({ deleted: [repeated], staying: [kept, fromFact] });

  await store.deleteChat(here.chatId, confirm([repeated]));
  expect(await memoryIds()).toEqual([fromFact, kept]);
});

databaseTest('a replaced memory is listed only without its replacement', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const replacedBy = (id: string | null) => ({ replacedAt: NOW, replacedBy: id });
  const newest = await memoryFrom([here]);
  const middle = await memoryFrom([here], replacedBy(newest));
  await memoryFrom([here], replacedBy(middle));
  const replacementElsewhere = await memoryFrom([elsewhere]);
  const listed = await memoryFrom([here], replacedBy(replacementElsewhere));
  await memoryFrom([here], replacedBy(listed));
  const replacementInBoth = await memoryFrom([here, elsewhere]);
  const besideBoth = await memoryFrom([here], replacedBy(replacementInBoth));
  const replacementGone = await memoryFrom([here], replacedBy(null));
  // Named beside its replacement, because it does not come from this chat alone.
  const fact = await memoryFrom([here], replacedBy(newest));
  await addEvent(fact, 'from_fact');

  expect(await listedIds(here.chatId)).toEqual({
    deleted: [fact, replacementGone, besideBoth, listed, newest],
    staying: [replacementInBoth],
  });
  const { deleted } = await store.readChatMemories(here.chatId);
  expect(deleted.map(({ isReplaced }) => isReplaced)).toEqual([true, true, true, true, false]);
});

databaseTest('staying names a replaced memory that no other one there replaced', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const replacedBy = (id: string) => ({ replacedAt: NOW, replacedBy: id });
  const going = await memoryFrom([here]);
  const behindGoing = await memoryFrom([here, elsewhere], replacedBy(going));
  await memoryFrom([here, elsewhere], replacedBy(behindGoing));
  const replacementElsewhere = await memoryFrom([elsewhere]);
  const replacedElsewhere = await memoryFrom([here, elsewhere], replacedBy(replacementElsewhere));
  const factReplacedElsewhere = await memoryFrom([here], replacedBy(replacementElsewhere));
  await addEvent(factReplacedElsewhere, 'from_fact');
  const current = await memoryFrom([here, elsewhere]);
  const behindCurrent = await memoryFrom([here, elsewhere], replacedBy(current));
  await memoryFrom([here, elsewhere], replacedBy(behindCurrent));
  // This chat replaced it, and it stands for the one behind it.
  const onlyElsewhere = await memoryFrom([elsewhere], replacedBy(going));
  await memoryFrom([here, elsewhere], replacedBy(onlyElsewhere));

  expect(await listedIds(here.chatId)).toEqual({
    deleted: [going],
    staying: [onlyElsewhere, current, factReplacedElsewhere, replacedElsewhere, behindGoing],
  });
  const { staying } = await store.readChatMemories(here.chatId);
  expect(staying.map(({ isReplaced }) => isReplaced)).toEqual([true, false, true, true, true]);
  const before = await memoryIds();
  await store.deleteChat(here.chatId, confirm([going]));
  expect(await memoryIds()).toEqual(before.filter((id) => id !== going));
});

/** The sentence for each memory that stays. */
async function reasons(chatId: string): Promise<Record<string, string>> {
  const { staying } = await store.readChatMemories(chatId);
  return Object.fromEntries(staying.map(({ id, reason }) => [id, reason]));
}

databaseTest('stays because it also came up in another chat', async () => {
  const here = await sayAndEnd();
  const inBoth = await memoryFrom([here, await sayAndEnd()]);
  const keptInBoth = await memoryFrom([here, await sayAndEnd()]);
  await addEvent(keptInBoth, 'from_fact');
  await addEvent(keptInBoth, 'kept');
  const reason = 'It also came up in another chat.';
  expect(await reasons(here.chatId)).toEqual({ [inBoth]: reason, [keptInBoth]: reason });
});

databaseTest('stays because it was kept when another chat was deleted', async () => {
  const first = await sayAndEnd();
  const kept = await memoryFrom([first]);
  const keptFact = await memoryFrom([first]);
  await addEvent(keptFact, 'from_fact');
  await store.deleteChat(first.chatId, confirm([], [kept]));
  await addEvent(keptFact, 'kept');
  const here = await sayAndEnd();
  await addSource(kept, here);
  await addSource(keptFact, here);
  const reason = 'You kept it when another chat was deleted.';
  expect(await reasons(here.chatId)).toEqual({ [kept]: reason, [keptFact]: reason });
});

databaseTest('stays because it was a lasting fact', async () => {
  const here = await sayAndEnd();
  const fact = await memoryFrom([here]);
  await addEvent(fact, 'from_fact');
  expect(await reasons(here.chatId)).toEqual({ [fact]: 'It was one of your lasting facts.' });
});

databaseTest('stays in the history: one of another chat that this chat replaced', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const replacedBy = (id: string) => ({ replacedAt: NOW, replacedBy: id });
  const going = await memoryFrom([here]);
  const behindGoing = await memoryFrom([here], replacedBy(going));
  const older = await memoryFrom([elsewhere], replacedBy(going));
  const olderStill = await memoryFrom([elsewhere], replacedBy(behindGoing));
  const keptOlder = await memoryFrom([elsewhere], replacedBy(going));
  await addEvent(keptOlder, 'kept');
  // Behind one that is named, and behind one that stays.
  await memoryFrom([elsewhere], replacedBy(older));
  const staying = await memoryFrom([here, elsewhere]);
  await memoryFrom([elsewhere], replacedBy(staying));

  const reason = 'An older version from another chat. It stays in the history.';
  const expected = {
    [older]: reason,
    [olderStill]: reason,
    [keptOlder]: 'You kept it when another chat was deleted.',
    [staying]: 'It also came up in another chat.',
  };
  expect(await reasons(here.chatId)).toEqual(expected);
  const lists = await store.readChatMemories(here.chatId);
  expect(lists.deleted.map(({ id }) => id)).toEqual([going]);
  await expect(store.deleteChat(here.chatId, confirm([]))).rejects.toMatchObject({
    memories: lists,
  });
  const before = await memoryIds();
  await store.deleteChat(here.chatId, confirm([going]));
  expect(await memoryIds()).toEqual(before.filter((id) => ![going, behindGoing].includes(id)));
});

databaseTest('a delete that is not confirmed exactly changes nothing', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const first = await memoryFrom([here]);
  const second = await memoryFrom([here]);
  const staying = await memoryFrom([here, elsewhere]);
  const foreign = await memoryFrom([elsewhere]);
  await addLink(first, second);
  const before = await readEverything();
  const lists = await store.readChatMemories(here.chatId);

  const unconfirmed = await store.deleteChat(here.chatId).catch((error) => error);
  expect(unconfirmed).toBeInstanceOf(ChatMemoriesUnconfirmedError);
  expect(unconfirmed.count).toBe(2);
  expect(await readEverything()).toEqual(before);

  const wrong = {
    'names none': confirm([]),
    'one fewer': confirm([first]),
    'one fewer, kept': confirm([], [second]),
    'one more that stays': confirm([first, second, staying]),
    'one more that stays, kept': confirm([first, second], [staying]),
    'one of another chat': confirm([first, second, foreign]),
    'one of another chat in place of one': confirm([first, foreign]),
    'one that does not exist': confirm([first, second], ['999']),
    'one twice in place of the other': confirm([first, first]),
    'one twice': confirm([first, second, second]),
    'one both deleted and kept': confirm([first, second], [second]),
    'one deleted and kept in place of the other': confirm([first], [first]),
  };
  for (const [name, confirmed] of Object.entries(wrong)) {
    const changed = await store.deleteChat(here.chatId, confirmed).catch((error) => error);
    expect(changed, name).toBeInstanceOf(ChatMemoriesChangedError);
    expect(changed.memories, name).toEqual(lists);
    expect(await readEverything(), name).toEqual(before);
  }

  await store.deleteChat(here.chatId, confirm([second], [first]));
  expect(await memoryIds()).toEqual([first, staying, foreign]);
});

databaseTest(
  'a pin that the owner was not shown refuses the delete of that memory only',
  async () => {
    const here = await sayAndEnd();
    const pinned = await memoryFrom([here]);
    const other = await memoryFrom([here]);
    await pool.query('update memories set is_pinned = true where id = $1', [pinned]);
    const before = await readEverything();
    for (const confirmed of [
      confirm([pinned, other]),
      { ...confirm([pinned], [other]), pinnedMemoryIds: [other] },
    ]) {
      const deleting = store.deleteChat(here.chatId, confirmed);
      await expect(deleting).rejects.toBeInstanceOf(ChatMemoriesChangedError);
      expect(await readEverything()).toEqual(before);
    }
    // A kept memory loses nothing, and one that is no longer pinned is as good as shown.
    await store.deleteChat(here.chatId, {
      ...confirm([other], [pinned]),
      pinnedMemoryIds: [other],
    });
    expect(await memoryIds()).toEqual([pinned]);
  },
);

databaseTest('a list that changed after it was shown is not confirmed', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const moved = await memoryFrom([here]);
  const other = await memoryFrom([here]);
  await addSource(moved, elsewhere);
  await expect(store.deleteChat(here.chatId, confirm([moved, other]))).rejects.toMatchObject({
    memories: { deleted: [{ id: other }], staying: [{ id: moved }] },
  });
  const added = await memoryFrom([here]);
  await expect(store.deleteChat(here.chatId, confirm([other]))).rejects.toMatchObject({
    memories: { deleted: [{ id: added }, { id: other }], staying: [{ id: moved }] },
  });
  expect(await memoryIds()).toEqual([moved, other, added]);
});

databaseTest('a confirmed delete takes each row of its memories and no other', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const vector = [1, ...new Array<number>(383).fill(0)];
  const unrelated = await memoryFrom([elsewhere]);
  const going = await memoryFrom([here], { textVector: vector, wordsVector: vector });
  const behind = await memoryFrom([here], { replacedAt: NOW, replacedBy: going });
  const farBehind = await memoryFrom([here], { replacedAt: NOW, replacedBy: behind });
  for (const id of [unrelated, going, behind, farBehind]) await addEvent(id, 'created');
  const linked = await memoryFrom([elsewhere]);
  await addLink(unrelated, going);
  await addLink(going, linked);
  await addLink(unrelated, linked);
  await pool.query(
    `insert into session_memories (session_id, memory_id, reply_id)
     values ($1, $5, $2), ($3, $5, $4)`,
    [
      here.origin.sessionId,
      here.origin.replyId,
      elsewhere.origin.sessionId,
      elsewhere.origin.replyId,
      going,
    ],
  );
  const before = await readMemoryTables();

  await store.deleteChat(here.chatId, confirm([going]));
  const staysHere = ({ memory_id: id }: { memory_id: string }) => [unrelated, linked].includes(id);
  expect(await readMemoryTables()).toEqual({
    memories: before.memories.filter(({ id }) => [unrelated, linked].includes(id)),
    sources: before.sources.filter(staysHere),
    events: before.events.filter(staysHere),
    links: [{ memory_id: unrelated, linked_memory_id: linked }],
    // The other session holds the memory until it is told that it is gone.
    given: [
      {
        session_id: elsewhere.origin.sessionId,
        memory_id: going,
        reply_id: elsewhere.origin.replyId,
      },
    ],
  });
  await expect(store.deleteChat(here.chatId)).rejects.toThrow(ChatNotFoundError);
});

databaseTest('kept memories stay as they were, without a source', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const replacement = await memoryFrom([elsewhere]);
  const current = await memoryFrom([here], { isPinned: true, useCount: 3 });
  const behindCurrent = await memoryFrom([here], { replacedAt: NOW, replacedBy: current });
  const replaced = await memoryFrom([here], { replacedAt: NOW, replacedBy: replacement });
  const going = await memoryFrom([here]);
  await addLink(current, going);
  await addLink(current, replaced);
  const before = await readMemoryTables();

  await store.deleteChat(here.chatId, confirm([going], [current, replaced]));
  const after = await readMemoryTables();
  expect(after.memories).toEqual(before.memories.filter(({ id }) => id !== going));
  expect(after.sources).toEqual(before.sources.filter(({ memory_id: id }) => id === replacement));
  expect(after.links).toEqual([{ memory_id: current, linked_memory_id: replaced }]);
  const events = after.events.map(({ memory_id: id, action, at }) => ({ id, action, at }));
  // The one behind a kept memory was not named, so it is not deleted either.
  expect(events.toSorted((one, other) => Number(one.id) - Number(other.id))).toEqual(
    [current, behindCurrent, replaced].map((id) => ({ id, action: 'kept', at: LATER })),
  );

  // Repeated in a later chat, a kept memory does not go with that one.
  const later = await sayAndEnd();
  await addSource(current, later);
  await store.deleteChat(later.chatId);
  expect((await readMemoryTables()).memories).toEqual(after.memories);
});

databaseTest('staying memories lose only the sources in this chat', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const staying = await memoryFrom([here, elsewhere]);
  await addEvent(staying, 'created');
  const before = await readMemoryTables();
  // Nothing would be deleted, so nothing has to be confirmed.
  await store.deleteChat(here.chatId);
  expect(await readMemoryTables()).toEqual({
    ...before,
    sources: before.sources.filter(({ chat_id: chatId }) => chatId === elsewhere.chatId),
  });
  expect(await listedIds(elsewhere.chatId)).toEqual({ deleted: [staying], staying: [] });
});

databaseTest('replaced elsewhere: the row goes and its replacement is current', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const replacement = await memoryFrom([elsewhere]);
  const replaced = await memoryFrom([here], { replacedAt: NOW, replacedBy: replacement });
  expect((await store.readChatMemories(here.chatId)).deleted).toMatchObject([
    { id: replaced, isReplaced: true },
  ]);
  await store.deleteChat(here.chatId, confirm([replaced]));
  expect((await readMemoryTables()).memories).toMatchObject([
    { id: replacement, replaced_at: null },
  ]);
});

databaseTest('replaced elsewhere: a row from another chat stays replaced', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const going = await memoryFrom([here]);
  const alsoElsewhere = await memoryFrom([here, elsewhere], { replacedAt: NOW, replacedBy: going });
  const behindIt = await insertTestMemory(pool, { replacedAt: NOW, replacedBy: alsoElsewhere });
  await addEvent(behindIt, 'from_fact');
  await store.deleteChat(here.chatId, confirm([going]));
  const { memories, sources } = await readMemoryTables();
  expect(memories).toMatchObject([
    { id: alsoElsewhere, replaced_at: NOW, replaced_by: null },
    { id: behindIt, replaced_at: NOW, replaced_by: alsoElsewhere },
  ]);
  expect(sources).toMatchObject([{ memory_id: alsoElsewhere, chat_id: elsewhere.chatId }]);
});

databaseTest('the history of a deleted memory goes with it, whatever it came from', async () => {
  const first = await sayAndEnd();
  const kept = await memoryFrom([first]);
  await store.deleteChat(first.chatId, confirm([], [kept]));
  const here = await sayAndEnd();
  const going = await memoryFrom([here]);
  const replace = (id: string, by: string) =>
    pool.query('update memories set replaced_at = $2, replaced_by = $3 where id = $1', [
      id,
      NOW,
      by,
    ]);
  await replace(kept, going);
  const fact = await insertTestMemory(pool, { replacedAt: NOW, replacedBy: kept });
  await addEvent(fact, 'from_fact');
  const otherFact = await insertTestMemory(pool, { replacedAt: NOW, replacedBy: going });
  await addEvent(otherFact, 'from_fact');
  const currentFact = await insertTestMemory(pool);
  await addEvent(currentFact, 'from_fact');
  // Behind a fact as well, one that came only from this chat is not named.
  await memoryFrom([here], { replacedAt: NOW, replacedBy: otherFact });
  const listed = [otherFact, fact, going, kept];
  expect(await listedIds(here.chatId)).toEqual({ deleted: listed, staying: [] });

  await store.deleteChat(here.chatId, confirm(listed));
  const { memories, events } = await readMemoryTables();
  expect(memories).toMatchObject([{ id: currentFact, replaced_at: null }]);
  expect(events).toMatchObject([{ memory_id: currentFact }]);
});

databaseTest('a fact that an unrelated memory replaced is named before it goes', async () => {
  const here = await sayAndEnd();
  const weather = await memoryFrom([here], { text: 'Asked about the weather' });
  const fact = await insertTestMemory(pool, {
    text: 'Allergic to walnuts',
    replacedAt: NOW,
    replacedBy: weather,
  });
  await addEvent(fact, 'from_fact');
  const before = await readEverything();
  await expect(store.deleteChat(here.chatId, confirm([weather]))).rejects.toMatchObject({
    memories: {
      deleted: [
        { id: fact, text: 'Allergic to walnuts', isReplaced: true },
        { id: weather, isReplaced: false },
      ],
    },
  });
  expect(await readEverything()).toEqual(before);

  await store.deleteChat(here.chatId, confirm([weather], [fact]));
  const { memories, events } = await readMemoryTables();
  expect(memories).toMatchObject([{ id: fact, replaced_at: NOW, replaced_by: null }]);
  expect(events).toMatchObject([
    { memory_id: fact, action: 'from_fact' },
    { memory_id: fact, action: 'kept', at: LATER },
  ]);
});

databaseTest.each(['from_fact', 'kept'])(
  'a replaced memory with the event %s goes with the last of its two chats',
  async (event) => {
    const prepare = async () => {
      const repeating = await sayAndEnd();
      const replacing = await sayAndEnd();
      const replacement = await memoryFrom([replacing]);
      const replaced = await memoryFrom([repeating], { replacedAt: NOW, replacedBy: replacement });
      await addEvent(replaced, event);
      return { repeating, replacing, replacement, replaced };
    };

    const one = await prepare();
    await store.deleteChat(one.replacing.chatId, confirm([one.replacement]));
    expect(await listedIds(one.repeating.chatId)).toEqual({ deleted: [one.replaced], staying: [] });
    await store.deleteChat(one.repeating.chatId, confirm([one.replaced]));
    expect(await memoryIds()).toEqual([]);

    const other = await prepare();
    expect(await listedIds(other.repeating.chatId)).toEqual({
      deleted: [],
      staying: [other.replaced],
    });
    await store.deleteChat(other.repeating.chatId);
    const both = [other.replaced, other.replacement];
    expect(await listedIds(other.replacing.chatId)).toEqual({ deleted: both, staying: [] });
    await store.deleteChat(other.replacing.chatId, confirm(both));
    expect(await memoryIds()).toEqual([]);
  },
);

/** The newest first. The two facts are named, and what is behind each from this chat alone is not. */
async function chainWithFacts(here: Said) {
  const newest = await memoryFrom([here]);
  const behindNewest = await memoryFrom([here], { replacedAt: NOW, replacedBy: newest });
  const fact = await insertTestMemory(pool, { replacedAt: NOW, replacedBy: behindNewest });
  await addEvent(fact, 'from_fact');
  const behindFact = await memoryFrom([here], { replacedAt: NOW, replacedBy: fact });
  const oldFact = await insertTestMemory(pool, { replacedAt: NOW, replacedBy: behindFact });
  await addEvent(oldFact, 'from_fact');
  const behindOldFact = await memoryFrom([here], { replacedAt: NOW, replacedBy: oldFact });
  return { newest, behindNewest, fact, behindFact, oldFact, behindOldFact };
}

async function keptEventIds(): Promise<string[]> {
  const { rows } = await pool.query(
    "select memory_id from memory_events where action = 'kept' order by memory_id",
  );
  return rows.map(({ memory_id: id }) => id);
}

/** Corrects the memory as the owner does, and returns the id of the new version. */
async function correct(id: string, text: string): Promise<string> {
  const embedder = { embed: async () => undefined };
  const outcome = await createOwnerChanges({ pool, embedder }).correct(id, text, NOW);
  if ('refused' in outcome) throw new Error(outcome.sentence);
  return outcome.id;
}

const marks = [
  ['kept', 'You kept it when another chat was deleted.'],
  ['from_fact', 'It was one of your lasting facts.'],
] as const;

databaseTest.each(marks)(
  'a memory marked %s stays after one correction and after two',
  async (mark, reason) => {
    for (const texts of [['Likes green tea'], ['Likes mint tea', 'Likes iced tea']]) {
      const first = await insertTestMemory(pool, { text: `Likes tea, ${texts.length}` });
      await addEvent(first, mark);
      let newest = first;
      for (const text of texts) newest = await correct(newest, text);
      const here = await sayAndEnd();
      await addSource(newest, here);

      const { deleted, staying } = await store.readChatMemories(here.chatId);
      expect(deleted).toEqual([]);
      expect(staying).toMatchObject([{ id: newest, text: texts.at(-1), reason }]);
      expect(staying).toHaveLength(1);
      const before = await memoryIds();
      await store.deleteChat(here.chatId, confirm(deleted.map(({ id }) => id)));
      expect(await memoryIds()).toEqual(before);
    }
  },
);

databaseTest.each(marks)(
  'a memory marked %s that a chat replaced is asked about, corrected or not',
  async (mark) => {
    for (const isCorrected of [false, true]) {
      const here = await sayAndEnd();
      const text = `Likes tea, ${isCorrected}`;
      const marked = await insertTestMemory(pool, { text });
      await addEvent(marked, mark);
      const versions = [marked];
      if (isCorrected) versions.unshift(await correct(marked, 'Likes green tea'));
      const replacement = await memoryFrom([here]);
      await pool.query(
        "insert into memory_events (memory_id, action, other_memory_ids, at) values ($1, 'created', $2, $3)",
        [replacement, [versions[0]], NOW],
      );
      await pool.query('update memories set replaced_at = $3, replaced_by = $2 where id = $1', [
        versions[0],
        replacement,
        NOW,
      ]);
      // The mark does not go over to what a chat put in its place.
      const lists = await listedIds(here.chatId);
      expect(lists).toEqual({ deleted: [replacement, ...versions], staying: [] });
      await store.deleteChat(here.chatId, confirm([replacement], versions));
      expect(await memoryIds()).toEqual(expect.arrayContaining(versions));
      expect(await memoryIds()).not.toContain(replacement);
      await pool.query('truncate memories cascade');
    }
  },
);

databaseTest.each(marks)(
  'a corrected memory that took the place of one marked %s is asked about',
  async (mark) => {
    const here = await sayAndEnd();
    const marked = await insertTestMemory(pool, { text: 'Likes tea' });
    await addEvent(marked, mark);
    const wrong = await memoryFrom([here], { text: 'Drinks tee' });
    // It is a correction, but not of the marked one.
    const corrected = await correct(wrong, 'Drinks tea');
    await pool.query(
      "insert into memory_events (memory_id, action, other_memory_ids, at) values ($1, 'replaced', $2, $3)",
      [corrected, [marked], NOW],
    );
    await pool.query('update memories set replaced_at = $3, replaced_by = $2 where id = $1', [
      marked,
      corrected,
      NOW,
    ]);
    const { deleted, staying } = await listedIds(here.chatId);
    expect(deleted.toSorted()).toEqual([marked, corrected].toSorted());
    expect(staying).toEqual([]);
  },
);

databaseTest('corrections that form a circle do not hold up the list', async () => {
  const here = await sayAndEnd();
  const one = await memoryFrom([here], { replacedAt: NOW });
  const other = await memoryFrom([here], { replacedAt: NOW, replacedBy: one });
  await pool.query('update memories set replaced_by = $2 where id = $1', [one, other]);
  await addEvent(one, 'kept');
  await pool.query(
    `insert into memory_events (memory_id, action, other_memory_ids, at)
     values ($1, 'corrected', array[$2::bigint], $3), ($2, 'corrected', array[$1::bigint], $3)`,
    [one, other, NOW],
  );
  const { deleted, staying } = await listedIds(here.chatId);
  expect(deleted).toEqual([]);
  expect(staying.length).toBeGreaterThan(0);
});

databaseTest('a chain with keep, delete and keep loses only the middle', async () => {
  const here = await sayAndEnd();
  const { newest, behindNewest, fact, oldFact, behindOldFact } = await chainWithFacts(here);
  expect(await listedIds(here.chatId)).toEqual({ deleted: [oldFact, fact, newest], staying: [] });
  const before = await readMemoryTables();

  await store.deleteChat(here.chatId, confirm([fact], [newest, oldFact]));
  const left = [newest, behindNewest, oldFact, behindOldFact];
  expect(await memoryIds()).toEqual(left);
  const unchanged = before.memories.filter(({ id }) => left.includes(id));
  expect((await readMemoryTables()).memories).toEqual(
    unchanged.map((row) => (row.id === oldFact ? { ...row, replaced_by: null } : row)),
  );
  expect(await keptEventIds()).toEqual(left);
});

databaseTest('a chain with delete, keep and delete keeps only the middle', async () => {
  const here = await sayAndEnd();
  const { newest, fact, behindFact, oldFact } = await chainWithFacts(here);
  await store.deleteChat(here.chatId, confirm([newest, oldFact], [fact]));
  expect((await readMemoryTables()).memories).toMatchObject([
    { id: fact, replaced_at: NOW, replaced_by: null },
    { id: behindFact, replaced_at: NOW, replaced_by: fact },
  ]);
  expect(await keptEventIds()).toEqual([fact, behindFact]);
});

databaseTest('replacements that form a circle do not hold up the delete', async () => {
  const here = await sayAndEnd();
  const circle = async (secondChats: Said[]) => {
    const first = await memoryFrom([here], { replacedAt: NOW });
    const second = await memoryFrom(secondChats, { replacedAt: NOW, replacedBy: first });
    await pool.query('update memories set replaced_by = $2 where id = $1', [first, second]);
    return [first, second];
  };
  const [fromHere, inBoth] = await circle([here, await sayAndEnd()]);
  await circle([here]);
  const alone = await memoryFrom([here], { replacedAt: NOW });
  await pool.query('update memories set replaced_by = id where id = $1', [alone]);

  const { deleted } = await listedIds(here.chatId);
  expect(deleted).toHaveLength(3);
  expect(deleted).toEqual(expect.arrayContaining([alone, fromHere]));
  await expect(store.deleteChat(here.chatId)).rejects.toMatchObject({ count: 3 });
  await store.deleteChat(here.chatId, confirm(deleted));
  expect(await memoryIds()).toEqual([inBoth]);
});

// One walk for each row would take more than a minute, with the server standing still.
databaseTest('a chain of 2,000 replaced memories is one pass', { timeout: 20_000 }, async () => {
  const here = await sayAndEnd();
  const newest = await memoryFrom([here]);
  await pool.query(
    `insert into memories (text, kind, subjects, search_words, created_at, replaced_at, replaced_by)
     select 'Version', 'plan', '{}', '', $2, $2, $1::bigint + number - 1
     from generate_series(1, 2000) as number`,
    [newest, NOW],
  );
  await pool.query(
    `insert into memory_sources
     select id, $2, 'session', $3, $4 from memories where id > $1`,
    [newest, here.chatId, here.messageId, NOW],
  );
  expect(await listedIds(here.chatId)).toEqual({ deleted: [newest], staying: [] });
  await store.deleteChat(here.chatId, confirm([newest]));
  expect(await memoryIds()).toEqual([]);
});

/** Fails the given query of its transaction, counted from 1. */
function poolFailingAtQuery(failingQuery: number): Pool {
  async function connect() {
    const client = await pool.connect();
    let queryCount = 0;
    return new Proxy(client, {
      get(original, name) {
        if (name === 'query') {
          return (...parameters: unknown[]) => {
            queryCount += 1;
            if (queryCount === failingQuery) return Promise.reject(new Error('Planned'));
            return Reflect.apply(original.query, original, parameters);
          };
        }
        const value = Reflect.get(original, name);
        return typeof value === 'function' ? value.bind(original) : value;
      },
    });
  }
  return { connect } as unknown as Pool;
}

databaseTest('one transaction: a fault at any query leaves chat and memories whole', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const going = await memoryFrom([here]);
  const kept = await memoryFrom([here]);
  await memoryFrom([here], { replacedAt: NOW, replacedBy: going });
  await memoryFrom([here, elsewhere]);
  await addLink(going, kept);
  const before = await readEverything();

  let failingQuery = 0;
  let failure: Error | undefined;
  do {
    failingQuery += 1;
    failure = await createStore(poolFailingAtQuery(failingQuery))
      .deleteChat(here.chatId, confirm([going], [kept]))
      .then(
        () => undefined,
        (error) => error,
      );
    if (failure !== undefined) {
      expect(failure.message).toBe('Planned');
      expect(await readEverything(), `query ${failingQuery}`).toEqual(before);
    }
  } while (failure !== undefined);
  // `begin`, `commit` and the writes in between, each of which failed once.
  expect(failingQuery).toBeGreaterThan(10);
  expect(await readEverything()).not.toEqual(before);
});

databaseTest('to archive or to clear a chat changes no memory', async () => {
  const here = await sayAndEnd();
  const memoryId = await memoryFrom([here]);
  await addEvent(memoryId, 'created');
  const before = await readMemoryTables();
  await store.archiveChat(here.chatId, NOW);
  await store.unarchiveChat(here.chatId);
  await store.clearChat(here.chatId);
  expect(await readMemoryTables()).toEqual(before);
  expect(await listedIds(here.chatId)).toEqual({ deleted: [memoryId], staying: [] });
});

databaseTest('a chat without memories is deleted with and without an empty answer', async () => {
  const other = await memoryFrom([await sayAndEnd()]);
  const first = await sayAndEnd();
  const second = await sayAndEnd();
  await store.deleteChat(first.chatId);
  await store.deleteChat(second.chatId, confirm([]));
  expect(await store.listChats()).toHaveLength(1);
  expect(await memoryIds()).toEqual([other]);
});

/** The type of the lock that each waiting query of this test's schema waits for. */
async function waitingFor(): Promise<string[]> {
  const { rows } = await pool.query(
    `select activity.wait_event as event from pg_stat_activity as activity
     where activity.wait_event_type = 'Lock' and exists (
       select from pg_locks
       where pg_locks.pid = activity.pid and relation = 'messages'::regclass)`,
  );
  return rows.map(({ event }) => event);
}

/** Runs the work in a transaction of the test, which ends when the work has. */
async function holding(work: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await work(client);
  } finally {
    // Closing the connection lets go of the locks, also when an expectation failed.
    client.release(true);
  }
}

/** Starts the delete and holds it at its last statement, with all its locks and writes done. */
async function besideDelete(
  chatId: string,
  confirmed: ConfirmedMemories | undefined,
  work: () => Promise<void>,
): Promise<void> {
  let deleting: Promise<void> | undefined;
  await holding(async (client) => {
    await client.query('lock table explanations in share mode');
    deleting = store.deleteChat(chatId, confirmed);
    deleting.catch(() => {});
    await expect.poll(waitingFor).toEqual(['relation']);
    await work();
  });
  await deleting;
}

databaseTest('crossing locks: every row is locked by ascending id', async () => {
  const here = await sayAndEnd();
  const elsewhere = await sayAndEnd();
  const linkedBefore = await memoryFrom([elsewhere]);
  const replacedBefore = await memoryFrom([elsewhere], { replacedAt: NOW });
  const going = await memoryFrom([here]);
  const staying = await memoryFrom([here, elsewhere]);
  const linkedAfter = await memoryFrom([elsewhere]);
  const farBehind = await insertTestMemory(pool, { replacedAt: NOW, replacedBy: replacedBefore });
  const linkedToHistory = await memoryFrom([elsewhere]);
  const unrelated = await memoryFrom([elsewhere]);
  await pool.query('update memories set replaced_by = $2 where id = $1', [replacedBefore, going]);
  await addLink(linkedBefore, going);
  await addLink(going, linkedAfter);
  await addLink(farBehind, linkedToHistory);
  const freeIds = async () => {
    const { rows } = await pool.query('select id from memories order by id for update skip locked');
    return rows.map(({ id }) => id);
  };

  let deleting: Promise<void> | undefined;
  await holding(async (client) => {
    await client.query('lock table explanations in share mode');
    await holding(async (lowest) => {
      await lowest.query('select from memories where id = $1 for update', [linkedBefore]);
      deleting = store.deleteChat(here.chatId, confirm([going]));
      deleting.catch(() => {});
      await expect.poll(waitingFor).toEqual(['transactionid']);
      expect(await freeIds()).toEqual([
        replacedBefore,
        going,
        staying,
        linkedAfter,
        farBehind,
        linkedToHistory,
        unrelated,
      ]);
    });
    await expect.poll(waitingFor).toEqual(['relation']);
    expect(await freeIds()).toEqual([unrelated]);
  });
  await deleting;
});

databaseTest('crossing locks: two deletes over crossing links, 50 times', MANY_ROUNDS, async () => {
  for (let round = 0; round < 50; round += 1) {
    const one = await sayAndEnd();
    const other = await sayAndEnd();
    const first = await memoryFrom([one]);
    const second = await memoryFrom([other]);
    const third = await memoryFrom([other]);
    const fourth = await memoryFrom([one]);
    await addLink(first, second);
    await addLink(third, fourth);
    await addLink(first, third);
    await addLink(second, fourth);
    // The history of each chat is linked to the memories of the other one.
    const behindFourth = await insertTestMemory(pool, { replacedAt: NOW, replacedBy: fourth });
    const behindSecond = await insertTestMemory(pool, { replacedAt: NOW, replacedBy: second });
    await addLink(third, behindFourth);
    await addLink(first, behindSecond);
    await Promise.all([
      store.deleteChat(one.chatId, confirm([first, fourth, behindFourth])),
      store.deleteChat(other.chatId, confirm([second, third, behindSecond])),
    ]);
    expect(await memoryIds()).toEqual([]);
  }
});

databaseTest(
  "crossing locks: beside a save's locks on a replaced row, 50 times",
  MANY_ROUNDS,
  async () => {
    for (let round = 0; round < 50; round += 1) {
      const here = await sayAndEnd();
      const replaced = await insertTestMemory(pool, { replacedAt: NOW });
      const between = await memoryFrom([here], { replacedAt: NOW });
      const going = await memoryFrom([here]);
      const replacedBy = 'update memories set replaced_by = $2 where id = $1';
      await pool.query(replacedBy, [replaced, between]);
      await pool.query(replacedBy, [between, going]);
      const lock = 'select from memories where id = $1 for no key update';
      let deleting: Promise<void> | undefined;
      await holding(async (client) => {
        await client.query(lock, [replaced]);
        deleting = store.deleteChat(here.chatId, confirm([going, replaced]));
        deleting.catch(() => {});
        await expect.poll(waitingFor, { interval: 5 }).toEqual(['transactionid']);
        // The delete waits for the lower id first, so the higher one is still free.
        await client.query(`${lock} nowait`, [going]);
      });
      await deleting;
      expect(await memoryIds()).toEqual([]);
    }
  },
);

databaseTest('two chats deleted at once do not leave a memory to each other', async () => {
  const one = await sayAndEnd();
  const other = await sayAndEnd();
  const inBoth = await memoryFrom([one, other]);
  let second: Promise<unknown> | undefined;
  await besideDelete(one.chatId, undefined, async () => {
    second = store.deleteChat(other.chatId).catch((error) => error);
    await expect.poll(waitingFor).toHaveLength(2);
  });
  expect(await second).toMatchObject({ count: 1 });
  expect(await listedIds(other.chatId)).toEqual({ deleted: [inBoth], staying: [] });
});

databaseTest('a row that joins the history while the delete waits is asked about', async () => {
  const here = await sayAndEnd();
  const going = await memoryFrom([here]);
  const behind = await memoryFrom([here], { replacedAt: NOW, replacedBy: going });
  const joining = await insertTestMemory(pool, { replacedAt: NOW });
  await addEvent(joining, 'from_fact');
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select from memories where id = $1 for update', [behind]);
    const deleting = store.deleteChat(here.chatId, confirm([going]));
    deleting.catch(() => {});
    await expect.poll(waitingFor).toEqual(['transactionid']);
    await client.query('update memories set replaced_by = $2 where id = $1', [joining, behind]);
    await client.query('commit');
    await expect(deleting).rejects.toBeInstanceOf(ChatMemoriesChangedError);
  } finally {
    client.release(true);
  }
  expect(await listedIds(here.chatId)).toEqual({ deleted: [joining, going], staying: [] });
  await store.deleteChat(here.chatId, confirm([joining, going]));
  expect(await memoryIds()).toEqual([]);
});

function newMemory(members: Partial<NewMemory> = {}): NewMemory {
  return {
    text: TEXT,
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: 'I raise marigolds beside the gate',
    ...members,
  };
}

function savingWith(replaceInside: ReplaceInside = async () => undefined) {
  return createMemorySaving({
    pool,
    check: checkNewMemory,
    embedder: { embed: async () => undefined },
    replaceInside,
  });
}

async function saveIn(said: Said, members: Partial<NewMemory> = {}) {
  const outcome = await savingWith().save(newMemory(members), said.origin, NOW);
  if ('refused' in outcome) throw new Error(outcome.sentence);
  return outcome;
}

/** The memories that no chat holds any more, though nobody kept them. */
async function memoriesWithoutSource(): Promise<string[]> {
  const { rows } = await pool.query(
    'select id from memories where id not in (select memory_id from memory_sources)',
  );
  return rows.map(({ id }) => id);
}

databaseTest('beside a save elsewhere that came first', async () => {
  const here = await say();
  const { memory } = await saveIn(here);
  await endReply(here);
  const elsewhere = await say();
  let saving: ReturnType<typeof saveIn> | undefined;
  let deleting: Promise<unknown> | undefined;
  await holding(async (client) => {
    // The save has locked the memory and added its source when it comes to its event.
    await client.query('lock table memory_events in share mode');
    saving = saveIn(elsewhere);
    saving.catch(() => {});
    await expect.poll(waitingFor).toEqual(['relation']);
    deleting = store.deleteChat(here.chatId, confirm([memory.id])).catch((error) => error);
    await expect.poll(waitingFor).toHaveLength(2);
  });
  expect(await saving).toMatchObject({ isRepeat: true, memory: { id: memory.id } });
  expect(await deleting).toBeInstanceOf(ChatMemoriesChangedError);
  expect(await listedIds(here.chatId)).toEqual({ deleted: [], staying: [memory.id] });

  await store.deleteChat(here.chatId, confirm([]));
  expect((await readMemoryTables()).sources).toMatchObject([
    { memory_id: memory.id, chat_id: elsewhere.chatId },
  ]);
});

databaseTest('beside a save elsewhere that came second', async () => {
  const here = await say();
  const { memory } = await saveIn(here);
  await endReply(here);
  const elsewhere = await say();
  let saving: ReturnType<typeof saveIn> | undefined;
  await besideDelete(here.chatId, confirm([memory.id]), async () => {
    saving = saveIn(elsewhere);
    saving.catch(() => {});
    await expect.poll(waitingFor).toHaveLength(2);
  });
  const saved = await saving;
  expect(saved?.isRepeat).toBe(false);
  expect(await memoryIds()).toEqual([saved?.memory.id]);
  expect(await memoriesWithoutSource()).toEqual([]);
});

databaseTest('beside a save in the same chat that came first', async () => {
  const here = await say();
  const old = await memoryFrom([await sayAndEnd()], { text: 'Raises beetroot' });
  let deleting: Promise<unknown> | undefined;
  const replaceInside: ReplaceInside = async () => {
    deleting = store.deleteChat(here.chatId).catch((error) => error);
    await expect.poll(waitingFor).toEqual(['transactionid']);
    return undefined;
  };
  const input = newMemory({ replaces: [old] });
  const saved = await savingWith(replaceInside).save(input, here.origin, NOW);
  expect(saved).toMatchObject({ isRepeat: false });
  expect(await deleting).toBeInstanceOf(ChatBusyError);

  await endReply(here);
  await expect(store.deleteChat(here.chatId)).rejects.toMatchObject({ count: 1 });
  const { deleted } = await listedIds(here.chatId);
  await store.deleteChat(here.chatId, confirm(deleted));
  expect(await memoryIds()).toEqual([old]);
});

databaseTest('beside a save in the same chat that came second', async () => {
  const here = await sayAndEnd();
  let saving: ReturnType<ReturnType<typeof savingWith>['save']> | undefined;
  await besideDelete(here.chatId, undefined, async () => {
    saving = savingWith().save(newMemory(), here.origin, NOW);
    saving.catch(() => {});
    await expect.poll(waitingFor).toHaveLength(2);
  });
  expect(await saving).toMatchObject({ refused: 'no_source' });
  expect(await memoryIds()).toEqual([]);
});

/** The chats that have records of saves, one entry for each record. */
async function chatsWithRecords(): Promise<string[]> {
  const { rows } = await pool.query('select chat_id from memory_saves order by id');
  return rows.map(({ chat_id: chatId }) => chatId);
}

const markReplaced: ReplaceInside = async (client, replacementId, replaces, now) => {
  await client.query(
    'update memories set replaced_at = $3, replaced_by = $1 where id = any($2::bigint[])',
    [replacementId, replaces, now],
  );
  return undefined;
};

databaseTest('a deleted chat takes its save records, and no others', async () => {
  const here = await say();
  const elsewhere = await say();
  const { memory: going } = await saveIn(here);
  await saveIn(here, { text: 'Raises beetroot' });
  const input = newMemory({ text: 'Raises roses beside the gate', replaces: [going.id] });
  expect(await savingWith(markReplaced).save(input, elsewhere.origin, NOW)).toMatchObject({
    isRepeat: false,
  });
  await endReply(here);
  expect(await chatsWithRecords()).toEqual([here.chatId, here.chatId, elsewhere.chatId]);

  const { deleted } = await listedIds(here.chatId);
  await store.deleteChat(here.chatId, confirm(deleted));
  expect(await memoryIds()).not.toContain(going.id);
  // The other chat's record still names the memory that is gone.
  const { rows } = await pool.query('select chat_id, replaced_ids from memory_saves');
  expect(rows).toEqual([{ chat_id: elsewhere.chatId, replaced_ids: [going.id] }]);
});

databaseTest('a deleted chat takes its save records without a body, after a repeat', async () => {
  const elsewhere = await say();
  const { memory } = await saveIn(elsewhere);
  const here = await say();
  expect(await saveIn(here)).toMatchObject({ isRepeat: true, memory: { id: memory.id } });
  await endReply(here);
  expect(await chatsWithRecords()).toEqual([elsewhere.chatId, here.chatId]);
  await store.deleteChat(here.chatId);
  expect(await chatsWithRecords()).toEqual([elsewhere.chatId]);
  expect(await memoryIds()).toEqual([memory.id]);
});

databaseTest('a deleted chat takes its save records without a body, after an undo', async () => {
  const here = await say();
  const { memory } = await saveIn(here);
  await endReply(here);
  const { rows } = await pool.query('select id from memory_saves');
  expect(await createMemoryUndo({ pool }).undo(memory.id, rows[0].id, LATER)).toBeUndefined();
  expect(await chatsWithRecords()).toEqual([here.chatId]);
  await store.deleteChat(here.chatId);
  expect(await chatsWithRecords()).toEqual([]);
  expect(await store.readChat(here.chatId)).toBeUndefined();
});

/** Deletes the chat as a page does that shows the new list each time it changed. */
async function deleteUntilGone(chatId: string, shown: string[]): Promise<void> {
  let deletedIds = shown;
  let pinnedMemoryIds: string[] = [];
  for (;;) {
    try {
      return await store.deleteChat(chatId, { ...confirm(deletedIds), pinnedMemoryIds });
    } catch (error) {
      if (!(error instanceof ChatMemoriesChangedError)) throw error;
      const { deleted } = error.memories;
      deletedIds = deleted.map(({ id }) => id);
      pinnedMemoryIds = deleted.filter(({ isPinned }) => isPinned).map(({ id }) => id);
    }
  }
}

databaseTest('beside saves here and elsewhere, 50 times', MANY_ROUNDS, async () => {
  const saving = savingWith();
  for (let round = 0; round < 50; round += 1) {
    const here = await say();
    const marigolds = (await saveIn(here, { text: `Raises marigolds ${round}` })).memory.id;
    const beetroot = (await saveIn(here, { text: `Raises beetroot ${round}` })).memory.id;
    const linkingChat = await say();
    const repeatingChat = await say();
    const [inside, linking, repeated] = await Promise.all([
      saving.save(newMemory({ text: `Beside the gate ${round}` }), here.origin, NOW),
      saving.save(
        newMemory({ text: `Marigolds and beetroot ${round}`, links: [beetroot, marigolds] }),
        linkingChat.origin,
        NOW,
      ),
      saveIn(repeatingChat, { text: `Raises beetroot ${round}` }),
      endReply(here).then(() => deleteUntilGone(here.chatId, [marigolds, beetroot])),
    ]);
    if ('refused' in inside) expect(inside.refused).toBe('no_source');
    if ('refused' in linking) expect(linking.refused).toBe('unknown_memory');
    const left = await memoryIds();
    expect(left).toContain(repeated.memory.id);
    expect(left).not.toContain(marigolds);
    if (!('refused' in inside)) expect(left).not.toContain(inside.memory.id);
    expect(await memoriesWithoutSource()).toEqual([]);
  }
});
