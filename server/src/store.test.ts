import { randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
import { Pool, type PoolClient } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { applyMigrations } from './migrate.ts';
import type { ModelTotals } from './model.ts';
import {
  CHAT_PDF_BYTES_LIMIT,
  ChatBusyError,
  ChatNotFoundError,
  createStore,
  FACTS_LIMIT,
  FileNotFreeError,
  FilesTooLargeError,
  MESSAGE_TEXT_FILE_BYTES_LIMIT,
  NothingToCompactError,
  PaidCallRefusedError,
  SendIdReusedError,
  SHOWN_CHARACTERS,
  type Store,
  TooManyFactsError,
} from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const totals = {
  inputTokens: 1200,
  outputTokens: 340,
  cacheReadTokens: 56000,
  cacheWriteTokens: 780,
  costUsd: 0.0123456,
};
const session = { sessionId: 'session-1', totals };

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

async function startReply(): Promise<string> {
  return startReplyIn(await store.createChat());
}

async function startReplyIn(chatId: string, text = 'What is in this folder?'): Promise<string> {
  const { replyId } = await store.startReply(messageIn(chatId, text));
  return replyId;
}

// Each message gets its own `sendId`, as the page gives it.
function messageIn(chatId: string, text = 'Hello') {
  return { chatId, text, sendId: randomUUID(), model: 'sonnet', effort: 'medium' };
}

async function startToolCall(replyId: string): Promise<string> {
  const { toolCallId } = await store.startToolCall({
    replyId,
    name: 'Bash',
    input: { command: 'ls' },
    textPosition: 0,
  });
  return toolCallId;
}

async function readMessage(id: string) {
  const { rows } = await pool.query('select * from messages where id = $1', [id]);
  return rows[0];
}

async function readChatRow(id: string) {
  const { rows } = await pool.query('select * from chats where id = $1', [id]);
  return rows[0];
}

// Numbers, because pg gives bigint and numeric columns as text.
async function readUsage(table: 'chats' | 'messages', id: string): Promise<ModelTotals> {
  const { rows } = await pool.query(`select * from ${table} where id = $1`, [id]);
  return {
    inputTokens: Number(rows[0].input_tokens),
    outputTokens: Number(rows[0].output_tokens),
    cacheReadTokens: Number(rows[0].cache_read_tokens),
    cacheWriteTokens: Number(rows[0].cache_write_tokens),
    costUsd: Number(rows[0].cost_usd),
  };
}

async function readToolCall(id: string) {
  const { rows } = await pool.query('select * from tool_calls where id = $1', [id]);
  return rows[0];
}

async function readEvents(replyId: string) {
  const { rows } = await pool.query(
    'select number, kind, payload from reply_events where reply_id = $1 order by number',
    [replyId],
  );
  return rows;
}

async function readAllTables() {
  const chats = await pool.query('select * from chats order by id');
  const messages = await pool.query('select * from messages order by id');
  const toolCalls = await pool.query('select * from tool_calls order by id');
  const events = await pool.query('select * from reply_events order by reply_id, number');
  const files = await pool.query('select * from files order by id');
  return {
    chats: chats.rows,
    messages: messages.rows,
    toolCalls: toolCalls.rows,
    events: events.rows,
    files: files.rows,
  };
}

async function expectReplyRulesToHold(replyId: string): Promise<void> {
  const reply = await readMessage(replyId);
  const events = await readEvents(replyId);
  const numbers = events.map((event) => event.number);
  expect(numbers).toEqual(Array.from({ length: reply.event_count }, (_, index) => index + 1));

  const textEvents = events.filter((event) => event.kind === 'text');
  expect(reply.text).toBe(textEvents.map((event) => event.payload.text).join(''));

  if (reply.status === 'running') {
    expect(reply.finished_at).toBeNull();
    return;
  }
  expect(reply.finished_at).toBeInstanceOf(Date);
  expect(events.at(-1)).toMatchObject({ kind: 'finished', payload: { status: reply.status } });
  const running = await pool.query(
    "select id from tool_calls where reply_id = $1 and status = 'running'",
    [replyId],
  );
  expect(running.rows).toEqual([]);
}

databaseTest('a user message and its running reply are stored together', async () => {
  const chatId = await store.createChat();
  const { userMessageId, replyId } = await store.startReply({
    chatId,
    text: 'Hello',
    sendId: 'send-1',
    model: 'opus',
    effort: 'high',
  });

  expect(await readMessage(userMessageId)).toMatchObject({
    chat_id: chatId,
    role: 'user',
    text: 'Hello',
    send_id: 'send-1',
    status: null,
    model: null,
    effort: null,
  });
  expect(await readMessage(replyId)).toMatchObject({
    chat_id: chatId,
    role: 'assistant',
    text: '',
    send_id: null,
    status: 'running',
    model: 'opus',
    effort: 'high',
    input_tokens: null,
    output_tokens: null,
    cache_read_tokens: null,
    cache_write_tokens: null,
    cost_usd: null,
    event_count: 0,
    finished_at: null,
  });
  expect((await readAllTables()).messages).toHaveLength(2);
});

databaseTest('a chat has one running reply at a time', async () => {
  const chatId = await store.createChat();
  const attempts = await Promise.allSettled([
    startReplyIn(chatId, 'First'),
    startReplyIn(chatId, 'Second'),
  ]);
  const started = attempts.filter((attempt) => attempt.status === 'fulfilled');
  const refused = attempts.filter((attempt) => attempt.status === 'rejected');
  expect(started).toHaveLength(1);
  expect(refused).toHaveLength(1);
  expect(refused[0]?.reason).toBeInstanceOf(ChatBusyError);
  expect((await readAllTables()).messages).toHaveLength(2);

  await startReplyIn(await store.createChat());
  await store.finishReply({ replyId: started[0]?.value ?? '', status: 'stopped' });
  await startReplyIn(chatId);
});

databaseTest('a repeated send gives back the first message and stores nothing', async () => {
  const chatId = await store.createChat();
  await store.finishReply({ replyId: await startReplyIn(chatId), status: 'done', session });
  const input = messageIn(chatId);
  const first = await store.startReply(input);
  expect(first.isRepeat).toBe(false);
  const whileRunning = await readAllTables();
  expect(await store.startReply(input)).toEqual({ ...first, isRepeat: true });
  expect(await readAllTables()).toEqual(whileRunning);

  await store.finishReply({ replyId: first.replyId, status: 'done' });
  await store.finishReply({ replyId: await startReplyIn(chatId), status: 'done' });
  const afterMore = await readAllTables();
  expect(await store.startReply(input)).toEqual({ ...first, isRepeat: true });
  expect(await readAllTables()).toEqual(afterMore);

  const otherChatId = await store.createChat();
  const inOtherChat = await store.startReply({ ...input, chatId: otherChatId });
  expect(inOtherChat.isRepeat).toBe(false);
  expect(inOtherChat.replyId).not.toBe(first.replyId);
});

databaseTest('a sendId used again for another text is refused', async () => {
  const input = messageIn(await store.createChat(), 'Hello');
  const { replyId } = await store.startReply(input);
  const other = { ...input, text: 'hello' };
  const whileRunning = await readAllTables();
  await expect(store.startReply(other)).rejects.toBeInstanceOf(SendIdReusedError);
  expect(await readAllTables()).toEqual(whileRunning);

  await store.finishReply({ replyId, status: 'done' });
  const afterTheEnd = await readAllTables();
  await expect(store.startReply(other)).rejects.toBeInstanceOf(SendIdReusedError);
  expect(await readAllTables()).toEqual(afterTheEnd);
  expect(await store.startReply(input)).toMatchObject({ replyId, isRepeat: true });
});

// Postgres gets half a character as U+FFFD, so the stored text is not the one the page sent.
databaseTest('a repeated text with half a character is still a repeat', async () => {
  const input = messageIn(await store.createChat(), 'One \ud83d');
  const { replyId } = await store.startReply(input);
  expect(await store.startReply(input)).toMatchObject({ replyId, isRepeat: true });
});

databaseTest('two identical sends at once store one message', async () => {
  const input = messageIn(await store.createChat());
  const results = await Promise.all([store.startReply(input), store.startReply(input)]);
  expect(results.map((result) => result.isRepeat).sort()).toEqual([false, true]);
  expect(results[0]?.replyId).toBe(results[1]?.replyId);
  expect((await readAllTables()).messages).toHaveLength(2);
});

databaseTest('starting a reply waits for another start in the same chat', async () => {
  const chatId = await store.createChat();
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query('select id from chats where id = $1 for update', [chatId]);
    await other.query(
      "insert into messages (chat_id, role, status) values ($1, 'assistant', 'running')",
      [chatId],
    );
    const starting = expect(startReplyIn(chatId)).rejects.toBeInstanceOf(ChatBusyError);
    await connectionBlockedBy(other);
    await other.query('commit');
    await starting;
  } finally {
    other.release(true);
  }
});

databaseTest('an unknown chat is refused', async () => {
  await expect(startReplyIn('999')).rejects.toBeInstanceOf(ChatNotFoundError);
  expect((await readAllTables()).messages).toEqual([]);
});

const laterTotals = {
  inputTokens: 1500,
  outputTokens: 340,
  cacheReadTokens: 112_000,
  cacheWriteTokens: 1000,
  costUsd: 0.0246913,
};

databaseTest("a reply's usage is the difference from the chat's totals", async () => {
  const chatId = await store.createChat();
  const input = messageIn(chatId);
  const first = await store.startReply(input);
  expect(first.sessionId).toBeUndefined();
  await store.finishReply({ replyId: first.replyId, status: 'done', session });
  expect(await readUsage('messages', first.replyId)).toEqual(totals);

  const second = await store.startReply(messageIn(chatId));
  expect(second.sessionId).toBe('session-1');
  const later = { sessionId: 'session-1', totals: laterTotals };
  await store.finishReply({ replyId: second.replyId, status: 'stopped', session: later });
  expect(await readUsage('messages', second.replyId)).toEqual({
    inputTokens: 300,
    outputTokens: 0,
    cacheReadTokens: 56_000,
    cacheWriteTokens: 220,
    costUsd: 0.0123457,
  });
  expect(await readUsage('messages', first.replyId)).toEqual(totals);
  expect(await readUsage('chats', chatId)).toEqual(laterTotals);
});

databaseTest('a chat without a session gives its earlier messages, oldest first', async () => {
  const chatId = await store.createChat();
  await startReplyIn(await store.createChat(), 'Another chat');
  const first = await store.startReply(messageIn(chatId, 'My cat is called Pepper'));
  expect(first.earlier).toEqual([]);
  await store.appendReplyText(first.replyId, 'A good');
  await store.finishReply({ replyId: first.replyId, status: 'stopped' });
  const input = messageIn(chatId, 'And my dog Basil');
  const second = await store.startReply(input);
  const earlier = [
    { role: 'user', text: 'My cat is called Pepper', fileNames: [] },
    { role: 'assistant', text: 'A good', fileNames: [] },
  ];
  expect(second.earlier).toEqual(earlier);
  expect((await store.startReply(input)).earlier).toEqual([]);

  // A reply without a word says nothing. This one brings the session, which knows the rest.
  await store.finishReply({ replyId: second.replyId, status: 'failed', error: 'Refused' });
  const third = await store.startReply(messageIn(chatId, 'Who is Basil?'));
  expect(third.earlier).toEqual([
    ...earlier,
    { role: 'user', text: 'And my dog Basil', fileNames: [] },
  ]);
  await store.finishReply({ replyId: third.replyId, status: 'done', session });
  const fourth = await store.startReply(messageIn(chatId, 'And Pepper?'));
  expect(fourth).toMatchObject({ sessionId: 'session-1', earlier: [] });
});

databaseTest('a cleared chat keeps its messages and starts a new session', async () => {
  const chatId = await store.createChat();
  const otherChatId = await store.createChat();
  for (const id of [chatId, otherChatId]) {
    const replyId = await startReplyIn(id, 'My cat is called Pepper');
    await store.finishReply({ replyId, status: 'done', session });
  }
  await store.clearChat(chatId);
  await store.clearChat(chatId);
  const messages = await store.readChat(chatId);
  expect(messages?.map(({ role, text }) => [role, text])).toEqual([
    ['user', 'My cat is called Pepper'],
    ['assistant', ''],
    ['clear', ''],
  ]);
  expect(messages?.[2]).toMatchObject({ status: null, lastEventNumber: null, sendId: null });

  const first = await store.startReply(messageIn(chatId, 'Who is Pepper?'));
  expect(first).toMatchObject({ sessionId: undefined, earlier: [] });
  // Without a session, only what came after the marker is told.
  await store.finishReply({ replyId: first.replyId, status: 'stopped' });
  const second = await store.startReply(messageIn(chatId, 'And Basil?'));
  expect(second.earlier).toEqual([{ role: 'user', text: 'Who is Pepper?', fileNames: [] }]);
  // A new session under the old name counts from zero.
  await store.finishReply({ replyId: second.replyId, status: 'done', session });
  expect(await readUsage('messages', second.replyId)).toEqual(totals);
  const other = await store.startReply(messageIn(otherChatId));
  expect(other.sessionId).toBe('session-1');
});

databaseTest(
  'clearing refuses a running reply and an unknown chat, and marks no empty chat',
  async () => {
    const chatId = await store.createChat();
    await store.clearChat(chatId);
    expect(await store.readChat(chatId)).toEqual([]);
    const replyId = await startReplyIn(chatId);
    await expect(store.clearChat(chatId)).rejects.toMatchObject({
      constructor: ChatBusyError,
      replyId,
    });
    expect(await store.readChat(chatId)).toHaveLength(2);
    await expect(store.clearChat('999')).rejects.toBeInstanceOf(ChatNotFoundError);
  },
);

databaseTest('a compaction is a reply with the choice of the reply before it', async () => {
  const chatId = await store.createChat();
  await expect(store.startCompaction(chatId)).rejects.toBeInstanceOf(NothingToCompactError);
  const choice = { model: 'opus', effort: 'low' };
  const first = await store.startReply({ ...messageIn(chatId), ...choice });
  await expect(store.startCompaction(chatId)).rejects.toBeInstanceOf(ChatBusyError);
  await store.finishReply({ replyId: first.replyId, status: 'done', session });

  const compaction = await store.startCompaction(chatId);
  expect(compaction).toEqual({ replyId: expect.any(String), sessionId: 'session-1', ...choice });
  expect(await readMessage(compaction.replyId)).toMatchObject({ status: 'running', ...choice });
  // One that failed can be tried again.
  await store.finishReply({ replyId: compaction.replyId, status: 'failed', error: 'No' });
  const { replyId } = await store.startCompaction(chatId);
  const input = { trigger: 'manual' };
  const call = await store.startToolCall({ replyId, name: 'compact', input, textPosition: 0 });
  await store.finishToolCall({ toolCallId: call.toolCallId, status: 'done', result: '' });
  await store.finishReply({ replyId, status: 'done', session });
  await expect(store.startCompaction(chatId)).rejects.toBeInstanceOf(NothingToCompactError);

  // A reply that never reached the session changes nothing.
  const lost = await store.startReply({ ...messageIn(chatId), model: 'fable' });
  await store.finishReply({ replyId: lost.replyId, status: 'failed', error: 'No' });
  await expect(store.startCompaction(chatId)).rejects.toBeInstanceOf(NothingToCompactError);

  // A compaction the agent made by itself, in a reply without a word.
  const next = await store.startReply(messageIn(chatId));
  expect(next).toMatchObject({ sessionId: 'session-1', earlier: [] });
  const automatic = { name: 'compact', input: { trigger: 'auto' }, textPosition: 0 };
  await store.startToolCall({ replyId: next.replyId, ...automatic });
  await store.finishReply({ replyId: next.replyId, status: 'done', session });
  const again = await store.startCompaction(chatId);
  expect(again).toMatchObject({ model: 'sonnet', effort: 'medium' });
  await store.finishReply({ replyId: again.replyId, status: 'stopped' });
  await store.clearChat(chatId);
  await expect(store.startCompaction(chatId)).rejects.toBeInstanceOf(NothingToCompactError);
  await expect(store.startCompaction('999')).rejects.toBeInstanceOf(ChatNotFoundError);
});

databaseTest('the earlier messages are the last 100,000 characters', async () => {
  const chatId = await store.createChat();
  const long = `${'a'.repeat(50_000)}${'\u{1F600}'.repeat(60_000)}`;
  for (const text of ['Too old', long, 'b'.repeat(40_000)]) {
    await store.finishReply({ replyId: await startReplyIn(chatId, text), status: 'stopped' });
  }
  const { earlier } = await store.startReply(messageIn(chatId));
  // The one that does not fit whole keeps its end.
  expect(earlier.map(({ text }) => text)).toEqual(['\u{1F600}'.repeat(60_000), 'b'.repeat(40_000)]);
});

databaseTest('a new session starts the totals again', async () => {
  const otherChatId = await store.createChat();
  const cases = [
    { sessionId: 'session-2', totals: laterTotals },
    { sessionId: 'session-1', totals: { ...laterTotals, inputTokens: 1199 } },
    { sessionId: 'session-1', totals: { ...laterTotals, outputTokens: 339 } },
    { sessionId: 'session-1', totals: { ...laterTotals, cacheReadTokens: 55_999 } },
    { sessionId: 'session-1', totals: { ...laterTotals, cacheWriteTokens: 779 } },
    { sessionId: 'session-1', totals: { ...laterTotals, costUsd: 0.0123455 } },
  ];
  for (const next of cases) {
    const chatId = await store.createChat();
    await store.finishReply({ replyId: await startReplyIn(chatId), status: 'done', session });
    const replyId = await startReplyIn(chatId);
    await store.finishReply({ replyId, status: 'done', session: next });
    expect(await readUsage('messages', replyId)).toEqual(next.totals);
    expect(await readUsage('chats', chatId)).toEqual(next.totals);
    expect(await readChatRow(chatId)).toMatchObject({ session_id: next.sessionId });
  }
  expect(await readChatRow(otherChatId)).toMatchObject({ session_id: null, input_tokens: '0' });
});

databaseTest("a reply without totals leaves the chat's totals", async () => {
  const chatId = await store.createChat();
  await store.finishReply({ replyId: await startReplyIn(chatId), status: 'done', session });
  const before = await readChatRow(chatId);

  const replyId = await startReplyIn(chatId);
  const error = 'The model could not reply';
  await store.finishReply({ replyId, status: 'failed', error });
  expect(await readChatRow(chatId)).toEqual(before);
  expect(await readMessage(replyId)).toMatchObject({
    error,
    input_tokens: null,
    output_tokens: null,
    cache_read_tokens: null,
    cache_write_tokens: null,
    cost_usd: null,
  });
  expect(await readEvents(replyId)).toEqual([
    { number: 1, kind: 'finished', payload: { status: 'failed', error } },
  ]);
});

databaseTest('chats are listed newest first with their first words', async () => {
  const emptyId = await store.createChat();
  const longId = await store.createChat();
  await store.finishReply({
    replyId: await startReplyIn(longId, '\u{1F600}'.repeat(100)),
    status: 'done',
  });
  await startReplyIn(longId, 'Second message');
  const createdAt = expect.any(Date);
  expect(await store.listChats()).toEqual([
    { id: longId, title: null, firstWords: '\u{1F600}'.repeat(80), createdAt },
    { id: emptyId, title: null, firstWords: '', createdAt },
  ]);
});

databaseTest('a chat is read with its messages in order', async () => {
  const chatId = await store.createChat();
  expect(await store.readChat(chatId)).toEqual([]);
  const input = messageIn(chatId, 'Hello');
  const { replyId } = await store.startReply(input);
  await store.appendReplyText(replyId, 'Hi.');
  const parts = [{ name: 'Messages', tokens: 10 }];
  const contextUse = { tokens: 12, limitTokens: 400, compactsAtTokens: 360, parts };
  const error = 'The reply broke off';
  await store.finishReply({ replyId, status: 'failed', error, session, contextUse });
  await startReply();

  const createdAt = expect.any(Date);
  const { costUsd: _, ...usage } = totals;
  expect(await store.readChat(chatId)).toEqual([
    {
      id: expect.any(String),
      role: 'user',
      text: 'Hello',
      status: null,
      error: null,
      model: null,
      effort: null,
      costUsd: null,
      usage: null,
      contextUse: null,
      lastEventNumber: null,
      sendId: input.sendId,
      createdAt,
      toolCalls: [],
      files: [],
    },
    {
      id: replyId,
      role: 'assistant',
      text: 'Hi.',
      status: 'failed',
      error: 'The reply broke off',
      model: 'sonnet',
      effort: 'medium',
      costUsd: totals.costUsd,
      usage,
      contextUse,
      lastEventNumber: 2,
      sendId: null,
      createdAt,
      toolCalls: [],
      files: [],
    },
  ]);
  expect(await store.readChat('999')).toBeUndefined();
});

databaseTest('a part name Postgres refuses does not fail the end of a reply', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const parts = [{ name: 'Mess\0ages \ud83d', tokens: 10 }];
  const contextUse = { tokens: 10, limitTokens: 400, parts };
  await store.finishReply({ replyId, status: 'done', session, contextUse });
  const messages = await store.readChat(chatId);
  expect(messages?.[1]).toMatchObject({ status: 'done', contextUse: { tokens: 10 } });
});

databaseTest('facts are kept in order, changed and removed', async () => {
  expect(await store.listFacts()).toEqual([]);
  const first = await store.addFact('The cat is called Pepper');
  const second = await store.addFact('Tea, not coffee');
  expect(await store.addFact('The cat is called Pepper')).toBe(first);
  expect(await store.changeFact(first, 'The cat is called Salt')).toBe(true);
  const createdAt = expect.any(Date);
  expect(await store.listFacts()).toEqual([
    { id: first, text: 'The cat is called Salt', createdAt },
    { id: second, text: 'Tea, not coffee', createdAt },
  ]);
  expect(await store.removeFact(first)).toBe(true);
  expect(await store.removeFact(first)).toBe(false);
  expect(await store.changeFact(first, 'Gone')).toBe(false);
  expect(await store.listFacts()).toEqual([{ id: second, text: 'Tea, not coffee', createdAt }]);
});

databaseTest('the list of facts takes no more than its limit, also from two at once', async () => {
  for (let number = 1; number < FACTS_LIMIT; number += 1) await store.addFact(`Fact ${number}`);
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query("insert into facts (text) values ('The last one')");
    const added = store.addFact('One too many').catch((error) => error);
    // Long enough for an addition that does not wait to be stored.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await other.query('commit');
    expect(await added).toBeInstanceOf(TooManyFactsError);
  } finally {
    other.release();
  }
  expect(await store.listFacts()).toHaveLength(FACTS_LIMIT);
  expect(await store.addFact('Fact 1')).toEqual(expect.any(String));
});

databaseTest('a fact with half a character is found again by its repeat', async () => {
  const factId = await store.addFact('Leeks \ud83d');
  expect(await store.addFact('Leeks \ud83d')).toBe(factId);
});

databaseTest('a first message does not wait for a fact that is being added', async () => {
  const chatId = await store.createChat();
  await store.addFact('Tea, not coffee');
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query("insert into facts (text) values ('Not stored yet')");
    const added = store.addFact('Waits for its turn');
    await vi.waitFor(async () => {
      const { rows } = await pool.query(
        "select 1 from pg_locks where relation = 'facts'::regclass and not granted",
      );
      expect(rows).toHaveLength(1);
    });
    const start = store.startReply(messageIn(chatId));
    const late = new Promise((resolve) => setTimeout(resolve, 1000, 'It waited'));
    expect(await Promise.race([start, late])).toMatchObject({ facts: ['Tea, not coffee'] });
    await other.query('commit');
    await added;
  } finally {
    other.release();
  }
});

databaseTest('only a new session is given the facts', async () => {
  const chatId = await store.createChat();
  await store.addFact('Tea, not coffee');
  await store.addFact('The cat is called Pepper');
  const facts = ['Tea, not coffee', 'The cat is called Pepper'];
  const input = messageIn(chatId);
  const first = await store.startReply(input);
  expect(first.facts).toEqual(facts);
  expect((await store.startReply(input)).facts).toEqual([]);
  const session = { sessionId: 'session-1', totals };
  await store.finishReply({ replyId: first.replyId, status: 'done', session });

  const second = await store.startReply(messageIn(chatId));
  expect(second.facts).toEqual([]);
  await store.finishReply({ replyId: second.replyId, status: 'done', session });
  await store.clearChat(chatId);
  expect((await store.startReply(messageIn(chatId))).facts).toEqual(facts);
});

databaseTest('a title is asked for until the chat has one', async () => {
  const chatId = await store.createChat();
  expect(await store.readTitleSource(chatId)).toBeUndefined();
  const fileId = await store.saveFile(
    { mediaType: 'text/plain', bytes: Buffer.from('Leeks') },
    new Date(),
  );
  const files = [{ id: fileId, name: 'leeks.txt' }];
  const first = await store.startReply({
    ...messageIn(chatId),
    text: 'a'.repeat(2_001),
    files,
  });
  await store.appendReplyText(first.replyId, 'Not whole');
  await store.finishReply({ replyId: first.replyId, status: 'stopped' });
  expect(await store.readTitleSource(chatId)).toBeUndefined();

  const { replyId } = await store.startReply(messageIn(chatId));
  await store.appendReplyText(replyId, 'Ten minutes');
  await store.finishReply({ replyId, status: 'done' });
  const source = {
    userText: 'a'.repeat(2_000),
    fileNames: ['leeks.txt'],
    replyText: 'Ten minutes',
  };
  expect(await store.readTitleSource(chatId)).toEqual(source);
  await store.saveTitleCall({ chatId, model: 'haiku', costUsd: 0.25 });
  expect(await store.readTitleSource(chatId)).toEqual(source);

  await store.saveTitleCall({ chatId, title: 'Cooking leeks', model: 'haiku', costUsd: 0.5 });
  await store.saveTitleCall({ chatId, title: 'Another', model: 'haiku' });
  expect(await store.readTitleSource(chatId)).toBeUndefined();
  expect(await store.listChats()).toMatchObject([{ id: chatId, title: 'Cooking leeks' }]);
  expect(await store.readCostSince(new Date(0))).toBeCloseTo(0.75, 10);
  expect(await store.readCostSince(new Date(Date.now() + 60_000))).toBe(0);
});

databaseTest('the cost since a moment is that of the replies that ended from then on', async () => {
  const chatId = await store.createChat();
  expect(await store.readCostSince(new Date(0))).toBe(0);
  const replyIds: string[] = [];
  for (const [index, costUsd] of [0.1, 0.3, 0.6].entries()) {
    const replyId = await startReplyIn(chatId);
    const grown = { sessionId: 'session-1', totals: { ...totals, costUsd } };
    await store.finishReply({ replyId, status: index === 1 ? 'stopped' : 'done', session: grown });
    replyIds.push(replyId);
  }
  await startReplyIn(chatId);
  const start = new Date('2026-12-01T00:00:00Z');
  const setEnd = 'update messages set finished_at = $2 where id = $1';
  await pool.query(setEnd, [replyIds[0], new Date('2026-11-30T23:59:59.999Z')]);
  await pool.query(setEnd, [replyIds[1], start]);
  expect(await store.readCostSince(start)).toBeCloseTo(0.5, 10);
  expect(await store.readCostSince(new Date(0))).toBeCloseTo(0.6, 10);
});

databaseTest('a message stored without a sendId is read with null', async () => {
  const chatId = await store.createChat();
  await pool.query("insert into messages (chat_id, role, text) values ($1, 'user', 'Hello')", [
    chatId,
  ]);
  expect(await store.readChat(chatId)).toMatchObject([{ text: 'Hello', sendId: null }]);
});

databaseTest('a running reply is read with the number of its last saved event', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  expect((await store.readChat(chatId))?.at(-1)).toMatchObject({ text: '', lastEventNumber: 0 });
  await store.appendReplyText(replyId, 'One ');
  await store.appendReplyText(replyId, 'two ');
  const reply = (await store.readChat(chatId))?.at(-1);
  expect(reply).toMatchObject({ status: 'running', text: 'One two ', lastEventNumber: 2 });

  await store.appendReplyText(replyId, 'three');
  expect(await store.readReplyEvents(replyId, reply?.lastEventNumber ?? 0)).toEqual([
    { number: 3, kind: 'text', payload: { text: 'three' } },
  ]);
});

databaseTest('only a reply is read as a reply', async () => {
  const chatId = await store.createChat();
  const input = messageIn(chatId);
  const { userMessageId, replyId } = await store.startReply(input);
  expect(await store.readReply(replyId)).toEqual({ chatId, status: 'running' });
  expect(await store.readReply(userMessageId)).toBeUndefined();
  expect(await store.readReply('999')).toBeUndefined();
});

databaseTest('events are read after a number, in order', async () => {
  const replyId = await startReply();
  for (const text of ['One ', 'two ', 'three']) await store.appendReplyText(replyId, text);
  await store.finishReply({ replyId, status: 'done' });
  await store.appendReplyText(await startReply(), 'Another reply');

  expect((await store.readReplyEvents(replyId, 0)).map((event) => event.number)).toEqual([
    1, 2, 3, 4,
  ]);
  expect(await store.readReplyEvents(replyId, 2)).toEqual([
    { number: 3, kind: 'text', payload: { text: 'three' } },
    { number: 4, kind: 'finished', payload: { status: 'done' } },
  ]);
  expect(await store.readReplyEvents(replyId, 4)).toEqual([]);
  expect(await store.readReplyEvents(replyId, 10 ** 18)).toEqual([]);
});

databaseTest('every piece of a reply is readable before the reply ends', async () => {
  const replyId = await startReply();
  const input = { command: 'ls', options: { long: true, paths: ['a', 'b'] } };
  const result = 'one.txt\n'.repeat(5000);
  await store.appendReplyText(replyId, 'Let me ');
  await store.appendReplyText(replyId, 'look.');
  const { toolCallId } = await store.startToolCall({
    replyId,
    name: 'Bash',
    input,
    textPosition: 12,
  });
  await store.finishToolCall({ toolCallId, status: 'done', result });

  const secondPool = new Pool({ connectionString: url, options: pool.options.options });
  try {
    const messages = await secondPool.query('select text, status from messages where id = $1', [
      replyId,
    ]);
    expect(messages.rows).toEqual([{ text: 'Let me look.', status: 'running' }]);
    const toolCalls = await secondPool.query(
      'select id, reply_id, parent_tool_call_id, name, input, result, status from tool_calls',
    );
    expect(toolCalls.rows).toEqual([
      {
        id: toolCallId,
        reply_id: replyId,
        parent_tool_call_id: null,
        name: 'Bash',
        input,
        result,
        status: 'done',
      },
    ]);
    const events = await secondPool.query(
      'select number, kind, payload from reply_events order by number',
    );
    expect(events.rows).toEqual([
      { number: 1, kind: 'text', payload: { text: 'Let me ' } },
      { number: 2, kind: 'text', payload: { text: 'look.' } },
      {
        number: 3,
        kind: 'tool_call_started',
        payload: expect.objectContaining({ id: toolCallId, status: 'running' }),
      },
      {
        number: 4,
        kind: 'tool_call_finished',
        payload: expect.objectContaining({ id: toolCallId, status: 'done' }),
      },
    ]);
  } finally {
    await secondPool.end();
  }
});

databaseTest('a reply keeps its rules through every step', async () => {
  const replyId = await startReply();
  await expectReplyRulesToHold(replyId);

  expect(await store.appendReplyText(replyId, 'Starting. ')).toBe(1);
  await expectReplyRulesToHold(replyId);

  const outer = await store.startToolCall({
    replyId,
    name: 'Task',
    input: { prompt: 'Look' },
    textPosition: 10,
  });
  expect(outer.eventNumber).toBe(2);
  await expectReplyRulesToHold(replyId);

  // The input is an array because pg would write a bare one as a Postgres array, not as JSON.
  const nested = await store.startToolCall({
    replyId,
    parentToolCallId: outer.toolCallId,
    name: 'Read',
    input: ['a.txt'],
    textPosition: 10,
  });
  expect(nested.eventNumber).toBe(3);
  expect(await readToolCall(nested.toolCallId)).toMatchObject({
    parent_tool_call_id: outer.toolCallId,
    input: ['a.txt'],
    result: null,
    status: 'running',
    finished_at: null,
  });
  expect((await readEvents(replyId)).at(-1).payload.parentToolCallId).toBe(outer.toolCallId);
  await expectReplyRulesToHold(replyId);

  const failed = { toolCallId: nested.toolCallId, status: 'failed', result: 'No file' } as const;
  expect(await store.finishToolCall(failed)).toBe(4);
  await expectReplyRulesToHold(replyId);

  const done = { toolCallId: outer.toolCallId, status: 'done', result: 'Nothing' } as const;
  expect(await store.finishToolCall(done)).toBe(5);
  await expectReplyRulesToHold(replyId);

  expect(await store.appendReplyText(replyId, 'Done.')).toBe(6);
  await expectReplyRulesToHold(replyId);

  expect(await store.finishReply({ replyId, status: 'done', session })).toBe(7);
  await expectReplyRulesToHold(replyId);

  const reply = await readMessage(replyId);
  expect(reply).toMatchObject({
    text: 'Starting. Done.',
    status: 'done',
    input_tokens: totals.inputTokens,
    output_tokens: totals.outputTokens,
    cache_read_tokens: totals.cacheReadTokens,
    cache_write_tokens: totals.cacheWriteTokens,
  });
  expect(Number(reply.cost_usd)).toBe(totals.costUsd);
  expect(await readToolCall(nested.toolCallId)).toMatchObject({
    status: 'failed',
    result: 'No file',
    finished_at: expect.any(Date),
  });
  expect(await readToolCall(outer.toolCallId)).toMatchObject({ status: 'done', result: 'Nothing' });
});

databaseTest('the events of a tool call hold the summary of its row', async () => {
  const replyId = await startReply();
  const outer = await store.startToolCall({
    replyId,
    name: 'Task',
    input: { prompt: 'Look' },
    textPosition: 7,
  });
  const nested = await store.startToolCall({
    replyId,
    parentToolCallId: outer.toolCallId,
    name: 'Read',
    input: ['a.txt'],
    textPosition: 9,
  });
  await store.finishToolCall({
    toolCallId: nested.toolCallId,
    status: 'failed',
    result: 'No file',
  });
  await store.finishToolCall({ toolCallId: outer.toolCallId, status: 'done', result: '' });

  const outerSummary = {
    id: outer.toolCallId,
    parentToolCallId: null,
    name: 'Task',
    status: 'running',
    textPosition: 7,
    inputText: '{"prompt": "Look"}',
    isInputCut: false,
    result: null,
    isResultCut: false,
  };
  const nestedSummary = {
    id: nested.toolCallId,
    parentToolCallId: outer.toolCallId,
    name: 'Read',
    status: 'running',
    textPosition: 9,
    inputText: '["a.txt"]',
    isInputCut: false,
    result: null,
    isResultCut: false,
  };
  expect(outer.toolCallId).toMatch(/^\d+$/);
  expect((await readEvents(replyId)).map((event) => event.payload)).toEqual([
    outerSummary,
    nestedSummary,
    { ...nestedSummary, status: 'failed', result: 'No file' },
    { ...outerSummary, status: 'done', result: '' },
  ]);
});

databaseTest('a long input and result are shown cut and stored whole', async () => {
  const replyId = await startReply();
  // The two quotes around the input are part of its JSON text.
  const atLimit = {
    input: '\u{1F600}'.repeat(SHOWN_CHARACTERS - 2),
    result: '\u{1F600}'.repeat(SHOWN_CHARACTERS),
  };
  const overLimit = { input: `${atLimit.input}\u{1F600}`, result: `${atLimit.result}\u{1F600}` };
  const cases = [
    { ...atLimit, shownInput: `"${atLimit.input}"`, isCut: false },
    { ...overLimit, shownInput: `"${overLimit.input}`, isCut: true },
  ];
  for (const { input, result, shownInput, isCut } of cases) {
    const { toolCallId } = await store.startToolCall({
      replyId,
      name: 'Bash',
      input,
      textPosition: 0,
    });
    const shown = { inputText: shownInput, isInputCut: isCut };
    expect((await readEvents(replyId)).at(-1).payload).toMatchObject(shown);
    await store.finishToolCall({ toolCallId, status: 'done', result });
    expect((await readEvents(replyId)).at(-1).payload).toMatchObject({
      ...shown,
      result: atLimit.result,
      isResultCut: isCut,
    });
    expect(await readToolCall(toolCallId)).toMatchObject({ input, result });
  }
});

// `JSON.parse` makes a key named `__proto__`, which an object literal cannot.
function inputHolding(text: string): object {
  const json = JSON.stringify(text);
  return JSON.parse(
    `{"nested": {"text": ${json}}, "list": [${json}, 1], ${json}: true, "__proto__": {"text": ${json}}}`,
  );
}

databaseTest('a tool call is stored cleaned of characters Postgres refuses', async () => {
  const dirty = 'a\0b\ud83dc\ude00d\u{1F600}\n\u00e9';
  const clean = 'a\uFFFDb\uFFFDc\uFFFDd\u{1F600}\n\u00e9';
  const { toolCallId } = await store.startToolCall({
    replyId: await startReply(),
    name: dirty,
    input: inputHolding(dirty),
    textPosition: 0,
  });
  await store.finishToolCall({ toolCallId, status: 'done', result: dirty });

  const toolCall = await readToolCall(toolCallId);
  expect(toolCall).toMatchObject({ name: clean, result: clean });
  expect(toolCall.input).toEqual(inputHolding(clean));
});

databaseTest('an input is cleaned to one value for each key and to JSON null', async () => {
  const replyId = await startReply();
  const cases = [
    { input: { 'a\0': 'first', 'a\ud83d': 'later' }, stored: { 'a\uFFFD': 'later' } },
    { input: undefined, stored: null },
  ];
  for (const { input, stored } of cases) {
    const call = { replyId, name: 'Bash', input, textPosition: 0 };
    const { toolCallId } = await store.startToolCall(call);
    expect((await readToolCall(toolCallId)).input).toEqual(stored);
  }
});

databaseTest('each reply of a chat lists its own toolCalls in numeric id order', async () => {
  const chatId = await store.createChat();
  const firstReplyId = await startReplyIn(chatId, 'First');
  const firstIds: string[] = [];
  for (let count = 0; count < 10; count += 1) firstIds.push(await startToolCall(firstReplyId));
  // Finished last to first, so the rows lie in the opposite order to their ids.
  for (const toolCallId of firstIds.toReversed()) {
    await store.finishToolCall({ toolCallId, status: 'done', result: 'ok' });
  }
  await store.finishReply({ replyId: firstReplyId, status: 'done' });
  // With statistics of this one reply, its calls are read as their rows lie, not through the index.
  await pool.query('analyze tool_calls');
  const secondReplyId = await startReplyIn(chatId, 'Second');
  const secondId = await startToolCall(secondReplyId);
  // A call of another chat, which no message here lists.
  await startToolCall(await startReply());
  // In a new schema the ids count from 1, so these pass from one digit to two.
  expect(firstIds).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);

  const messages = (await store.readChat(chatId)) ?? [];
  const listed = messages.map((message) => ({
    textOrReplyId: message.role === 'user' ? message.text : message.id,
    toolCallIds: message.toolCalls.map((toolCall) => toolCall.id),
  }));
  expect(listed).toEqual([
    { textOrReplyId: 'First', toolCallIds: [] },
    { textOrReplyId: firstReplyId, toolCallIds: firstIds },
    { textOrReplyId: 'Second', toolCallIds: [] },
    { textOrReplyId: secondReplyId, toolCallIds: [secondId] },
  ]);
});

databaseTest('the toolCalls of a read chat equal the payloads of their latest events', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const outer = await store.startToolCall({
    replyId,
    name: 'Task',
    input: { prompt: 'Look' },
    textPosition: 0,
  });
  const nested = await store.startToolCall({
    replyId,
    parentToolCallId: outer.toolCallId,
    name: 'Read',
    input: { path: '\u{1F600}'.repeat(SHOWN_CHARACTERS) },
    textPosition: 0,
  });
  async function readListed() {
    return (await store.readChat(chatId))?.at(-1)?.toolCalls;
  }
  async function readPayload(eventNumber: number) {
    return (await readEvents(replyId))[eventNumber - 1].payload;
  }

  expect(await readListed()).toEqual([
    await readPayload(outer.eventNumber),
    await readPayload(nested.eventNumber),
  ]);

  const outerFinished = await store.finishToolCall({
    toolCallId: outer.toolCallId,
    status: 'done',
    result: 'x'.repeat(SHOWN_CHARACTERS + 1),
  });
  await store.finishReply({ replyId, status: 'done' });

  const listed = await readListed();
  expect(listed).toEqual([
    await readPayload(outerFinished),
    { ...(await readPayload(nested.eventNumber)), status: 'interrupted' },
  ]);
  expect(listed?.[0]).toMatchObject({ id: outer.toolCallId, isResultCut: true });
  expect(listed?.[1]).toMatchObject({
    id: nested.toolCallId,
    parentToolCallId: outer.toolCallId,
    isInputCut: true,
  });
});

// Calls `save` once, right after the first statement that reads `messages` has its answer.
function poolSavingAfterMessagesAreRead(save: () => Promise<void>): Pool {
  let isSaved = false;
  async function query(text: string, values: unknown[]) {
    const answer = await pool.query(text, values);
    if (!isSaved && text.includes('from messages')) {
      isSaved = true;
      await save();
    }
    return answer;
  }
  return { query } as unknown as Pool;
}

databaseTest('a chat is read with its text and calls from one moment', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  await store.appendReplyText(replyId, 'Before. ');
  await startToolCall(replyId);
  async function saveMore() {
    const text = '\u{1F600} after. ';
    await store.appendReplyText(replyId, text);
    const textPosition = `Before. ${text}`.length;
    await store.startToolCall({ replyId, name: 'Bash', input: {}, textPosition });
  }

  const messages = await createStore(poolSavingAfterMessagesAreRead(saveMore)).readChat(chatId);

  const reply = messages?.at(-1);
  expect(await readEvents(replyId)).toHaveLength(4);
  expect(reply).toMatchObject({ text: 'Before. ', lastEventNumber: 2 });
  expect(reply?.toolCalls).toHaveLength(1);
  for (const toolCall of reply?.toolCalls ?? []) {
    expect(toolCall.textPosition).toBeLessThanOrEqual(reply?.text.length ?? 0);
  }
});

databaseTest('an open call of an ended reply reads interrupted', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const finishedId = await startToolCall(replyId);
  await store.finishToolCall({ toolCallId: finishedId, status: 'done', result: 'ok' });
  const openId = await startToolCall(replyId);
  await store.finishReply({ replyId, status: 'stopped' });

  expect((await store.readChat(chatId))?.at(-1)?.toolCalls).toMatchObject([
    { id: finishedId, status: 'done', result: 'ok' },
    { id: openId, status: 'interrupted', result: null },
  ]);
  expect(await store.readToolCall(openId)).toMatchObject({ status: 'interrupted', result: null });
});

databaseTest('readToolCall gives the stored input and the whole result', async () => {
  const replyId = await startReply();
  await startToolCall(replyId);
  const parentToolCallId = await startToolCall(replyId);
  const input = { nested: { list: [1, 'two', null], isSet: true } };
  const result = '\u{1F600}'.repeat(SHOWN_CHARACTERS + 1);
  const { toolCallId } = await store.startToolCall({
    replyId,
    parentToolCallId,
    name: 'Read',
    input,
    textPosition: 0,
  });
  await store.finishToolCall({ toolCallId, status: 'failed', result });

  expect(await store.readToolCall(toolCallId)).toEqual({
    id: toolCallId,
    replyId,
    parentToolCallId,
    name: 'Read',
    status: 'failed',
    input,
    result,
  });
});

databaseTest('readToolCall gives undefined for an id with no call', async () => {
  expect(await store.readToolCall('999')).toBeUndefined();
});

class PlannedFailure extends Error {}

// Fails the given query, counted from 1 over every connection the pool hands out.
function poolFailingAtQuery(failingQuery: number): Pool {
  let queryCount = 0;
  function failWhenPlanned(target: Pool | PoolClient) {
    return (...parameters: unknown[]) => {
      queryCount += 1;
      if (queryCount === failingQuery) return Promise.reject(new PlannedFailure());
      return Reflect.apply(target.query, target, parameters);
    };
  }
  function withFailingQuery<Target extends Pool | PoolClient>(target: Target): Target {
    return new Proxy(target, {
      get(original, name) {
        if (name === 'query') return failWhenPlanned(original);
        if (name === 'connect') {
          return async () => withFailingQuery(await (original as Pool).connect());
        }
        const value = Reflect.get(original, name);
        return typeof value === 'function' ? value.bind(original) : value;
      },
    });
  }
  return withFailingQuery(pool);
}

type Operation = {
  name: string;
  onlyReads?: boolean;
  prepare: () => Promise<{ run: (store: Store) => Promise<unknown>; expected?: unknown }>;
};

const operations: Operation[] = [
  {
    name: 'createChat',
    prepare: async () => ({ run: (failing) => failing.createChat() }),
  },
  {
    name: 'startReply',
    prepare: async () => {
      const chatId = await store.createChat();
      const input = messageIn(chatId);
      return { run: (failing) => failing.startReply(input) };
    },
  },
  {
    name: 'startReply again with the same sendId',
    onlyReads: true,
    prepare: async () => {
      const input = messageIn(await store.createChat());
      const first = await store.startReply(input);
      return {
        run: (failing) => failing.startReply(input),
        expected: { ...first, isRepeat: true },
      };
    },
  },
  {
    name: 'appendReplyText',
    prepare: async () => {
      const replyId = await startReply();
      await store.appendReplyText(replyId, 'One. ');
      return { run: (failing) => failing.appendReplyText(replyId, 'Two.'), expected: 2 };
    },
  },
  {
    name: 'startToolCall',
    prepare: async () => {
      const replyId = await startReply();
      await store.appendReplyText(replyId, 'One. ');
      const input = { replyId, name: 'Bash', input: { command: 'ls' }, textPosition: 5 };
      return {
        run: (failing) => failing.startToolCall(input),
        expected: expect.objectContaining({ eventNumber: 2 }),
      };
    },
  },
  {
    name: 'finishToolCall',
    prepare: async () => {
      const toolCallId = await startToolCall(await startReply());
      return {
        run: (failing) => failing.finishToolCall({ toolCallId, status: 'done', result: 'ok' }),
        expected: 2,
      };
    },
  },
  {
    name: 'finishReply',
    prepare: async () => {
      const replyId = await startReply();
      await startToolCall(replyId);
      return {
        run: (failing) => failing.finishReply({ replyId, status: 'done', session }),
        expected: 2,
      };
    },
  },
  {
    name: 'finishReply after a failure, with an error and no session',
    prepare: async () => {
      const replyId = await startReply();
      const input = { replyId, status: 'failed', error: 'The model could not reply' } as const;
      return { run: (failing) => failing.finishReply(input), expected: 1 };
    },
  },
  {
    name: 'markRunningRepliesInterrupted',
    prepare: async () => {
      await startToolCall(await startReply());
      await startReply();
      return { run: (failing) => failing.markRunningRepliesInterrupted(), expected: 2 };
    },
  },
  {
    name: 'listChats',
    onlyReads: true,
    prepare: async () => {
      await startReply();
      return { run: (failing) => failing.listChats(), expected: [expect.any(Object)] };
    },
  },
  {
    name: 'readChat',
    onlyReads: true,
    prepare: async () => {
      const chatId = await store.createChat();
      await startReplyIn(chatId);
      const expected = [expect.any(Object), expect.any(Object)];
      return { run: (failing) => failing.readChat(chatId), expected };
    },
  },
  {
    name: 'readReply',
    onlyReads: true,
    prepare: async () => {
      const chatId = await store.createChat();
      const replyId = await startReplyIn(chatId);
      const expected = { chatId, status: 'running' };
      return { run: (failing) => failing.readReply(replyId), expected };
    },
  },
  {
    name: 'readReplyEvents',
    onlyReads: true,
    prepare: async () => {
      const replyId = await startReply();
      await store.appendReplyText(replyId, 'One.');
      const expected = [{ number: 1, kind: 'text', payload: { text: 'One.' } }];
      return { run: (failing) => failing.readReplyEvents(replyId, 0), expected };
    },
  },
  {
    name: 'readToolCall',
    onlyReads: true,
    prepare: async () => {
      const toolCallId = await startToolCall(await startReply());
      const expected = expect.objectContaining({ id: toolCallId });
      return { run: (failing) => failing.readToolCall(toolCallId), expected };
    },
  },
];

databaseTest.each(operations)(
  'an operation stopped partway writes nothing: $name',
  async (operation) => {
    const { run, expected } = await operation.prepare();
    const before = await readAllTables();

    let failingQuery = 1;
    let result: unknown;
    while (true) {
      try {
        result = await run(createStore(poolFailingAtQuery(failingQuery)));
        break;
      } catch (error) {
        expect(error).toBeInstanceOf(PlannedFailure);
        expect(await readAllTables()).toEqual(before);
        failingQuery += 1;
      }
    }

    expect(failingQuery).toBeGreaterThan(1);
    if (expected !== undefined) expect(result).toEqual(expected);
    if (operation.onlyReads) {
      expect(await readAllTables()).toEqual(before);
    } else {
      expect(await readAllTables()).not.toEqual(before);
    }
    for (const message of (await readAllTables()).messages) {
      if (message.role === 'assistant') await expectReplyRulesToHold(message.id);
    }
  },
);

databaseTest('a finished reply does not change', async () => {
  for (const status of ['done', 'stopped', 'failed', 'interrupted'] as const) {
    const replyId = await startReply();
    const toolCallId = await startToolCall(replyId);
    if (status === 'interrupted') {
      await store.markRunningRepliesInterrupted();
    } else {
      await store.finishReply({ replyId, status });
    }
    const before = await readAllTables();

    const replyError = `Reply ${replyId} is ${status}`;
    await expect(store.appendReplyText(replyId, 'More')).rejects.toThrow(replyError);
    await expect(startToolCall(replyId)).rejects.toThrow(replyError);
    await expect(store.finishReply({ replyId, status: 'done', session })).rejects.toThrow(
      replyError,
    );
    await expect(
      store.finishToolCall({ toolCallId, status: 'done', result: 'late' }),
    ).rejects.toThrow(`Tool call ${toolCallId} is interrupted`);
    expect(await readAllTables()).toEqual(before);
  }
});

databaseTest('a finished tool call does not change while its reply runs', async () => {
  const replyId = await startReply();
  for (const status of ['done', 'failed'] as const) {
    const toolCallId = await startToolCall(replyId);
    await store.finishToolCall({ toolCallId, status, result: 'first' });
    const before = await readAllTables();
    await expect(
      store.finishToolCall({ toolCallId, status: 'done', result: 'second' }),
    ).rejects.toThrow(`Tool call ${toolCallId} is ${status}`);
    expect(await readAllTables()).toEqual(before);
  }
});

databaseTest('an unknown reply or tool call is refused by its id', async () => {
  const chatId = await store.createChat();
  const input = messageIn(chatId);
  const { userMessageId } = await store.startReply(input);
  const before = await readAllTables();

  await expect(store.appendReplyText('999', 'Hi')).rejects.toThrow('Reply 999 does not exist');
  await expect(store.appendReplyText(userMessageId, 'Hi')).rejects.toThrow(
    `Reply ${userMessageId} does not exist`,
  );
  await expect(
    store.finishToolCall({ toolCallId: '999', status: 'done', result: '' }),
  ).rejects.toThrow('Tool call 999 does not exist');
  expect(await readAllTables()).toEqual(before);
});

databaseTest('a tool call cannot have a parent from another reply', async () => {
  const parentToolCallId = await startToolCall(await startReply());
  const replyId = await startReply();
  const before = await readAllTables();

  const nested = { replyId, parentToolCallId, name: 'Bash', input: {}, textPosition: 0 };
  await expect(store.startToolCall(nested)).rejects.toThrow('foreign key');
  expect(await readAllTables()).toEqual(before);
});

databaseTest('a stopped reply leaves no tool call running', async () => {
  for (const status of ['stopped', 'failed'] as const) {
    const otherToolCallId = await startToolCall(await startReply());
    const replyId = await startReply();
    const finishedId = await startToolCall(replyId);
    await store.finishToolCall({ toolCallId: finishedId, status: 'done', result: 'ok' });
    const runningId = await startToolCall(replyId);

    expect(await store.finishReply({ replyId, status })).toBe(4);
    await expectReplyRulesToHold(replyId);

    expect(await readMessage(replyId)).toMatchObject({
      status,
      input_tokens: null,
      cost_usd: null,
    });
    expect(await readToolCall(runningId)).toMatchObject({
      status: 'interrupted',
      result: null,
      finished_at: expect.any(Date),
    });
    expect(await readToolCall(finishedId)).toMatchObject({ status: 'done', result: 'ok' });
    expect(await readToolCall(otherToolCallId)).toMatchObject({ status: 'running' });
    const finishedEvents = (await readEvents(replyId)).filter((event) => event.kind === 'finished');
    expect(finishedEvents).toEqual([{ number: 4, kind: 'finished', payload: { status } }]);
  }
});

databaseTest('a reply cut off by a restart is marked interrupted', async () => {
  const doneId = await startReply();
  await store.finishReply({ replyId: doneId, status: 'done' });
  const doneBefore = await readMessage(doneId);
  const cutOffId = await startReply();
  await store.appendReplyText(cutOffId, 'Half a sen');
  const toolCallId = await startToolCall(cutOffId);
  const emptyId = await startReply();

  expect(await store.markRunningRepliesInterrupted()).toBe(2);
  expect(await readMessage(cutOffId)).toMatchObject({ status: 'interrupted', text: 'Half a sen' });
  expect(await readMessage(emptyId)).toMatchObject({ status: 'interrupted', text: '' });
  expect(await readToolCall(toolCallId)).toMatchObject({ status: 'interrupted' });
  expect((await readEvents(cutOffId)).at(-1)).toEqual({
    number: 3,
    kind: 'finished',
    payload: { status: 'interrupted' },
  });
  await expectReplyRulesToHold(cutOffId);
  await expectReplyRulesToHold(emptyId);
  expect(await readMessage(doneId)).toEqual(doneBefore);
  expect(await readEvents(doneId)).toHaveLength(1);

  const before = await readAllTables();
  expect(await store.markRunningRepliesInterrupted()).toBe(0);
  expect(await readAllTables()).toEqual(before);
});

databaseTest('pieces written at the same time get their own numbers', async () => {
  const replyId = await startReply();
  const pieces = Array.from({ length: 20 }, (_, index) => `${index} `);
  const numbers = await Promise.all(pieces.map((piece) => store.appendReplyText(replyId, piece)));
  expect(numbers.sort((a, b) => a - b)).toEqual(pieces.map((_, index) => index + 1));
  await expectReplyRulesToHold(replyId);
});

// The process id of the connection that waits for a lock the given one holds.
async function connectionBlockedBy(holder: PoolClient): Promise<number> {
  const { rows } = await holder.query('select pg_backend_pid() as pid');
  while (true) {
    const blocked = await pool.query(
      'select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
      [rows[0].pid],
    );
    if (blocked.rows[0]) return blocked.rows[0].pid;
  }
}

databaseTest('finishing a tool call waits for the reply before touching the call', async () => {
  const replyId = await startReply();
  const toolCallId = await startToolCall(replyId);
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query('select id from messages where id = $1 for update', [replyId]);
    const finishing = store.finishToolCall({ toolCallId, status: 'done', result: 'ok' });
    await connectionBlockedBy(other);
    // Fails at once if the store already holds the call, which could deadlock with a reply ending.
    await other.query('select id from tool_calls where id = $1 for update nowait', [toolCallId]);
    await other.query('commit');
    expect(await finishing).toBe(2);
  } finally {
    other.release(true);
  }
});

databaseTest('a lost connection fails the operation and the next one works', async () => {
  const replyId = await startReply();
  const before = await readAllTables();
  const socket = new Socket();
  const losingPool = new Pool({
    connectionString: url,
    options: pool.options.options,
    stream: () => socket,
  });
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query('select id from messages where id = $1 for update', [replyId]);
    const appending = expect(
      createStore(losingPool).appendReplyText(replyId, 'lost'),
    ).rejects.toThrow('terminated');
    await connectionBlockedBy(other);
    socket.destroy();
    await appending;
  } finally {
    other.release(true);
    await losingPool.end();
  }
  expect(await readAllTables()).toEqual(before);
  expect(await store.appendReplyText(replyId, 'kept')).toBe(1);
});

databaseTest('operations leave no listeners on the connections they return', async () => {
  const replyId = await startReply();
  await store.appendReplyText(replyId, 'One. ');
  const client = await pool.connect();
  try {
    expect(client.listenerCount('error')).toBe(0);
  } finally {
    client.release();
  }
});

const uploadTime = new Date('2026-12-24T10:00:00.000Z');
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;

/** Saves an unsent file and gives it as a message names it. */
async function saveTestFile(name: string, mediaType: string, content: string | number) {
  const bytes = typeof content === 'number' ? Buffer.alloc(content, 'a') : Buffer.from(content);
  return { id: await store.saveFile({ mediaType, bytes }, uploadTime), name };
}

type NamedFile = { id: string; name: string };

/** Sends the files in a message of their own and ends its reply, so the next one can be sent. */
async function sendFiles(chatId: string, files: NamedFile[], text = 'Look at this') {
  const started = await store.startReply({ ...messageIn(chatId, text), files });
  await store.finishReply({ replyId: started.replyId, status: 'stopped' });
  return started;
}

databaseTest('a file is stored with its bytes unchanged', async () => {
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  const fileId = await store.saveFile({ mediaType: 'image/png', bytes }, uploadTime);
  expect(await store.readFile(fileId)).toEqual({ mediaType: 'image/png', bytes });
  expect(await store.readFile('999')).toBeUndefined();
});

databaseTest('files get their message and name when the message is stored', async () => {
  const chatId = await store.createChat();
  const recipe = await saveTestFile('recipe\0 \ud83d.txt', 'text/plain', 'Leeks');
  const photo = await saveTestFile('photo.png', 'image/png', 'Invented pixels');
  const unsent = await saveTestFile('unsent.txt', 'text/plain', 'Later');
  const input = { ...messageIn(chatId), files: [photo, recipe] };
  const started = await store.startReply(input);

  const cleanedName = 'recipe\ufffd \ufffd.txt';
  expect(started.files).toEqual([
    { name: cleanedName, mediaType: 'text/plain', bytes: Buffer.from('Leeks') },
    { name: 'photo.png', mediaType: 'image/png', bytes: Buffer.from('Invented pixels') },
  ]);
  const { files } = await readAllTables();
  expect(files).toMatchObject([
    { id: recipe.id, message_id: started.userMessageId, name: cleanedName },
    { id: photo.id, message_id: started.userMessageId, name: 'photo.png' },
    { id: unsent.id, message_id: null, name: null },
  ]);
  const messages = await store.readChat(chatId);
  expect(messages?.map((message) => message.files)).toEqual([
    [
      { id: recipe.id, name: cleanedName, mediaType: 'text/plain', sizeBytes: 5 },
      { id: photo.id, name: 'photo.png', mediaType: 'image/png', sizeBytes: 15 },
    ],
    [],
  ]);
});

databaseTest('a file that is unknown, listed twice or already sent is refused', async () => {
  const chatId = await store.createChat();
  const sent = await saveTestFile('sent.txt', 'text/plain', 'Sent');
  await sendFiles(await store.createChat(), [sent]);
  const free = await saveTestFile('free.txt', 'text/plain', 'Free');
  const before = await readAllTables();
  for (const files of [
    [free, { id: '999', name: 'unknown.txt' }],
    [free, free],
    [free, sent],
  ]) {
    const starting = store.startReply({ ...messageIn(chatId), files });
    await expect(starting).rejects.toBeInstanceOf(FileNotFreeError);
    expect(await readAllTables()).toEqual(before);
  }
});

databaseTest('two messages at once cannot both get a file', async () => {
  const file = await saveTestFile('one.txt', 'text/plain', 'One');
  const chatIds = [await store.createChat(), await store.createChat()];
  const attempts = await Promise.allSettled(chatIds.map((chatId) => sendFiles(chatId, [file])));
  expect(attempts.map((attempt) => attempt.status).sort()).toEqual(['fulfilled', 'rejected']);
  const refused = attempts.find((attempt) => attempt.status === 'rejected');
  expect(refused?.reason).toBeInstanceOf(FileNotFreeError);
  expect((await readAllTables()).messages).toHaveLength(2);
});

databaseTest('a repeat has the same files in any order', async () => {
  const chatId = await store.createChat();
  const first = await saveTestFile('first.txt', 'text/plain', 'First');
  const second = await saveTestFile('second.txt', 'text/plain', 'Second');
  const other = await saveTestFile('other.txt', 'text/plain', 'Other');
  const input = { ...messageIn(chatId), files: [first, second] };
  const { replyId } = await store.startReply(input);
  await store.finishReply({ replyId, status: 'done' });
  const withoutFiles = messageIn(chatId);
  const plain = await store.startReply(withoutFiles);
  await store.finishReply({ replyId: plain.replyId, status: 'done' });
  const before = await readAllTables();

  for (const files of [input.files, [second, first]]) {
    const repeated = await store.startReply({ ...input, files });
    expect(repeated).toMatchObject({ replyId, isRepeat: true, files: [] });
  }
  for (const files of [undefined, [first], [first, other], [first, second, other]]) {
    const reused = store.startReply({ ...input, files });
    await expect(reused).rejects.toBeInstanceOf(SendIdReusedError);
  }
  const filesAdded = store.startReply({ ...withoutFiles, files: [other] });
  await expect(filesAdded).rejects.toBeInstanceOf(SendIdReusedError);
  expect(await readAllTables()).toEqual(before);
});

databaseTest('files of a refused or undone start can be sent again', async () => {
  const chatId = await store.createChat();
  const files = [await saveTestFile('list.txt', 'text/plain', 'Tea')];
  const { replyId } = await store.startReply(messageIn(chatId));
  // Makes storing the reply fail, which comes after the files got their message.
  await pool.query("alter table messages add check (model <> 'broken')");
  const before = await readAllTables();

  const whileBusy = store.startReply({ ...messageIn(chatId), files });
  await expect(whileBusy).rejects.toBeInstanceOf(ChatBusyError);
  expect(await readAllTables()).toEqual(before);
  await store.finishReply({ replyId, status: 'done' });

  const ended = await readAllTables();
  const refused = store.startReply({ ...messageIn(chatId), files, refusal: 'No credit' });
  await expect(refused).rejects.toBeInstanceOf(PaidCallRefusedError);
  expect(await readAllTables()).toEqual(ended);
  const undone = store.startReply({ ...messageIn(chatId), files, model: 'broken' });
  await expect(undone).rejects.toThrow('check constraint');
  expect(await readAllTables()).toEqual(ended);

  const started = await store.startReply({ ...messageIn(chatId), files });
  expect(started.files).toMatchObject([{ name: 'list.txt' }]);
});

databaseTest('the text files of one message have a limit together', async () => {
  const chatId = await store.createChat();
  const half = MESSAGE_TEXT_FILE_BYTES_LIMIT / 2;
  const photo = await saveTestFile('photo.png', 'image/png', 10);
  const fitting = [
    await saveTestFile('one.txt', 'text/plain', half),
    await saveTestFile('two.txt', 'text/plain', half),
  ];
  expect((await sendFiles(chatId, [...fitting, photo])).files).toHaveLength(3);
  // The files of the message before do not count.
  await sendFiles(chatId, [await saveTestFile('next.txt', 'text/plain', 1)]);

  const tooLarge = [
    await saveTestFile('three.txt', 'text/plain', half),
    await saveTestFile('four.txt', 'text/plain', half + 1),
  ];
  const before = await readAllTables();
  await expect(sendFiles(chatId, tooLarge)).rejects.toMatchObject({
    constructor: FilesTooLargeError,
    message: 'The text files of one message may be at most 400,000 bytes together',
  });
  expect(await readAllTables()).toEqual(before);
});

databaseTest('the PDF files of a chat have a limit together until it is cleared', async () => {
  const chatId = await store.createChat();
  const pdf = 'application/pdf';
  await sendFiles(await store.createChat(), [await saveTestFile('elsewhere.pdf', pdf, 10)]);
  await saveTestFile('unsent.pdf', pdf, 10);
  const photo = await saveTestFile('photo.png', 'image/png', 10);
  const large = await saveTestFile('large.pdf', pdf, CHAT_PDF_BYTES_LIMIT - 10);
  await sendFiles(chatId, [photo, large]);
  await sendFiles(chatId, [await saveTestFile('small.pdf', pdf, 10)]);

  const oneByte = await saveTestFile('one-byte.pdf', pdf, 1);
  const almostAll = await saveTestFile('almost-all.pdf', pdf, CHAT_PDF_BYTES_LIMIT - 1);
  const messagesBefore = (await readAllTables()).messages;
  await expect(sendFiles(chatId, [oneByte])).rejects.toMatchObject({
    constructor: FilesTooLargeError,
    message: 'The PDF files of a chat may be at most 14 MiB together. Clearing the chat makes room',
  });
  expect((await readAllTables()).messages).toEqual(messagesBefore);
  const { rows } = await pool.query('select message_id, name from files where id = $1', [
    oneByte.id,
  ]);
  expect(rows).toEqual([{ message_id: null, name: null }]);

  await store.clearChat(chatId);
  expect((await sendFiles(chatId, [oneByte, almostAll])).files).toHaveLength(2);
});

databaseTest('an unsent file is removed by the first upload a day later', async () => {
  const saveAt = (milliseconds: number) => {
    const time = new Date(uploadTime.getTime() + milliseconds);
    return store.saveFile({ mediaType: 'text/plain', bytes: Buffer.from('New') }, time);
  };
  const sent = await saveTestFile('sent.txt', 'text/plain', 'Sent');
  await sendFiles(await store.createChat(), [sent]);
  const unsent = await saveTestFile('unsent.txt', 'text/plain', 'Unsent');

  const almostADayLater = await saveAt(DAY_MILLISECONDS - 1);
  expect(await store.readFile(unsent.id)).toBeDefined();
  const aDayLater = await saveAt(DAY_MILLISECONDS);
  expect(await store.readFile(unsent.id)).toBeUndefined();
  expect(await store.readFile(almostADayLater)).toBeDefined();
  await saveAt(100 * DAY_MILLISECONDS);
  expect(await store.readFile(aDayLater)).toBeUndefined();
  expect(await store.readFile(sent.id)).toBeDefined();
});

databaseTest('an upload does not remove an old file that is being sent', async () => {
  const { userMessageId } = await store.startReply(messageIn(await store.createChat()));
  const file = await saveTestFile('old.txt', 'text/plain', 'Old');
  const other = await pool.connect();
  try {
    await other.query('begin');
    const attach = 'update files set message_id = $1, name = $2 where id = $3';
    await other.query(attach, [userMessageId, file.name, file.id]);
    const later = new Date(uploadTime.getTime() + DAY_MILLISECONDS);
    const saving = store.saveFile({ mediaType: 'text/plain', bytes: Buffer.from('New') }, later);
    await connectionBlockedBy(other);
    await other.query('commit');
    await saving;
  } finally {
    other.release(true);
  }
  expect(await store.readFile(file.id)).toBeDefined();
});

databaseTest('the earlier messages name their files', async () => {
  const chatId = await store.createChat();
  await sendFiles(chatId, [await saveTestFile('cleared.txt', 'text/plain', 'Old')]);
  await store.clearChat(chatId);
  const first = await saveTestFile('first.txt', 'text/plain', 'First');
  const second = await saveTestFile('second.png', 'image/png', 'Second');
  await sendFiles(chatId, [second, first], '');
  await sendFiles(chatId, [], 'And now?');

  const { earlier } = await store.startReply(messageIn(chatId));
  expect(earlier).toEqual([
    { role: 'user', text: '', fileNames: ['first.txt', 'second.png'] },
    { role: 'user', text: 'And now?', fileNames: [] },
  ]);
});
