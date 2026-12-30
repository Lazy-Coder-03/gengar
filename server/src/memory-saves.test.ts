import { randomUUID } from 'node:crypto';
import { Client, type Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { NewMemory, Origin } from './memory.ts';
import { createMemories } from './memory-changes.ts';
import { checkNewMemory } from './memory-origin.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T09:00:00Z');
const LATER = new Date('2027-02-03T09:00:00Z');
const MESSAGE = 'I live where the night train stops.';

// Each test saves several times, which takes longer beside other work.
vi.setConfig({ testTimeout: 20_000 });

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
let memories: ReturnType<typeof createMemories>;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  memories = createMemories({
    pool,
    check: checkNewMemory,
    embedder: { embed: async () => undefined },
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url === undefined) return;
  await dropSchema();
});

/** A chat of its own with the message of the owner, and the reply that runs. */
async function openChat(): Promise<Origin> {
  const chatId = await store.createChat();
  const { replyId, newSessionId } = await store.startReply({
    chatId,
    text: MESSAGE,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  return { chatId, replyId, sessionId: newSessionId ?? '' };
}

type StepEnd = 'done' | 'failed' | 'taken_back' | 'interrupted';

/** Saves in a step, as the agent does. Returns what the read tells of the save whatever comes. */
async function remember(
  origin: Origin,
  text: string,
  members: Partial<NewMemory> = {},
  stepEnd: StepEnd = 'done',
) {
  const { replyId } = origin;
  const callId = `toolu_${randomUUID()}`;
  const input = { text, kind: 'person' as const, subjects: [], searchWords: '', quote: MESSAGE };
  const name = 'mcp__memory__remember';
  const step = await store.startToolCall({ replyId, callId, name, input, textPosition: 0 });
  const { toolCallId } = step;
  const saved = await memories.save({ ...input, ...members }, origin, NOW, callId);
  if ('refused' in saved) throw new Error(saved.sentence);
  // As the tool answers, with a second line after what was left out.
  const answer = `${JSON.stringify({ memory: { id: saved.memory.id, text } })}\nNot everything.`;
  if (stepEnd === 'failed') {
    await store.finishToolCall({ toolCallId, status: 'failed', result: 'The reply was stopped.' });
  } else if (stepEnd !== 'interrupted') {
    await store.finishToolCall({ toolCallId, status: 'done', result: answer });
  }
  if (stepEnd === 'taken_back') {
    await store.finishToolCall({ toolCallId, status: 'taken_back', result: '' });
  }
  const { rows } = await pool.query('select max(id) as id from memory_saves');
  return { id: rows[0].id as string, replyId, toolCallId, memoryId: saved.memory.id, text };
}

type Made = Awaited<ReturnType<typeof remember>>;

/** What the read tells of a new memory that nothing has happened to since. */
const NEW = {
  isRepeat: false,
  leftOut: [],
  replaced: [],
  tookOverPin: false,
  state: 'current',
  replacedByText: null,
  canUndo: true,
  isPinned: false,
  isPinSuggested: false,
};

function replacedOne({ memoryId, text }: Made, members: object = {}) {
  return { id: memoryId, text, wasPinned: false, isCurrent: false, ...members };
}

function read({ chatId }: Origin) {
  return store.readMemorySaves(chatId);
}

async function undo({ memoryId, id }: Made): Promise<void> {
  const refusal = await memories.undo(memoryId, id, LATER);
  if (refusal) throw new Error(refusal.sentence);
}

/** Deletes the chat with every memory that would go with it. */
async function deleteChat({ chatId, replyId }: Origin): Promise<void> {
  await store.finishReply({ replyId, status: 'done' });
  const { deleted } = await store.readChatMemories(chatId);
  const deletedMemoryIds = deleted.map(({ id }) => id);
  const pinnedMemoryIds = deleted.filter(({ isPinned }) => isPinned).map(({ id }) => id);
  const decided = { deletedMemoryIds, keptMemoryIds: [], pinnedMemoryIds };
  await store.deleteChat(chatId, { ...decided, now: LATER });
}

function deleteRow({ memoryId }: Made) {
  return pool.query('delete from memories where id = $1', [memoryId]);
}

databaseTest('new memories, one of them with the pin of one it replaced', async () => {
  const chat = await openChat();
  const plain = await remember(chat, 'Lives in Delhi');
  const pinned = await remember(chat, 'Works in Agra');
  await memories.setPinned(pinned.memoryId, true, NOW);
  const replaces = [plain.memoryId, pinned.memoryId];
  const taking = await remember(chat, 'Lives in Pune', { replaces });
  const suggested = await remember(chat, 'Never flies', { suggestPin: true });
  await remember(await openChat(), 'Is of another chat');

  const replaced = { ...NEW, state: 'replaced', replacedByText: 'Lives in Pune', canUndo: false };
  expect(await read(chat)).toEqual([
    { ...plain, ...replaced },
    { ...pinned, ...replaced, isPinned: true },
    {
      ...taking,
      ...NEW,
      replaced: [replacedOne(pinned, { wasPinned: true }), replacedOne(plain)],
      tookOverPin: true,
      isPinned: true,
    },
    { ...suggested, ...NEW, isPinSuggested: true },
  ]);
  expect(await store.readMemorySaves('999')).toEqual([]);

  // No suggestion waits for a memory that is not current.
  await remember(chat, 'Flies at times', { replaces: [suggested.memoryId] });
  expect((await read(chat))[3]).toMatchObject({ state: 'replaced', isPinSuggested: false });
});

databaseTest('repeats, with and without others that they replaced', async () => {
  const chat = await openChat();
  const first = await remember(chat, 'Lives in Pune');
  const nothing = await remember(chat, 'Lives in Pune', { kind: 'plan' });
  const pinned = await remember(chat, 'Lives in Delhi');
  await memories.setPinned(pinned.memoryId, true, NOW);
  const replacing = await remember(chat, 'Lives in Pune', { replaces: [pinned.memoryId] });
  const saves = await read(chat);
  expect([saves[0], saves[1], saves[3]]).toEqual([
    { ...first, ...NEW, canUndo: false, isPinSuggested: true },
    {
      ...nothing,
      ...NEW,
      isRepeat: true,
      leftOut: ['kind'],
      canUndo: false,
      isPinSuggested: true,
    },
    // A known memory gets a suggestion, and no pin.
    {
      ...replacing,
      ...NEW,
      isRepeat: true,
      replaced: [replacedOne(pinned, { wasPinned: true })],
      isPinSuggested: true,
    },
  ]);
});

databaseTest('undone saves, and an old memory that was replaced again', async () => {
  const chat = await openChat();
  const delhi = await remember(chat, 'Lives in Delhi');
  const pune = await remember(chat, 'Lives in Pune', { replaces: [delhi.memoryId] });
  await undo(pune);
  const undone = { ...pune, ...NEW, state: 'undone', canUndo: false };
  const isCurrent = { ...undone, replaced: [replacedOne(delhi, { isCurrent: true })] };
  expect((await read(chat))[1]).toEqual(isCurrent);

  const agra = await remember(chat, 'Lives in Agra');
  const repeat = await remember(chat, 'Lives in Agra', { replaces: [delhi.memoryId] });
  expect((await read(chat))[1]).toEqual({ ...undone, replaced: [replacedOne(delhi)] });
  await undo(repeat);
  const saves = await read(chat);
  expect(saves[1]).toEqual(isCurrent);
  expect(saves[2]).toEqual({ ...agra, ...NEW });
  // The memory of an undone repeat is still there.
  expect(saves[3]).toEqual({
    ...repeat,
    ...NEW,
    isRepeat: true,
    replaced: [replacedOne(delhi, { isCurrent: true })],
    state: 'undone',
    canUndo: false,
  });
});

databaseTest('memories that are gone, on either side of a save', async () => {
  const chat = await openChat();
  const elsewhere = await openChat();
  const delhi = await remember(elsewhere, 'Lives in Delhi');
  const pune = await remember(chat, 'Lives in Pune', { replaces: [delhi.memoryId] });
  const tea = await remember(chat, 'Drinks tea');
  const coffee = await remember(elsewhere, 'Drinks coffee', { replaces: [tea.memoryId] });
  const replaced = { ...tea, ...NEW, state: 'replaced', canUndo: false };
  expect((await read(chat))[1]).toEqual({ ...replaced, replacedByText: coffee.text });

  await deleteChat(elsewhere);
  expect(await read(chat)).toEqual([
    { ...pune, ...NEW, replaced: [replacedOne(delhi, { text: null })], canUndo: false },
    replaced,
  ]);
  await deleteRow(tea);
  expect((await read(chat))[1]).toEqual({ ...tea, ...NEW, state: 'gone', canUndo: false });
});

databaseTest.each<[StepEnd, boolean]>([
  ['failed', false],
  ['interrupted', false],
  ['taken_back', true],
])(
  'a step that is %s: its save is there, and its text while something holds it',
  async (stepEnd, isTextInAnswer) => {
    const chat = await openChat();
    const saved = await remember(chat, 'Lives in Pune', {}, stepEnd);
    if (stepEnd === 'interrupted') {
      await store.finishReply({ replyId: chat.replyId, status: 'stopped' });
    }
    expect((await store.readToolCall(saved.toolCallId))?.status).toBe(stepEnd);
    expect(await read(chat)).toEqual([{ ...saved, ...NEW }]);
    await undo(saved);
    const text = isTextInAnswer ? saved.text : null;
    expect(await read(chat)).toEqual([{ ...saved, ...NEW, text, state: 'undone', canUndo: false }]);
  },
);

databaseTest('the step is the one of the same reply with the id of the call', async () => {
  const chat = await openChat();
  const other = await openChat();
  // The first of these is stored before the step of the save.
  const startStep = ({ replyId }: Origin, callId: string) =>
    store.startToolCall({ replyId, callId, name: 'Read', input: {}, textPosition: 0 });
  await startStep(other, 'toolu_same');
  const input = { text: 'Lives in Pune', kind: 'person' as const, subjects: [], searchWords: '' };
  const saveWith = (text: string, callId?: string) =>
    memories.save({ ...input, text, quote: MESSAGE }, chat, NOW, callId);
  await saveWith('Lives in Pune', 'toolu_same');
  await saveWith('Drinks tea');
  // A step without the id of a call is none of a save without one either.
  const { replyId } = chat;
  await store.startToolCall({ replyId, name: 'Read', input: {}, textPosition: 0 });
  expect(await read(chat)).toMatchObject([{ toolCallId: null }, { toolCallId: null }]);

  const { toolCallId } = await startStep(chat, 'toolu_same');
  await startStep(chat, 'toolu_same');
  expect(await read(chat)).toMatchObject([{ toolCallId }, { toolCallId: null }]);
  await pool.query('delete from memories');
  expect(await read(chat)).toMatchObject([{ text: null }, { text: null }]);
});

/** Each makes a save in the chat and what came after it. */
const UNDO_CASES: [string, boolean, (chat: Origin) => Promise<Made>][] = [
  ['a new memory', true, (chat) => remember(chat, 'Lives in Pune')],
  ['one that replaced another', true, async (chat) => (await replaceDelhi(chat)).pune],
  [
    'one pinned since',
    true,
    async (chat) => {
      const pune = await remember(chat, 'Lives in Pune');
      await memories.setPinned(pune.memoryId, true, LATER);
      await memories.setPinned(pune.memoryId, false, LATER);
      return pune;
    },
  ],
  [
    'a repeat that replaced another',
    true,
    async (chat) => {
      await remember(chat, 'Lives in Pune');
      return (await replaceDelhi(chat)).pune;
    },
  ],
  [
    'a repeat that replaced nothing',
    false,
    async (chat) => {
      await remember(chat, 'Lives in Pune');
      return remember(chat, 'Lives in Pune');
    },
  ],
  [
    'one whose memory was replaced since',
    false,
    async (chat) => {
      const pune = await remember(chat, 'Lives in Pune');
      await remember(chat, 'Lives in Agra', { replaces: [pune.memoryId] });
      return pune;
    },
  ],
  [
    'one repeated in another chat since',
    false,
    async (chat) => {
      const pune = await remember(chat, 'Lives in Pune');
      await remember(await openChat(), 'Lives in Pune');
      return pune;
    },
  ],
  [
    'one whose replaced memory was deleted',
    false,
    async (chat) => {
      const { delhi, pune } = await replaceDelhi(chat);
      await deleteRow(delhi);
      return pune;
    },
  ],
  [
    'one whose replaced memory no longer names it',
    false,
    async (chat) => {
      const { delhi, pune } = await replaceDelhi(chat);
      await pool.query('update memories set replaced_by = null where id = $1', [delhi.memoryId]);
      return pune;
    },
  ],
  [
    'one whose replaced text was saved again',
    false,
    async (chat) => {
      const { pune } = await replaceDelhi(chat);
      await remember(chat, 'Lives in Delhi');
      return pune;
    },
  ],
  [
    'one whose replaced text was saved again and replaced',
    true,
    async (chat) => {
      const { pune } = await replaceDelhi(chat);
      const again = await remember(chat, 'Lives in Delhi');
      await remember(chat, 'Lives in Agra', { replaces: [again.memoryId] });
      return pune;
    },
  ],
  [
    'one undone already',
    false,
    async (chat) => {
      const { pune } = await replaceDelhi(chat);
      await undo(pune);
      return pune;
    },
  ],
  [
    'one whose memory is gone',
    false,
    async (chat) => {
      const pune = await remember(chat, 'Lives in Pune');
      await deleteRow(pune);
      return pune;
    },
  ],
];

async function replaceDelhi(chat: Origin) {
  const delhi = await remember(chat, 'Lives in Delhi');
  const pune = await remember(chat, 'Lives in Pune', { replaces: [delhi.memoryId] });
  return { delhi, pune };
}

databaseTest.each(UNDO_CASES)('canUndo agrees with the undo: %s', async (_name, canUndo, make) => {
  const chat = await openChat();
  const { id, memoryId } = await make(chat);
  const save = (await read(chat)).find((one) => one.id === id);
  expect(save?.canUndo).toBe(canUndo);
  const refusal = await memories.undo(memoryId, id, LATER);
  expect(refusal === undefined).toBe(canUndo);
});

databaseTest('200 saves, a fixed number of statements', async () => {
  const few = await openChat();
  await replaceDelhi(few);
  const many = await openChat();
  const { pune } = await replaceDelhi(many);
  await pool.query(
    `insert into memory_saves (chat_id, reply_id, call_id, memory_id, event_id, is_repeat,
       replaced_ids, pinned_replaced_ids, left_out, created_at)
     select chat_id, reply_id, call_id, memory_id, event_id, is_repeat,
       replaced_ids, pinned_replaced_ids, left_out, created_at
     from memory_saves, generate_series(1, 198) where id = $1`,
    [pune.id],
  );
  const statements = vi.spyOn(Client.prototype, 'query');
  expect(await read(few)).toHaveLength(2);
  const forFew = statements.mock.calls.length;
  statements.mockClear();
  const saves = await read(many);
  expect(statements.mock.calls).toHaveLength(forFew);
  expect(saves).toHaveLength(200);
  const ids = saves.map(({ id }) => Number(id));
  expect(ids).toEqual(ids.toSorted((one, other) => one - other));
});

databaseTest('states after each step', async () => {
  const chat = await openChat();
  const elsewhere = await openChat();
  /** The state of each save of the chat, with what else the page shows of it. */
  const states = async () =>
    (await read(chat)).map((save) => {
      const marks: string[] = [save.state];
      if (save.replacedByText !== null) marks.push(`by ${save.replacedByText}`);
      if (save.canUndo) marks.push('can undo');
      if (save.isPinned) marks.push('pinned');
      if (save.isPinSuggested) marks.push('pin suggested');
      for (const { text, isCurrent } of save.replaced) {
        marks.push(`${isCurrent ? 'back' : 'old'}: ${text}`);
      }
      return marks.join(', ');
    });

  const delhi = await remember(chat, 'Lives in Delhi', { suggestPin: true });
  expect(await states()).toEqual(['current, can undo, pin suggested']);
  await memories.setPinned(delhi.memoryId, true, LATER);
  expect(await states()).toEqual(['current, can undo, pinned']);

  const pune = await remember(chat, 'Lives in Pune', { replaces: [delhi.memoryId] });
  const delhiReplaced = 'replaced, by Lives in Pune, pinned';
  expect(await states()).toEqual([delhiReplaced, 'current, can undo, pinned, old: Lives in Delhi']);
  await memories.setPinned(pune.memoryId, false, LATER);
  expect(await states()).toEqual([delhiReplaced, 'current, can undo, old: Lives in Delhi']);

  await undo(pune);
  const puneUndone = 'undone, back: Lives in Delhi';
  expect(await states()).toEqual(['current, can undo, pinned', puneUndone]);

  await remember(elsewhere, 'Lives in Agra', { replaces: [delhi.memoryId] });
  expect(await states()).toEqual([
    'replaced, by Lives in Agra, pinned',
    'undone, old: Lives in Delhi',
  ]);
  await deleteChat(elsewhere);
  expect(await states()).toEqual(['replaced, pinned', 'undone, old: Lives in Delhi']);
  await deleteChat(chat);
  expect(await states()).toEqual([]);
});
