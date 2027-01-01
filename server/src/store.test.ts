import { randomUUID } from 'node:crypto';
import { Socket } from 'node:net';
import { Pool, type PoolClient } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCommandGate } from './command-gate.ts';
import { createCredit } from './credit.ts';
import { applyMigrations } from './migrate.ts';
import type { ModelTotals } from './model.ts';
import {
  APPROVAL_MILLISECONDS,
  CHAT_PDF_BYTES_LIMIT,
  ChatBusyError,
  ChatNotFoundError,
  CommandCannotRunError,
  CommandDecidedError,
  CommandNotFoundError,
  createStore,
  FileNotFreeError,
  FilesTooLargeError,
  MESSAGE_TEXT_FILE_BYTES_LIMIT,
  NothingToCompactError,
  PaidCallRefusedError,
  ReplyEndedError,
  RunChatError,
  SendIdReusedError,
  SHOWN_CHARACTERS,
  type Store,
  WAITING_COMMANDS_LIMIT,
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
/** What a reply without a result costs at least. */
const LEAST_COST_USD = 0.01;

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
  const commands = await pool.query('select * from commands order by id');
  const allowedCommands = await pool.query('select * from allowed_commands order by id');
  return {
    chats: chats.rows,
    messages: messages.rows,
    toolCalls: toolCalls.rows,
    events: events.rows,
    files: files.rows,
    commands: commands.rows,
    allowedCommands: allowedCommands.rows,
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
    cost_usd: String(LEAST_COST_USD),
    cost_is_estimate: true,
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
  const rest = { title: null, beganWithFilesAlone: false, archivedAt: null };
  expect(await store.listChats()).toEqual([
    { id: longId, firstWords: '\u{1F600}'.repeat(80), hasRunningReply: true, createdAt, ...rest },
    { id: emptyId, firstWords: '', hasRunningReply: false, createdAt, ...rest },
  ]);
});

/** Whether the list says of this chat that it began with files alone. */
async function beganWithFilesAlone(chatId: string): Promise<boolean | undefined> {
  const listed = await store.listChats();
  return listed.find((chat) => chat.id === chatId)?.beganWithFilesAlone;
}

databaseTest('a chat that began with files alone', async () => {
  // A message of blanks beside a file is one without words, as the page shows it.
  for (const text of ['', ' \t\n\u00a0\u3000\ufeff ']) {
    const chatId = await store.createChat();
    await sendFiles(chatId, [await saveTestFile('list.txt', 'text/plain', 'Beans')], text);
    expect(await beganWithFilesAlone(chatId)).toBe(true);
  }
});

databaseTest('an empty chat did not begin with files', async () => {
  const chatId = await store.createChat();
  expect(await beganWithFilesAlone(chatId)).toBe(false);
});

databaseTest('blanks without a file', async () => {
  const chatId = await store.createChat();
  await store.finishReply({ replyId: await startReplyIn(chatId, '  '), status: 'done' });
  expect(await beganWithFilesAlone(chatId)).toBe(false);
  // Nor does a file that a later message has.
  await sendFiles(chatId, [await saveTestFile('list.txt', 'text/plain', 'Beans')]);
  expect(await beganWithFilesAlone(chatId)).toBe(false);
});

databaseTest('files with words', async () => {
  const chatId = await store.createChat();
  await sendFiles(chatId, [await saveTestFile('list.txt', 'text/plain', 'Beans')]);
  expect(await beganWithFilesAlone(chatId)).toBe(false);
});

databaseTest('a later message of files alone', async () => {
  const chatId = await store.createChat();
  await store.finishReply({ replyId: await startReplyIn(chatId), status: 'done' });
  await sendFiles(chatId, [await saveTestFile('list.txt', 'text/plain', 'Beans')], '');
  expect(await beganWithFilesAlone(chatId)).toBe(false);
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
      commands: [],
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
      commands: [],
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
  // Both replies ended without a session.
  expect(await store.readCostSince(new Date(0))).toBeCloseTo(0.75 + 2 * LEAST_COST_USD, 10);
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

databaseTest('a step keeps its call id', async () => {
  const replyId = await startReply();
  const call = { replyId, name: 'Bash', input: {}, textPosition: 0 };
  const { toolCallId } = await store.startToolCall({ ...call, callId: 'call-1' });
  expect(await readToolCall(toolCallId)).toMatchObject({ call_id: 'call-1' });
  const withoutId = await store.startToolCall(call);
  expect(await readToolCall(withoutId.toolCallId)).toMatchObject({ call_id: null });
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
    name: 'startReply with a file',
    prepare: async () => {
      const files = [await saveTestFile('list.txt', 'text/plain', 'Tea')];
      const input = { ...messageIn(await store.createChat()), files };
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
        // The first start has the new session, so a repeat starts none.
        expected: { ...first, newSessionId: undefined, isRepeat: true },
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
    name: 'deleteChat',
    prepare: async () => {
      const { chatId } = await waitingCommand();
      const replyId = await startReplyIn(chatId);
      await startToolCall(replyId);
      await store.finishReply({ replyId, status: 'done', session });
      return { run: (failing) => failing.deleteChat(chatId) };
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
  {
    name: 'addWaitingCommand',
    prepare: async () => {
      const chatId = await store.createChat();
      const request = commandIn(chatId, await startReplyIn(chatId));
      const expected = { commandId: expect.any(String) };
      return { run: (failing) => failing.addWaitingCommand(request), expected };
    },
  },
  {
    name: 'allowCommand',
    prepare: async () => {
      const { chatId, commandId } = await waitingCommand();
      const input = { chatId, commandId, alwaysAllow: true, now: decisionTime };
      return { run: (failing) => failing.allowCommand(input) };
    },
  },
  {
    name: 'denyCommand',
    prepare: async () => {
      const { commandId } = await waitingCommand();
      return { run: (failing) => failing.denyCommand(commandId, decisionTime) };
    },
  },
  {
    name: 'noteCodeRead',
    prepare: async () => {
      const chatId = await store.createChat();
      const replyId = await startReplyIn(chatId);
      return { run: (failing) => failing.noteCodeRead({ chatId, replyId }), expected: true };
    },
  },
  {
    name: 'noteOtherText',
    prepare: async () => {
      const chatId = await store.createChat();
      const replyId = await startReplyIn(chatId);
      return { run: (failing) => failing.noteOtherText({ chatId, replyId }), expected: true };
    },
  },
  {
    name: 'clearChat of a chat that read code',
    prepare: async () => {
      const chatId = await chatThatReadCode();
      return { run: (failing) => failing.clearChat(chatId) };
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

databaseTest('a tool call taken back keeps the result it had', async () => {
  for (const status of ['done', 'failed'] as const) {
    const replyId = await startReply();
    const toolCallId = await startToolCall(replyId);
    await store.finishToolCall({ toolCallId, status, result: 'first' });
    const { finished_at: finishedAt } = await readToolCall(toolCallId);

    expect(await store.finishToolCall({ toolCallId, status: 'taken_back', result: '' })).toBe(3);
    expect(await readToolCall(toolCallId)).toMatchObject({
      status: 'taken_back',
      result: 'first',
      finished_at: finishedAt,
    });
    expect((await readEvents(replyId)).at(-1)).toMatchObject({
      number: 3,
      kind: 'tool_call_finished',
      payload: { id: toolCallId, status: 'taken_back', result: 'first' },
    });
  }
});

databaseTest('a tool call taken back while it runs has no result and stays so', async () => {
  const replyId = await startReply();
  const toolCallId = await startToolCall(replyId);
  await store.finishToolCall({ toolCallId, status: 'taken_back', result: '' });
  expect(await readToolCall(toolCallId)).toMatchObject({
    status: 'taken_back',
    result: null,
    finished_at: expect.any(Date),
  });

  const before = await readAllTables();
  for (const status of ['done', 'taken_back'] as const) {
    await expect(store.finishToolCall({ toolCallId, status, result: 'late' })).rejects.toThrow(
      `Tool call ${toolCallId} is taken_back`,
    );
  }
  expect(await readAllTables()).toEqual(before);

  await store.finishReply({ replyId, status: 'done' });
  expect(await readToolCall(toolCallId)).toMatchObject({ status: 'taken_back' });
});

databaseTest('a tool call taken back after its reply ended is refused', async () => {
  const replyId = await startReply();
  const finishedId = await startToolCall(replyId);
  await store.finishToolCall({ toolCallId: finishedId, status: 'done', result: 'ok' });
  const openId = await startToolCall(replyId);
  await store.finishReply({ replyId, status: 'stopped' });
  const before = await readAllTables();
  const takeBack = (toolCallId: string) =>
    store.finishToolCall({ toolCallId, status: 'taken_back', result: '' });
  await expect(takeBack(finishedId)).rejects.toThrow(`Reply ${replyId} is stopped`);
  await expect(takeBack(openId)).rejects.toThrow(`Tool call ${openId} is interrupted`);
  expect(await readAllTables()).toEqual(before);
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
      cost_usd: String(LEAST_COST_USD),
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

const decisionTime = new Date('2026-12-24T12:00:00.000Z');

function afterDecision(milliseconds: number): Date {
  return new Date(decisionTime.getTime() + milliseconds);
}

const commandInput = { command: 'rm old.txt', description: 'Remove the old list', timeout: 1000 };

function commandIn(chatId: string, replyId: string) {
  return {
    chatId,
    replyId,
    callId: 'call-1',
    input: commandInput,
    command: commandInput.command,
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete' as const,
    isCodeNoted: false,
  };
}

const sudoRequest = {
  input: { command: 'sudo reboot' },
  command: 'sudo reboot',
  isSudo: true,
  waitsBecause: 'sudo' as const,
};

const protectedRequest = {
  input: { command: 'docker stop n8n' },
  command: 'docker stop n8n',
  protectedService: 'n8n',
  waitsBecause: 'protected_service' as const,
};

type CommandRequest = Parameters<Store['addWaitingCommand']>[0];

async function addWaiting(request: CommandRequest): Promise<string> {
  const added = await store.addWaitingCommand(request);
  if ('refused' in added) throw new Error(added.refused);
  return added.commandId;
}

/** A command of an ended reply, in a chat of its own. */
async function waitingCommand(request: Partial<CommandRequest> = {}) {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const commandId = await addWaiting({ ...commandIn(chatId, replyId), ...request });
  await store.finishReply({ replyId, status: 'done' });
  return { chatId, replyId, commandId };
}

/** A command allowed at `decisionTime`, with the reply that may run it. */
async function allowedCommand(request: Partial<CommandRequest> = {}) {
  const { chatId, commandId } = await waitingCommand(request);
  const allowed = await store.allowCommand({
    chatId,
    commandId,
    alwaysAllow: false,
    now: decisionTime,
  });
  return { chatId, commandId, replyId: allowed.replyId };
}

async function readCommand(id: string) {
  const { rows } = await pool.query('select * from commands where id = $1', [id]);
  return rows[0];
}

databaseTest('a command waits', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const request = { ...commandIn(chatId, replyId), ...protectedRequest };
  const input = { ...protectedRequest.input, description: 'Stop it', timeout: 5 };
  const commandId = await addWaiting({ ...request, input });

  expect(await readCommand(commandId)).toEqual({
    id: commandId,
    chat_id: chatId,
    reply_id: replyId,
    call_id: 'call-1',
    input: { command: 'docker stop n8n', timeout: 5 },
    command: 'docker stop n8n',
    is_sudo: false,
    protected_service: 'n8n',
    waits_because: 'protected_service',
    chat_had_read_code: false,
    status: 'waiting',
    created_at: expect.any(Date),
    decided_at: null,
    used_at: null,
    used_by_reply_id: null,
    used_by_call_id: null,
  });
  expect(await readEvents(replyId)).toEqual([
    { number: 1, kind: 'command_waiting', payload: { commandId } },
  ]);
  await expectReplyRulesToHold(replyId);
});

databaseTest('a command waits once for each input of a chat', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const request = commandIn(chatId, replyId);
  const reworded = { ...request, input: { ...commandInput, description: 'Tidy up' } };
  // Two calls at once would both find that no such command waits.
  const [commandId, sameId] = await Promise.all([addWaiting(request), addWaiting(reworded)]);
  expect(sameId).toBe(commandId);
  await store.finishReply({ replyId, status: 'done' });
  const nextReplyId = await startReplyIn(chatId);
  const before = await readAllTables();
  expect(await addWaiting({ ...reworded, replyId: nextReplyId })).toBe(commandId);
  expect(await readAllTables()).toEqual(before);

  const slower = { ...request, input: { ...commandInput, timeout: 2000 } };
  expect(await addWaiting({ ...slower, replyId: nextReplyId })).not.toBe(commandId);
  const { commandId: otherChatsId } = await waitingCommand();
  expect(otherChatsId).not.toBe(commandId);
  // One that was decided does not wait any more.
  await store.denyCommand(commandId ?? '', decisionTime);
  expect(await addWaiting({ ...request, replyId: nextReplyId })).not.toBe(commandId);
});

databaseTest('a command waits once, also when another reply of the chat asks', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  await store.finishReply({ replyId, status: 'stopped' });
  const nextReplyId = await startReplyIn(chatId);
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query('select id from chats where id = $1 for update', [chatId]);
    const added = await other.query(
      `insert into commands
         (chat_id, reply_id, call_id, input, command, is_sudo, waits_because, status)
       values ($1, $2, 'call-1', '{"command": "rm old.txt", "timeout": 1000}', 'rm old.txt',
         false, 'delete', 'waiting') returning id`,
      [chatId, replyId],
    );
    const adding = addWaiting(commandIn(chatId, nextReplyId));
    await connectionBlockedBy(other);
    await other.query('commit');
    expect(await adding).toBe(added.rows[0].id);
  } finally {
    other.release(true);
  }
});

databaseTest('a command waits only while its reply has room', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const requestFor = (command: string) => ({
    ...commandIn(chatId, replyId),
    input: { command },
    command,
  });
  const ids: string[] = [];
  for (let number = 1; number <= WAITING_COMMANDS_LIMIT; number += 1) {
    ids.push(await addWaiting(requestFor(`rm ${number}.txt`)));
  }
  expect(ids).toHaveLength(10);
  const before = await readAllTables();
  const refused = { refused: 'too_many_waiting' };
  expect(await store.addWaitingCommand(requestFor('rm 11.txt'))).toEqual(refused);
  expect(await store.addWaitingCommand(requestFor('rm 1.txt'))).toEqual({ commandId: ids[0] });
  expect(await readAllTables()).toEqual(before);

  await store.denyCommand(ids[0] ?? '', decisionTime);
  await addWaiting(requestFor('rm 11.txt'));
  await store.finishReply({ replyId, status: 'done' });
  // Another reply has its own ten.
  const nextReplyId = await startReplyIn(chatId);
  await addWaiting({ ...requestFor('rm 12.txt'), replyId: nextReplyId });
});

databaseTest('a command waits without an event when its reply has ended', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  await store.finishReply({ replyId, status: 'stopped' });
  const commandId = await addWaiting(commandIn(chatId, replyId));
  expect(await readCommand(commandId)).toMatchObject({ status: 'waiting' });
  expect(await readEvents(replyId)).toHaveLength(1);
  await expectReplyRulesToHold(replyId);

  const otherChatId = await store.createChat();
  await expect(addWaiting(commandIn(otherChatId, replyId))).rejects.toThrow('does not exist');
});

// The other order could deadlock, because the end of a reply holds the reply and then the chat.
databaseTest('a command waits for the lock of its reply before that of its chat', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query('select id from messages where id = $1 for update', [replyId]);
    const adding = addWaiting(commandIn(chatId, replyId));
    await connectionBlockedBy(other);
    await other.query('select id from chats where id = $1 for update nowait', [chatId]);
    await other.query('commit');
    await adding;
  } finally {
    other.release(true);
  }
});

// Storing the use of a command checks its foreign keys, which locks the chat and then the reply.
databaseTest('a command waits without blocking a use in the same reply', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query('select id from chats where id = $1 for key share', [chatId]);
    const adding = addWaiting(commandIn(chatId, replyId));
    await connectionBlockedBy(other);
    await other.query('select id from messages where id = $1 for key share nowait', [replyId]);
    await other.query('commit');
    await adding;
  } finally {
    other.release(true);
  }
});

databaseTest('an input is stored without its own description only', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const inputs = [
    { given: { a: { description: 'kept' } }, stored: { a: { description: 'kept' } } },
    { given: ['description'], stored: ['description'] },
    { given: 'description', stored: 'description' },
    { given: undefined, stored: null },
  ];
  for (const { given, stored } of inputs) {
    const commandId = await addWaiting({ ...commandIn(chatId, replyId), input: given });
    expect((await readCommand(commandId)).input).toEqual(stored);
  }
});

databaseTest('allowing a command starts a reply that can run it', async () => {
  const chatId = await store.createChat();
  const choice = { model: 'opus', effort: 'low' };
  const asking = await store.startReply({ ...messageIn(chatId, 'Tidy up'), ...choice });
  const commandId = await addWaiting(commandIn(chatId, asking.replyId));
  await store.finishReply({ replyId: asking.replyId, status: 'done' });
  // A later reply with another model does not change the choice.
  await store.finishReply({ replyId: await startReplyIn(chatId, 'Thanks'), status: 'done' });
  const messagesBefore = (await readAllTables()).messages;

  const allowed = await store.allowCommand({
    chatId,
    commandId,
    alwaysAllow: false,
    now: decisionTime,
  });
  expect(allowed).toEqual({
    replyId: expect.any(String),
    chatId,
    sessionId: undefined,
    newSessionId: expect.any(String),
    ...choice,
    earlier: [
      { role: 'user', text: 'Tidy up', fileNames: [] },
      { role: 'user', text: 'Thanks', fileNames: [] },
    ],
    command: 'rm old.txt',
    input: { command: 'rm old.txt', timeout: 1000 },
  });
  const { messages, allowedCommands } = await readAllTables();
  expect(messages.slice(0, -1)).toEqual(messagesBefore);
  const started = { id: allowed.replyId, role: 'assistant', status: 'running', ...choice };
  expect(messages.at(-1)).toMatchObject(started);
  expect(allowedCommands).toEqual([]);
  expect(await readCommand(commandId)).toMatchObject({
    status: 'allowed',
    decided_at: decisionTime,
    used_at: null,
  });
});

databaseTest('allowing a command in a chat with a session tells nothing again', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const commandId = await addWaiting(commandIn(chatId, replyId));
  await store.finishReply({ replyId, status: 'done', session });
  const allowed = await store.allowCommand({
    chatId,
    commandId,
    alwaysAllow: false,
    now: decisionTime,
  });
  expect(allowed).toMatchObject({ sessionId: 'session-1', earlier: [] });
});

databaseTest('allowing a command that cannot be allowed changes nothing', async () => {
  const decision = { alwaysAllow: false, now: decisionTime };
  async function expectRefused(input: Parameters<Store['allowCommand']>[0], error: unknown) {
    const before = await readAllTables();
    await expect(store.allowCommand(input)).rejects.toBeInstanceOf(error);
    expect(await readAllTables()).toEqual(before);
  }

  await expectRefused(
    { ...decision, chatId: await store.createChat(), commandId: '999' },
    CommandNotFoundError,
  );
  const denied = await waitingCommand();
  await store.denyCommand(denied.commandId, decisionTime);
  await expectRefused({ ...decision, ...denied }, CommandDecidedError);
  const sudo = await waitingCommand(sudoRequest);
  await expectRefused({ ...decision, ...sudo }, CommandCannotRunError);

  const guarded = await waitingCommand(protectedRequest);
  await expectRefused({ ...decision, ...guarded, alwaysAllow: true }, CommandCannotRunError);
  await expectRefused({ ...decision, ...guarded, refusal: 'No credit' }, PaidCallRefusedError);
  await store.allowCommand({ ...decision, ...guarded });

  const busy = await waitingCommand();
  await startReplyIn(busy.chatId);
  await expectRefused({ ...decision, ...busy }, ChatBusyError);
});

databaseTest('a command is not allowed with the id of another chat', async () => {
  const { chatId, commandId } = await waitingCommand();
  const other = await waitingCommand();
  const before = await readAllTables();
  const decision = { commandId, alwaysAllow: true, now: decisionTime };
  const allowing = store.allowCommand({ ...decision, chatId: other.chatId });
  await expect(allowing).rejects.toBeInstanceOf(CommandNotFoundError);
  expect(await readAllTables()).toEqual(before);
  expect(await store.allowCommand({ ...decision, chatId })).toMatchObject({ chatId });
});

databaseTest('a decided command names the reply its chat has running', async () => {
  const { chatId, commandId, replyId } = await allowedCommand();
  // A reply that runs in another chat is not named.
  await startReply();
  const allow = () =>
    store.allowCommand({ chatId, commandId, alwaysAllow: false, now: decisionTime });
  await expect(allow()).rejects.toMatchObject({ runningReplyId: replyId });
  await store.finishReply({ replyId, status: 'done' });
  await expect(allow()).rejects.toMatchObject({ runningReplyId: undefined });
});

databaseTest('allowing a command is undone when its reply cannot be stored', async () => {
  const { chatId, commandId } = await waitingCommand();
  await pool.query("alter table messages add check (status <> 'running')");
  const before = await readAllTables();
  const allowing = store.allowCommand({ chatId, commandId, alwaysAllow: true, now: decisionTime });
  await expect(allowing).rejects.toThrow('check constraint');
  expect(await readAllTables()).toEqual(before);
  expect(await readCommand(commandId)).toMatchObject({ status: 'waiting' });
  expect(before.allowedCommands).toEqual([]);
});

databaseTest('allowing a command twice at once starts one reply', async () => {
  const { chatId, commandId } = await waitingCommand();
  const allow = () =>
    store.allowCommand({ chatId, commandId, alwaysAllow: false, now: decisionTime });
  const attempts = await Promise.allSettled([allow(), allow()]);
  const refused = attempts.filter((attempt) => attempt.status === 'rejected');
  expect(refused).toHaveLength(1);
  expect(refused[0]?.reason).toBeInstanceOf(CommandDecidedError);
});

databaseTest('allowing a command waits for a decision that is being stored', async () => {
  const { chatId, commandId } = await waitingCommand();
  const other = await pool.connect();
  try {
    await other.query('begin');
    const deny = "update commands set status = 'denied', decided_at = now() where id = $1";
    await other.query(deny, [commandId]);
    const allowing = expect(
      store.allowCommand({ chatId, commandId, alwaysAllow: false, now: decisionTime }),
    ).rejects.toBeInstanceOf(CommandDecidedError);
    await connectionBlockedBy(other);
    await other.query('commit');
    await allowing;
  } finally {
    other.release(true);
  }
});

databaseTest('an approval is used once', async () => {
  const { chatId, commandId, replyId } = await allowedCommand();
  const input = { ...commandInput, description: 'In other words' };
  const now = afterDecision(1000);
  const use = (callId: string) => store.useApproval({ chatId, replyId, callId, input, now });
  const results = await Promise.all([use('call-2'), use('call-3')]);
  expect([...results].sort()).toEqual([false, true]);
  expect(await readCommand(commandId)).toMatchObject({
    status: 'used',
    decided_at: decisionTime,
    used_at: now,
    used_by_reply_id: replyId,
    used_by_call_id: results[0] ? 'call-2' : 'call-3',
  });
  expect(await use('call-4')).toBe(false);
});

databaseTest('an approval is used once, also while another use is being stored', async () => {
  const { chatId, commandId, replyId } = await allowedCommand();
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query(
      `update commands set status = 'used', used_at = now(), used_by_reply_id = $2,
         used_by_call_id = 'call-2' where id = $1`,
      [commandId, replyId],
    );
    const use = { chatId, replyId, callId: 'call-3', input: commandInput, now: decisionTime };
    const using = store.useApproval(use);
    await connectionBlockedBy(other);
    await other.query('commit');
    expect(await using).toBe(false);
  } finally {
    other.release(true);
  }
  expect(await readCommand(commandId)).toMatchObject({ used_by_call_id: 'call-2' });
});

databaseTest('an approval is used once for the same input in the same chat', async () => {
  const { chatId, replyId } = await allowedCommand();
  const use = { chatId, replyId, callId: 'call-2', input: commandInput, now: decisionTime };
  const before = await readAllTables();
  const otherInputs = [
    { ...commandInput, command: 'rm  old.txt' },
    { ...commandInput, timeout: 1001 },
    { command: commandInput.command },
    { ...commandInput, run_in_background: false },
    [commandInput],
    undefined,
  ];
  for (const input of otherInputs) {
    expect(await store.useApproval({ ...use, input })).toBe(false);
  }
  expect(await store.useApproval({ ...use, chatId: await store.createChat() })).toBe(false);
  expect((await readAllTables()).commands).toEqual(before.commands);
  expect(await store.useApproval(use)).toBe(true);
});

// Both are stored as U+FFFD, which is what the user saw and allowed.
const REPLACED_CHARACTERS = [
  { name: 'a NUL', character: '\0' },
  { name: 'half a character', character: '\ud83d' },
];

databaseTest.each(REPLACED_CHARACTERS)(
  'an approval is not used by a command with $name in place of U+FFFD',
  async ({ character }) => {
    const command = 'rm a\ufffdb';
    const { chatId, commandId } = await waitingCommand({ input: { command }, command });
    const { replyId } = await store.allowCommand({
      chatId,
      commandId,
      alwaysAllow: true,
      now: decisionTime,
    });
    const use = { chatId, replyId, callId: 'call-2', now: decisionTime };
    const otherCommand = `rm a${character}b`;
    const otherInput = { command: otherCommand };
    const before = await readAllTables();
    expect(await store.useApproval({ ...use, input: otherInput })).toBe(false);
    const uses = [
      { input: otherInput, command: otherCommand },
      { input: otherInput, command },
      { input: { command }, command: otherCommand },
    ];
    for (const other of uses) {
      expect(await store.useAllowedCommand({ ...use, ...other })).toBe(false);
    }
    expect(await readAllTables()).toEqual(before);

    // The description is not compared, so its characters do not count.
    const input = { command, description: character };
    expect(await store.useApproval({ ...use, input })).toBe(true);
    expect(await store.useAllowedCommand({ ...use, input, command })).toBe(true);
  },
);

databaseTest('an approval is used once by a call without an input', async () => {
  const { chatId, replyId } = await allowedCommand({ input: undefined });
  const use = { chatId, replyId, callId: 'call-2', input: undefined, now: decisionTime };
  expect(await store.useApproval(use)).toBe(true);
  expect(await store.useApproval(use)).toBe(false);
});

databaseTest('an approval is used once within five minutes', async () => {
  expect(APPROVAL_MILLISECONDS).toBe(5 * 60 * 1000);
  const { chatId, commandId, replyId } = await allowedCommand();
  const useAt = (now: Date) =>
    store.useApproval({ chatId, replyId, callId: 'call-2', input: commandInput, now });
  expect(await useAt(afterDecision(-1))).toBe(false);
  expect(await useAt(afterDecision(APPROVAL_MILLISECONDS))).toBe(false);
  expect(await readCommand(commandId)).toMatchObject({ status: 'allowed' });
  expect(await useAt(afterDecision(APPROVAL_MILLISECONDS - 1))).toBe(true);

  const other = await allowedCommand();
  const use = { ...other, callId: 'call-2', input: commandInput };
  expect(await store.useApproval({ ...use, now: decisionTime })).toBe(true);
});

databaseTest('an approval is used once, the oldest first', async () => {
  const first = await allowedCommand();
  const { chatId } = first;
  const second = await addWaiting(commandIn(chatId, first.replyId));
  await store.finishReply({ replyId: first.replyId, status: 'done' });
  const { replyId } = await store.allowCommand({
    chatId,
    commandId: second,
    alwaysAllow: false,
    now: decisionTime,
  });
  // Moves the row behind the other one in the table and its index, so only its id is still first.
  const move = 'update commands set chat_id = $1 where id = $2';
  await pool.query(move, [await store.createChat(), first.commandId]);
  await pool.query(move, [chatId, first.commandId]);
  const use = { chatId, replyId, callId: 'call-2', input: commandInput, now: decisionTime };
  expect(await store.useApproval(use)).toBe(true);
  expect(await readCommand(first.commandId)).toMatchObject({ status: 'used' });
  expect(await readCommand(second)).toMatchObject({ status: 'allowed' });
  expect(await store.useApproval(use)).toBe(true);
  expect(await readCommand(second)).toMatchObject({ status: 'used' });
});

databaseTest('always allow lets the exact command run in every chat', async () => {
  const asked = await waitingCommand();
  await store.allowCommand({ ...asked, alwaysAllow: true, now: decisionTime });
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const use = { chatId, replyId, callId: 'call-2', input: commandInput, command: 'rm old.txt' };
  const before = await readAllTables();
  for (const command of ['rm old.txt ', 'rm OLD.txt', 'rm', '']) {
    expect(await store.useAllowedCommand({ ...use, command })).toBe(false);
  }
  expect(await readAllTables()).toEqual(before);

  expect(await store.useAllowedCommand(use)).toBe(true);
  expect((await readAllTables()).commands.at(-1)).toMatchObject({
    chat_id: chatId,
    reply_id: replyId,
    call_id: 'call-2',
    input: { command: 'rm old.txt', timeout: 1000 },
    command: 'rm old.txt',
    is_sudo: false,
    protected_service: null,
    waits_because: null,
    status: 'always_allowed',
    decided_at: null,
    used_at: expect.any(Date),
    used_by_reply_id: replyId,
    used_by_call_id: 'call-2',
  });
  expect(await store.useAllowedCommand(use)).toBe(true);
});

databaseTest('always allow keeps a long command once', async () => {
  // Different characters, because Postgres would compress a repeated one to a short text.
  const characters = Array.from({ length: 10_000 }, (_, index) =>
    String.fromCodePoint(0x4e00 + index),
  );
  const command = characters.join('');
  const request = { input: { command }, command };
  const allowed = await allowedCommand(request);
  const use = { ...allowed, callId: 'call-2', ...request };
  expect(await store.useAllowedCommand(use)).toBe(false);
  for (let count = 0; count < 2; count += 1) {
    const { chatId, commandId } = await waitingCommand(request);
    await store.allowCommand({ chatId, commandId, alwaysAllow: true, now: decisionTime });
  }
  expect((await readAllTables()).allowedCommands).toMatchObject([{ command }]);
  expect(await store.useAllowedCommand(use)).toBe(true);
});

databaseTest('always allow is listed and undone', async () => {
  expect(await store.listAlwaysAllowedCommands()).toEqual([]);
  const asked = await waitingCommand();
  await store.allowCommand({ ...asked, alwaysAllow: true, now: decisionTime });
  const other = await waitingCommand({ input: { command: 'rm b.txt' }, command: 'rm b.txt' });
  await store.allowCommand({ ...other, alwaysAllow: true, now: decisionTime });
  // A changed row lies after the others, so the list is not in order by chance.
  await pool.query("update allowed_commands set created_at = now() where command = 'rm old.txt'");
  const [first, second, ...rest] = await store.listAlwaysAllowedCommands();
  expect(first).toEqual({
    id: expect.any(String),
    command: 'rm old.txt',
    createdAt: expect.any(Date),
  });
  expect(second?.command).toBe('rm b.txt');
  expect(rest).toEqual([]);

  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const use = { chatId, replyId, callId: 'call-2', input: commandInput, command: 'rm old.txt' };
  expect(await store.useAllowedCommand(use)).toBe(true);
  expect(await store.removeAlwaysAllowedCommand(first?.id ?? '')).toBe(true);
  expect(await store.useAllowedCommand(use)).toBe(false);
  expect(await store.listAlwaysAllowedCommands()).toEqual([second]);
  expect(await store.removeAlwaysAllowedCommand(first?.id ?? '')).toBe(false);
});

databaseTest('a read chat holds its commands', async () => {
  const chatId = await store.createChat();
  const askingId = await startReplyIn(chatId);
  const longCommand = `rm ${'x'.repeat(SHOWN_CHARACTERS)}`;
  const input = { command: longCommand, timeout: 5000 };
  const request = { ...commandIn(chatId, askingId), input };
  const allowedId = await addWaiting({ ...request, command: longCommand });
  const sudoId = await addWaiting({ ...request, ...sudoRequest, callId: 'call-4' });
  const protectedId = await addWaiting({ ...request, ...protectedRequest, callId: 'call-5' });
  // The same call id in the reply that asked is another step.
  const step = { name: 'Bash', input: request.input, textPosition: 0, callId: 'call-2' };
  await store.startToolCall({ ...step, replyId: askingId });
  const askingStep = await store.startToolCall({ ...step, replyId: askingId, callId: 'call-1' });
  await store.finishReply({ replyId: askingId, status: 'done' });
  await store.denyCommand(protectedId, decisionTime);
  async function readCommands() {
    const messages = (await store.readChat(chatId)) ?? [];
    return messages.map((message) => message.commands);
  }

  const waiting = {
    id: allowedId,
    replyId: askingId,
    askedByToolCallId: askingStep.toolCallId,
    command: longCommand,
    timeout: 5000,
    status: 'waiting',
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete',
    warning: null,
    cannotRunMessage: null,
    canAlwaysAllow: true,
    isAlwaysAllowed: false,
    explanation: null,
    usedByToolCallId: null,
    loopClosed: null,
    createdAt: (await readCommand(allowedId)).created_at,
    decidedAt: null,
  };
  const others = [
    {
      ...waiting,
      id: sudoId,
      askedByToolCallId: null,
      command: 'sudo reboot',
      timeout: null,
      isSudo: true,
      waitsBecause: 'sudo',
      cannotRunMessage: 'Gengar has no sudo helper yet',
      canAlwaysAllow: false,
      createdAt: (await readCommand(sudoId)).created_at,
    },
    {
      ...waiting,
      id: protectedId,
      askedByToolCallId: null,
      command: 'docker stop n8n',
      timeout: null,
      status: 'denied',
      protectedService: 'n8n',
      waitsBecause: 'protected_service',
      warning: 'This command touches n8n, a protected service',
      canAlwaysAllow: false,
      createdAt: (await readCommand(protectedId)).created_at,
      decidedAt: decisionTime,
    },
  ];
  expect(await readCommands()).toEqual([[], [waiting, ...others]]);

  const decision = { chatId, commandId: allowedId, alwaysAllow: true, now: decisionTime };
  const { replyId } = await store.allowCommand(decision);
  const allowed = {
    ...waiting,
    status: 'allowed',
    isAlwaysAllowed: true,
    decidedAt: decisionTime,
  };
  expect(await readCommands()).toEqual([[], [allowed, ...others], []]);

  const use = { chatId, replyId, callId: 'call-2', input: request.input, now: decisionTime };
  expect(await store.useApproval(use)).toBe(true);
  const used = { ...allowed, status: 'used' };
  expect(await readCommands()).toEqual([[], [used, ...others], []]);

  // Another step of the reply, which used nothing.
  await store.startToolCall({ ...step, replyId, callId: 'call-1' });
  const { toolCallId } = await store.startToolCall({ ...step, replyId });
  await store.useAllowedCommand({ ...use, callId: 'call-3', command: longCommand });
  const alwaysAllowed = {
    ...waiting,
    id: expect.any(String),
    replyId,
    // The step of this call was never stored.
    askedByToolCallId: null,
    status: 'always_allowed',
    waitsBecause: null,
    isAlwaysAllowed: true,
    createdAt: expect.any(Date),
  };
  expect(await readCommands()).toEqual([
    [],
    [{ ...used, usedByToolCallId: toolCallId }, ...others],
    [alwaysAllowed],
  ]);
});

/** What the read of a chat says of each of its commands, by status. */
async function readIsAlwaysAllowed(chatId: string) {
  const messages = (await store.readChat(chatId)) ?? [];
  const commands = messages.flatMap((message) => message.commands);
  return commands.map(({ status, isAlwaysAllowed }) => ({ status, isAlwaysAllowed }));
}

/** Allows a command with this text for always, in a chat of its own. */
async function alwaysAllow(command: string) {
  const waiting = await waitingCommand({ command, input: { command } });
  await store.allowCommand({ ...waiting, alwaysAllow: true, now: decisionTime });
}

databaseTest('a listed text is always allowed', async () => {
  const { chatId } = await waitingCommand();
  // Another text on the list says nothing of this one.
  await alwaysAllow('rm other.txt');
  expect(await readIsAlwaysAllowed(chatId)).toEqual([
    { status: 'waiting', isAlwaysAllowed: false },
  ]);
  // Allowed in another chat, and it holds in every one.
  await alwaysAllow(commandInput.command);
  expect(await readIsAlwaysAllowed(chatId)).toEqual([{ status: 'waiting', isAlwaysAllowed: true }]);
});

databaseTest('a removed text is no longer always allowed', async () => {
  const { chatId, commandId } = await waitingCommand();
  await store.allowCommand({ chatId, commandId, alwaysAllow: true, now: decisionTime });
  expect(await readIsAlwaysAllowed(chatId)).toEqual([{ status: 'allowed', isAlwaysAllowed: true }]);
  const [entry] = await store.listAlwaysAllowedCommands();
  expect(await store.removeAlwaysAllowedCommand(`${entry?.id}`)).toBe(true);
  expect(await readIsAlwaysAllowed(chatId)).toEqual([
    { status: 'allowed', isAlwaysAllowed: false },
  ]);
});

databaseTest.each([
  ['a sudo command', sudoRequest],
  ['a command on a protected service', protectedRequest],
])('%s is never always allowed', async (_name, request) => {
  const { chatId } = await waitingCommand(request);
  // The server never puts such a text on the list itself.
  await pool.query('insert into allowed_commands (command) values ($1)', [request.command]);
  expect(await readIsAlwaysAllowed(chatId)).toEqual([
    { status: 'waiting', isAlwaysAllowed: false },
  ]);
});

databaseTest('a text that differs by one blank is not always allowed', async () => {
  const { chatId } = await waitingCommand();
  for (const command of ['rm  old.txt', 'rm old.txt ', ' rm old.txt', 'RM old.txt']) {
    await alwaysAllow(command);
  }
  expect(await readIsAlwaysAllowed(chatId)).toEqual([
    { status: 'waiting', isAlwaysAllowed: false },
  ]);
});

databaseTest('isAlwaysAllowed for each status', async () => {
  const { chatId, commandId, replyId } = await allowedCommand();
  const input = { command: commandInput.command, timeout: 2000 };
  const request = { ...commandIn(chatId, replyId), input };
  await store.denyCommand(await addWaiting({ ...request, callId: 'call-2' }), decisionTime);
  await addWaiting({ ...request, callId: 'call-3' });
  await alwaysAllow(commandInput.command);
  await store.useAllowedCommand({ ...request, callId: 'call-4' });
  const read = (allowedStatus: string, isAlwaysAllowed: boolean) =>
    [allowedStatus, 'denied', 'waiting', 'always_allowed'].map((status) => ({
      status,
      isAlwaysAllowed,
    }));
  expect(await readIsAlwaysAllowed(chatId)).toEqual(read('allowed', true));
  const use = { chatId, replyId, callId: 'call-5', input: commandInput, now: decisionTime };
  expect(await store.useApproval(use)).toBe(true);
  expect(await readCommand(commandId)).toMatchObject({ status: 'used' });
  expect(await readIsAlwaysAllowed(chatId)).toEqual(read('used', true));

  await pool.query('delete from allowed_commands');
  expect(await readIsAlwaysAllowed(chatId)).toEqual(read('used', false));
});

databaseTest('an explanation belongs to the exact text of a command', async () => {
  const { chatId, commandId } = await waitingCommand();
  expect(await store.readCommandText(commandId)).toEqual({ chatId, command: 'rm old.txt' });
  expect(await store.readCommandText('99')).toBeUndefined();
  const replyId = await startReplyIn(chatId);
  const step = { replyId, name: 'Bash', input: commandInput, textPosition: 0 };
  const { toolCallId } = await store.startToolCall(step);
  const stepCommand = { chatId, name: 'Bash', command: 'rm old.txt' };
  expect(await store.readStepCommand(toolCallId)).toEqual(stepCommand);
  expect(await store.readStepCommand('99')).toBeUndefined();

  const call = { chatId, command: 'rm old.txt', model: 'haiku', costUsd: 0.25 };
  await store.saveExplanationCall(call);
  expect(await store.readExplanation('rm old.txt')).toBeUndefined();
  await store.saveExplanationCall({ ...call, explanation: 'It deletes old.txt.' });
  // The first one stays.
  await store.saveExplanationCall({ ...call, explanation: 'Another one.' });
  expect(await store.readExplanation('rm old.txt')).toBe('It deletes old.txt.');
  expect(await store.readExplanation('rm  old.txt')).toBeUndefined();
  const messages = await store.readChat(chatId);
  expect(messages?.flatMap(({ commands }) => commands)[0]?.explanation).toBe('It deletes old.txt.');
  // The reply that asked for the command ended without a session.
  expect(await store.readCostSince(new Date(0))).toBeCloseTo(0.75 + LEAST_COST_USD, 10);

  const long = `a\0${'x'.repeat(9_000)}`;
  await store.saveExplanationCall({ ...call, command: long, explanation: 'Unknown.' });
  expect(await store.readExplanation(long)).toBe('Unknown.');
});

databaseTest('the chat of a command is found by its id', async () => {
  await store.createChat();
  const { chatId, commandId } = await waitingCommand();
  expect(await store.chatOfCommand(commandId)).toBe(chatId);
  expect(await store.chatOfCommand('999')).toBeUndefined();
});

databaseTest('denying a command turns only a waiting one to denied', async () => {
  const { commandId } = await waitingCommand();
  const other = await waitingCommand();
  await store.denyCommand(commandId, decisionTime);
  expect(await readCommand(commandId)).toMatchObject({
    status: 'denied',
    decided_at: decisionTime,
    used_at: null,
  });
  expect(await readCommand(other.commandId)).toMatchObject({ status: 'waiting' });

  const sudo = await waitingCommand(sudoRequest);
  await store.denyCommand(sudo.commandId, decisionTime);
  const before = await readAllTables();
  const again = store.denyCommand(commandId, afterDecision(1));
  await expect(again).rejects.toBeInstanceOf(CommandDecidedError);
  const unknown = store.denyCommand('999', decisionTime);
  await expect(unknown).rejects.toBeInstanceOf(CommandNotFoundError);
  expect(await readAllTables()).toEqual(before);
});

const COMMAND_STATUSES_AFTER: Record<string, string[]> = {
  waiting: ['waiting', 'allowed', 'denied'],
  allowed: ['allowed', 'used'],
  denied: ['denied'],
  used: ['used'],
};

databaseTest('the life of a command', async () => {
  const chatId = await store.createChat();
  let replyId = await startReplyIn(chatId);
  const request = commandIn(chatId, replyId);
  const ids = {
    plain: await addWaiting(request),
    sudo: await addWaiting({ ...request, ...sudoRequest }),
    protected: await addWaiting({ ...request, ...protectedRequest }),
  };
  await store.finishReply({ replyId, status: 'done' });
  let commandsBefore = (await readAllTables()).commands;

  async function expectCommandRulesToHold(): Promise<void> {
    const { commands, allowedCommands } = await readAllTables();
    for (const [index, command] of commands.entries()) {
      const before = commandsBefore[index];
      expect(COMMAND_STATUSES_AFTER[before.status]).toContain(command.status);
      // Only a command that changes its status changes at all.
      if (command.status === before.status) expect(command).toEqual(before);
      if (command.is_sudo) expect(['waiting', 'denied']).toContain(command.status);
      expect(command.decided_at === null).toBe(command.status === 'waiting');
      expect(command.used_at === null).toBe(command.status !== 'used');
    }
    const neverAllowed = commands.filter((row) => row.is_sudo || row.protected_service !== null);
    const allowedTexts = allowedCommands.map((row) => row.command);
    for (const { command } of neverAllowed) expect(allowedTexts).not.toContain(command);
    commandsBefore = commands;
  }
  async function allow(commandId: string, alwaysAllow: boolean, milliseconds: number) {
    const now = afterDecision(milliseconds);
    ({ replyId } = await store.allowCommand({ chatId, commandId, alwaysAllow, now }));
    await store.finishReply({ replyId, status: 'done' });
  }
  const deny = (commandId: string, milliseconds: number) =>
    store.denyCommand(commandId, afterDecision(milliseconds));
  const use = (input: unknown, milliseconds: number) => {
    const now = afterDecision(milliseconds);
    return store.useApproval({ chatId, replyId, callId: 'call-2', input, now });
  };
  const expectAlreadyDecided = (work: Promise<unknown>) =>
    expect(work).rejects.toBeInstanceOf(CommandDecidedError);
  const expectCannotRun = (work: Promise<unknown>) =>
    expect(work).rejects.toBeInstanceOf(CommandCannotRunError);

  const steps: (() => Promise<unknown>)[] = [
    // Use before allow.
    async () => expect(await use(commandInput, 0)).toBe(false),
    () => expectCannotRun(allow(ids.sudo, false, 0)),
    () => expectCannotRun(allow(ids.sudo, true, 0)),
    () => expectCannotRun(allow(ids.protected, true, 0)),
    () => allow(ids.plain, true, 0),
    // Deny after allow, and allow twice.
    () => expectAlreadyDecided(deny(ids.plain, 1)),
    () => expectAlreadyDecided(allow(ids.plain, false, 1)),
    async () => expect(await store.markRunningRepliesInterrupted()).toBe(0),
    async () => expect(await use(commandInput, 2)).toBe(true),
    async () => expect(await use(commandInput, 3)).toBe(false),
    () => expectAlreadyDecided(allow(ids.plain, false, 4)),
    () => expectAlreadyDecided(deny(ids.plain, 4)),
    // Use after deny.
    () => deny(ids.sudo, 5),
    async () => expect(await use(sudoRequest.input, 6)).toBe(false),
    () => expectAlreadyDecided(allow(ids.sudo, false, 7)),
    () => allow(ids.protected, false, 8),
    async () => expect(await use(protectedRequest.input, 9)).toBe(true),
  ];
  for (const step of steps) {
    await step();
    await expectCommandRulesToHold();
  }
  expect(commandsBefore.map((row) => row.status)).toEqual(['used', 'denied', 'used']);
});

databaseTest('the life of a command goes on after a restart', async () => {
  const { chatId, commandId, replyId } = await allowedCommand();
  const request = { ...commandIn(chatId, replyId), ...protectedRequest };
  await addWaiting(request);
  const { commands } = await readAllTables();
  expect(await store.markRunningRepliesInterrupted()).toBe(1);
  expect((await readAllTables()).commands).toEqual(commands);

  const use = { chatId, replyId, callId: 'call-2', input: commandInput, now: decisionTime };
  expect(await store.useApproval(use)).toBe(true);
  expect(await readCommand(commandId)).toMatchObject({ status: 'used' });
});

/** Its reply has ended. */
async function chatThatReadCode(): Promise<string> {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  expect(await store.noteCodeRead({ chatId, replyId })).toBe(true);
  await store.finishReply({ replyId, status: 'done' });
  return chatId;
}

databaseTest('a chat has read code from the note until its clear', async () => {
  const chatId = await store.createChat();
  const otherChatId = await store.createChat();
  await startReplyIn(otherChatId);
  expect(await store.hasReadCode(chatId)).toBe(false);
  const replyId = await startReplyIn(chatId);
  expect(await store.hasReadCode(chatId)).toBe(false);

  expect(await store.noteCodeRead({ chatId, replyId })).toBe(true);
  expect(await store.noteCodeRead({ chatId, replyId })).toBe(true);
  expect(await store.hasReadCode(chatId)).toBe(true);
  expect(await store.hasReadCode(otherChatId)).toBe(false);

  await expect(store.clearChat(chatId)).rejects.toBeInstanceOf(ChatBusyError);
  expect(await store.hasReadCode(chatId)).toBe(true);
  await store.finishReply({ replyId, status: 'done' });
  await store.clearChat(chatId);
  expect((await store.readChat(chatId))?.at(-1)?.role).toBe('clear');
  expect(await store.hasReadCode(chatId)).toBe(false);
  await expect(store.hasReadCode('999')).rejects.toBeInstanceOf(ChatNotFoundError);
});

const marks = [
  { mark: 'code', note: 'noteCodeRead', column: 'has_read_code' },
  { mark: 'other text', note: 'noteOtherText', column: 'has_other_text' },
] as const;

databaseTest.each(marks)('$mark is noted only for a running reply of the chat', async (row) => {
  const { note, column } = row;
  const chatId = await store.createChat();
  const otherChatId = await store.createChat();
  const otherReplyId = await startReplyIn(otherChatId);
  const { userMessageId, replyId } = await store.startReply(messageIn(chatId));
  for (const id of [otherReplyId, userMessageId, '999']) {
    expect(await store[note]({ chatId, replyId: id })).toBe(false);
  }
  for (const status of ['done', 'stopped', 'failed'] as const) {
    const endedId = status === 'done' ? replyId : await startReplyIn(chatId);
    await store.finishReply({ replyId: endedId, status });
    expect(await store[note]({ chatId, replyId: endedId })).toBe(false);
  }
  const interruptedId = await startReplyIn(chatId);
  await store.markRunningRepliesInterrupted();
  expect(await store[note]({ chatId, replyId: interruptedId })).toBe(false);
  // Another reply of the chat that runs does not count for the one that ended.
  await startReplyIn(chatId);
  expect(await store[note]({ chatId, replyId })).toBe(false);
  expect((await readChatRow(chatId))[column]).toBe(false);
  expect((await readChatRow(otherChatId))[column]).toBe(false);
});

databaseTest.each(marks)('a note of $mark waits for the end of its reply', async (row) => {
  const { note, column } = row;
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query("update messages set status = 'stopped' where id = $1", [replyId]);
    const noting = store[note]({ chatId, replyId });
    await connectionBlockedBy(other);
    // Fails at once if the store already holds the chat, which could deadlock with a reply ending.
    await other.query('select id from chats where id = $1 for update nowait', [chatId]);
    await other.query('commit');
    expect(await noting).toBe(false);
    expect((await readChatRow(chatId))[column]).toBe(false);
  } finally {
    other.release(true);
  }
});

const codeRequest = {
  input: { command: 'ls' },
  command: 'ls',
  waitsBecause: 'code_was_read' as const,
  isCodeNoted: true,
};

async function readShownCommands(chatId: string) {
  return ((await store.readChat(chatId)) ?? []).flatMap((message) => message.commands);
}

databaseTest('a code_was_read command cannot be allowed for always', async () => {
  // The chat is not marked, as after a clear, so the reason alone has to refuse it.
  const waiting = await waitingCommand(codeRequest);
  await alwaysAllow(codeRequest.command);
  expect(await readShownCommands(waiting.chatId)).toMatchObject([
    { waitsBecause: 'code_was_read', canAlwaysAllow: false, isAlwaysAllowed: false },
  ]);

  const before = await readAllTables();
  const forAlways = store.allowCommand({ ...waiting, alwaysAllow: true, now: decisionTime });
  await expect(forAlways).rejects.toMatchObject({
    constructor: CommandCannotRunError,
    message: 'A command in a chat that read code cannot always be allowed',
  });
  expect(await readAllTables()).toEqual(before);
  await store.allowCommand({ ...waiting, alwaysAllow: false, now: decisionTime });
});

databaseTest(
  'a command that waited before its chat read code is not allowed for always',
  async () => {
    const { chatId, commandId } = await waitingCommand();
    await alwaysAllow(commandInput.command);
    const canBeAlways = { canAlwaysAllow: true, isAlwaysAllowed: true };
    expect(await readShownCommands(chatId)).toMatchObject([canBeAlways]);

    const replyId = await startReplyIn(chatId);
    await store.noteCodeRead({ chatId, replyId });
    await store.finishReply({ replyId, status: 'done' });
    expect(await readShownCommands(chatId)).toMatchObject([
      { waitsBecause: 'delete', canAlwaysAllow: false, isAlwaysAllowed: false },
    ]);
    const decision = { chatId, commandId, alwaysAllow: true, now: decisionTime };
    await expect(store.allowCommand(decision)).rejects.toBeInstanceOf(CommandCannotRunError);

    await store.clearChat(chatId);
    expect(await readShownCommands(chatId)).toMatchObject([canBeAlways]);
    await store.allowCommand(decision);
  },
);

databaseTest.each([
  ['code_was_read', codeRequest],
  ['protected_service', protectedRequest],
])(
  'a %s command allowed after a clear marks its chat as one that read code',
  async (_name, kind) => {
    const chatId = await store.createChat();
    const replyId = await startReplyIn(chatId);
    await store.noteCodeRead({ chatId, replyId });
    const commandId = await addWaiting({ ...commandIn(chatId, replyId), ...kind });
    await store.finishReply({ replyId, status: 'done' });
    await store.clearChat(chatId);

    const decision = { chatId, commandId, alwaysAllow: false, now: decisionTime };
    await expect(store.allowCommand({ ...decision, refusal: 'No credit' })).rejects.toBeInstanceOf(
      PaidCallRefusedError,
    );
    expect(await store.hasReadCode(chatId)).toBe(false);
    const allowed = await store.allowCommand(decision);
    expect(await store.hasReadCode(chatId)).toBe(true);
    const gate = createCommandGate({
      store,
      chatId,
      replyId: allowed.replyId,
      now: () => decisionTime,
    });
    const before = (input: object) => gate.before({ callId: 'call-2', input });
    expect(await before(kind.input)).toEqual({ verdict: 'run' });
    expect(await before({ command: 'pwd' })).toEqual({ verdict: 'wait' });
  },
);

databaseTest('a command asked for again in a chat that read code keeps that', async () => {
  const { chatId, commandId } = await waitingCommand();
  const replyId = await startReplyIn(chatId);
  await store.noteCodeRead({ chatId, replyId });
  expect(await addWaiting(commandIn(chatId, replyId))).toBe(commandId);
  await store.finishReply({ replyId, status: 'done' });
  await store.clearChat(chatId);
  // Nor does the new session, which has read none, take it away by asking too.
  const nextReplyId = await startReplyIn(chatId);
  expect(await addWaiting(commandIn(chatId, nextReplyId))).toBe(commandId);
  await store.finishReply({ replyId: nextReplyId, status: 'done' });
  expect(await readShownCommands(chatId)).toMatchObject([{ canAlwaysAllow: false }]);
  await store.allowCommand({ chatId, commandId, alwaysAllow: false, now: decisionTime });
  expect(await store.hasReadCode(chatId)).toBe(true);
});

databaseTest('a command from before the code was read leaves the chat marked', async () => {
  const { chatId, commandId } = await waitingCommand();
  const replyId = await startReplyIn(chatId);
  await store.noteCodeRead({ chatId, replyId });
  await store.finishReply({ replyId, status: 'done' });
  await store.allowCommand({ chatId, commandId, alwaysAllow: false, now: decisionTime });
  expect(await store.hasReadCode(chatId)).toBe(true);
});

databaseTest('a command asked for after a stop and a clear counts as from code', async () => {
  const chatId = await chatThatReadCode();
  const replyId = await startReplyIn(chatId);
  const gate = createCommandGate({ store, chatId, replyId, now: () => decisionTime });
  await store.finishReply({ replyId, status: 'stopped' });
  await store.clearChat(chatId);
  await gate.wait({ callId: 'call-1', input: { command: 'ls' } });
  const [late] = await readShownCommands(chatId);
  expect(late).toMatchObject({ status: 'waiting', canAlwaysAllow: false });

  const decision = { chatId, alwaysAllow: false, now: decisionTime };
  const allowed = await store.allowCommand({ ...decision, commandId: `${late?.id}` });
  expect(await store.hasReadCode(chatId)).toBe(true);
  const nextGate = createCommandGate({
    store,
    chatId,
    replyId: allowed.replyId,
    now: () => decisionTime,
  });
  const next = { callId: 'call-2', input: { command: 'pwd' } };
  expect(await nextGate.before(next)).toEqual({ verdict: 'wait' });
});

databaseTest('a command asked for after a stop alone says nothing of code', async () => {
  const chatId = await store.createChat();
  // A clear from before the reply says nothing about it.
  await store.finishReply({ replyId: await startReplyIn(chatId), status: 'done' });
  await store.clearChat(chatId);
  const replyId = await startReplyIn(chatId);
  const gate = createCommandGate({ store, chatId, replyId, now: () => decisionTime });
  await store.finishReply({ replyId, status: 'stopped' });
  await gate.wait({ callId: 'call-1', input: { command: 'rm old.txt' } });
  const [late] = await readShownCommands(chatId);
  expect(late).toMatchObject({ waitsBecause: 'delete', canAlwaysAllow: true });

  const decision = { chatId, alwaysAllow: false, now: decisionTime };
  const allowed = await store.allowCommand({ ...decision, commandId: `${late?.id}` });
  expect(await store.hasReadCode(chatId)).toBe(false);
  const nextGate = createCommandGate({
    store,
    chatId,
    replyId: allowed.replyId,
    now: () => decisionTime,
  });
  const next = { callId: 'call-2', input: { command: 'ls' } };
  expect(await nextGate.before(next)).toEqual({ verdict: 'check' });
});

databaseTest.each(['ls', 'docker ps', 'sudo ls'])(
  'a command keeps a note of code that only its gate knows: %s',
  async (command) => {
    const input = { command };
    for (const isAskedBefore of [false, true]) {
      const chatId = await store.createChat();
      const replyId = await startReplyIn(chatId);
      const failing = { ...store, noteCodeRead: () => Promise.reject(new Error()) };
      const gate = createCommandGate({ store: failing, chatId, replyId, now: () => decisionTime });
      if (isAskedBefore) await gate.wait({ callId: 'call-1', input });
      await expect(gate.noteCodeRead()).rejects.toThrow();
      await gate.wait({ callId: 'call-2', input });
      const { rows } = await pool.query(
        'select chat_had_read_code from commands where chat_id = $1',
        [chatId],
      );
      expect(rows).toEqual([{ chat_had_read_code: true }]);
      expect(await store.hasReadCode(chatId)).toBe(false);
    }
  },
);

databaseTest('a command from before any code leaves its chat unmarked', async () => {
  const { chatId, commandId } = await waitingCommand();
  const replyId = await startReplyIn(chatId);
  expect(await addWaiting(commandIn(chatId, replyId))).toBe(commandId);
  await store.finishReply({ replyId, status: 'done' });
  await store.allowCommand({ chatId, commandId, alwaysAllow: false, now: decisionTime });
  expect(await store.hasReadCode(chatId)).toBe(false);
});

databaseTest('a denied command tells the new session nothing of code', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  await store.noteCodeRead({ chatId, replyId });
  const commandId = await addWaiting({ ...commandIn(chatId, replyId), ...codeRequest });
  await store.finishReply({ replyId, status: 'done' });
  await store.clearChat(chatId);
  await store.denyCommand(commandId, decisionTime);
  expect(await store.startReply(messageIn(chatId))).toMatchObject({ earlier: [] });
  expect(await store.hasReadCode(chatId)).toBe(false);
});

databaseTest('the gate of a stopped reply refuses, also after a clear', async () => {
  const chatId = await chatThatReadCode();
  await alwaysAllow('rm list.txt');
  const replyId = await startReplyIn(chatId);
  const gate = createCommandGate({ store, chatId, replyId, now: () => decisionTime });
  const before = (command: string) => gate.before({ callId: 'call-1', input: { command } });
  await store.finishReply({ replyId, status: 'stopped' });
  await store.clearChat(chatId);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await before('ls')).toMatchObject({ verdict: 'refuse' });
    expect(await before('rm list.txt')).toMatchObject({ verdict: 'refuse' });
    // Nor does a newer reply of the chat count for it.
    await startReplyIn(chatId);
    expect(await before('ls')).toMatchObject({ verdict: 'refuse' });
  } finally {
    vi.restoreAllMocks();
  }
  // It can still ask to wait, as while a reply is being stopped.
  await gate.wait({ callId: 'call-1', input: { command: 'ls' } });
  expect(await readShownCommands(chatId)).toMatchObject([{ command: 'ls', status: 'waiting' }]);
});

databaseTest('the life of the mark', { timeout: 20_000 }, async () => {
  const chatId = await store.createChat();
  let milliseconds = 0;
  let replyId = '';
  const gateOf = (id: string, gateStore = store) =>
    createCommandGate({
      store: gateStore,
      chatId,
      replyId: id,
      now: () => afterDecision(milliseconds),
    });
  /** What a new reply of the chat is told about each command. The reply ends after that. */
  async function verdicts() {
    replyId = await startReplyIn(chatId);
    const gate = gateOf(replyId);
    const read = async (command: string) =>
      (await gate.before({ callId: 'call-1', input: { command } })).verdict;
    const found = { harmless: await read('ls'), alwaysAllowed: await read('rm list.txt') };
    await store.finishReply({ replyId, status: 'done', session });
    return found;
  }
  async function expectMarked() {
    expect(await store.hasReadCode(chatId)).toBe(true);
    expect(await verdicts()).toEqual({ harmless: 'wait', alwaysAllowed: 'wait' });
    expect(await store.hasReadCode(chatId)).toBe(true);
  }
  async function expectUnmarked() {
    expect(await store.hasReadCode(chatId)).toBe(false);
    expect(await verdicts()).toEqual({ harmless: 'check', alwaysAllowed: 'run' });
    expect(await store.hasReadCode(chatId)).toBe(false);
  }
  /** Every query of the note fails once. What it says holds in the gate at once all the same. */
  async function noteFailingPartway(isMarked: boolean) {
    replyId = await startReplyIn(chatId);
    // `begin`, the lock of the reply, the mark and `commit`.
    for (const failingQuery of [1, 2, 3, 4]) {
      const gate = gateOf(replyId, createStore(poolFailingAtQuery(failingQuery)));
      await expect(gate.noteCodeRead()).rejects.toBeInstanceOf(PlannedFailure);
      expect(await store.hasReadCode(chatId)).toBe(isMarked);
    }
    const gate = gateOf(replyId, { ...store, noteCodeRead: () => Promise.reject(new Error()) });
    await expect(gate.noteCodeRead()).rejects.toThrow();
    const request = { callId: 'call-1', input: { command: 'ls' } };
    expect(await gate.before(request)).toEqual({ verdict: 'wait' });
    await store.finishReply({ replyId, status: 'failed' });
  }

  await alwaysAllow('rm list.txt');
  await expectUnmarked();
  await noteFailingPartway(false);
  await expectUnmarked();

  // Noted, and a command of the same reply waits.
  replyId = await startReplyIn(chatId);
  const notingGate = gateOf(replyId);
  await notingGate.noteCodeRead();
  const request = { callId: 'call-1', input: { command: 'ls' } };
  expect(await notingGate.before(request)).toEqual({ verdict: 'wait' });
  await notingGate.wait(request);
  await store.finishReply({ replyId, status: 'done', session });
  const [command] = (await readShownCommands(chatId)).filter(({ status }) => status === 'waiting');
  expect(command).toMatchObject({ command: 'ls', waitsBecause: 'code_was_read' });
  await expectMarked();

  const compaction = await store.startCompaction(chatId);
  await store.finishReply({ replyId: compaction.replyId, status: 'done', session });
  await expectMarked();

  const interruptedId = await startReplyIn(chatId);
  expect(await store.markRunningRepliesInterrupted()).toBeGreaterThan(0);
  await expectMarked();

  await pool.query('update chats set session_id = null where id = $1', [chatId]);
  await expectMarked();

  await expect(gateOf(interruptedId).noteCodeRead()).rejects.toBeInstanceOf(ReplyEndedError);
  await expectMarked();
  await noteFailingPartway(true);
  await expectMarked();

  // An approval counts once.
  const decision = { chatId, alwaysAllow: false, now: decisionTime };
  const allowed = await store.allowCommand({ ...decision, commandId: `${command?.id}` });
  milliseconds = 1;
  const approvedGate = gateOf(allowed.replyId);
  expect(await approvedGate.before(request)).toEqual({ verdict: 'run' });
  expect(await approvedGate.before(request)).toEqual({ verdict: 'wait' });
  await approvedGate.wait(request);
  await store.finishReply({ replyId: allowed.replyId, status: 'done' });
  await expectMarked();

  // And not after 5 minutes.
  const [second] = (await readShownCommands(chatId)).filter(({ status }) => status === 'waiting');
  const late = await store.allowCommand({ ...decision, commandId: `${second?.id}` });
  milliseconds = APPROVAL_MILLISECONDS;
  expect(await gateOf(late.replyId).before(request)).toEqual({ verdict: 'wait' });
  await store.finishReply({ replyId: late.replyId, status: 'done' });
  await expectMarked();

  // Two commands still wait when the chat is cleared.
  replyId = await startReplyIn(chatId);
  const askingGate = gateOf(replyId);
  const protectedCall = { callId: 'call-2', input: protectedRequest.input };
  await askingGate.wait(request);
  await askingGate.wait(protectedCall);
  await store.finishReply({ replyId, status: 'stopped' });
  const left = (await readShownCommands(chatId)).filter(({ status }) => status === 'waiting');
  expect(left.map(({ waitsBecause }) => waitsBecause)).toEqual([
    'code_was_read',
    'protected_service',
  ]);

  await store.clearChat(chatId);
  await expectUnmarked();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await askingGate.before(request)).toMatchObject({ verdict: 'refuse' });
  vi.restoreAllMocks();
  await expectUnmarked();

  // Each brings its text into the new session, so the chat is marked until the next clear.
  milliseconds += 1;
  const nextDecision = { ...decision, now: afterDecision(milliseconds) };
  for (const [index, call] of [request, protectedCall].entries()) {
    const old = await store.allowCommand({ ...nextDecision, commandId: `${left[index]?.id}` });
    expect(await store.hasReadCode(chatId)).toBe(true);
    expect(await gateOf(old.replyId).before(call)).toEqual({ verdict: 'run' });
    await store.finishReply({ replyId: old.replyId, status: 'done' });
    await expectMarked();
    await store.clearChat(chatId);
    await expectUnmarked();
  }
  // What is left of a reply from before the clear marks nothing.
  await expect(notingGate.noteCodeRead()).rejects.toBeInstanceOf(ReplyEndedError);
  await expectUnmarked();
});

async function holdsOtherText(chatId: string): Promise<boolean> {
  return (await readChatRow(chatId)).has_other_text;
}

databaseTest('a chat holds other text from the note until its clear', async () => {
  const chatId = await store.createChat();
  const otherChatId = await store.createChat();
  await startReplyIn(otherChatId);
  const replyId = await startReplyIn(chatId);
  expect(await holdsOtherText(chatId)).toBe(false);

  expect(await store.noteOtherText({ chatId, replyId })).toBe(true);
  expect(await store.noteOtherText({ chatId, replyId })).toBe(true);
  expect(await holdsOtherText(chatId)).toBe(true);
  expect(await store.hasReadCode(chatId)).toBe(false);
  expect(await holdsOtherText(otherChatId)).toBe(false);

  await expect(store.clearChat(chatId)).rejects.toBeInstanceOf(ChatBusyError);
  expect(await holdsOtherText(chatId)).toBe(true);
  await store.finishReply({ replyId, status: 'done' });
  await store.clearChat(chatId);
  expect(await holdsOtherText(chatId)).toBe(false);
});

databaseTest('a message with files marks its chat as one with other text', async () => {
  const chatId = await store.createChat();
  const files = [await saveTestFile('list.txt', 'text/plain', 'Tea')];
  const refused = store.startReply({ ...messageIn(chatId), files, refusal: 'No credit' });
  await expect(refused).rejects.toBeInstanceOf(PaidCallRefusedError);
  await store.finishReply({ replyId: await startReplyIn(chatId), status: 'done' });
  expect(await holdsOtherText(chatId)).toBe(false);

  const { replyId } = await store.startReply({ ...messageIn(chatId), files });
  expect(await holdsOtherText(chatId)).toBe(true);
  expect(await store.hasReadCode(chatId)).toBe(false);
  await store.finishReply({ replyId, status: 'done' });
  // A later message without files says nothing of the file that the agent still knows.
  await startReplyIn(chatId);
  expect(await holdsOtherText(chatId)).toBe(true);
});

databaseTest.each([false, true])(
  'the end of a reply, a compaction and an archive keep the mark of other text: %s',
  async (isMarked) => {
    const chatId = await store.createChat();
    for (const status of ['done', 'stopped', 'failed'] as const) {
      const replyId = await startReplyIn(chatId);
      if (isMarked) await store.noteOtherText({ chatId, replyId });
      await store.finishReply({ replyId, status, session });
      expect(await holdsOtherText(chatId)).toBe(isMarked);
    }
    const { replyId } = await store.startCompaction(chatId);
    expect(await holdsOtherText(chatId)).toBe(isMarked);
    await store.finishReply({ replyId, status: 'done', session });
    await startReplyIn(chatId);
    await store.markRunningRepliesInterrupted();
    await store.archiveChat(chatId, decisionTime);
    expect(await holdsOtherText(chatId)).toBe(isMarked);
    await store.unarchiveChat(chatId);
    expect(await holdsOtherText(chatId)).toBe(isMarked);
  },
);

databaseTest('a command that got run leaves its chat marked without a row', async () => {
  await alwaysAllow('rm list.txt');
  const cases = [
    { command: 'rm list.txt', verdict: 'run', isMarked: true },
    { command: 'ls', verdict: 'check', isMarked: true },
    // It prints nothing in this reply.
    { command: 'rm old.txt', verdict: 'wait', isMarked: false },
  ];
  for (const { command, verdict, isMarked } of cases) {
    const chatId = await store.createChat();
    const replyId = await startReplyIn(chatId);
    const gate = createCommandGate({ store, chatId, replyId, now: () => decisionTime });
    expect(await gate.before({ callId: 'call-1', input: { command } })).toEqual({ verdict });
    expect(await holdsOtherText(chatId)).toBe(isMarked);
    expect((await readAllTables()).toolCalls).toEqual([]);
  }
});

databaseTest('a command allowed after a clear marks its chat as one with other text', async () => {
  const chatId = await store.createChat();
  const files = [await saveTestFile('list.txt', 'text/plain', 'Tea')];
  const { replyId } = await store.startReply({ ...messageIn(chatId), files });
  const commandId = await addWaiting(commandIn(chatId, replyId));
  await store.finishReply({ replyId, status: 'done' });
  await store.clearChat(chatId);
  expect(await holdsOtherText(chatId)).toBe(false);

  const decision = { chatId, commandId, alwaysAllow: false, now: decisionTime };
  const refused = store.allowCommand({ ...decision, refusal: 'No credit' });
  await expect(refused).rejects.toBeInstanceOf(PaidCallRefusedError);
  expect(await holdsOtherText(chatId)).toBe(false);
  await store.allowCommand(decision);
  expect(await holdsOtherText(chatId)).toBe(true);
  expect(await store.hasReadCode(chatId)).toBe(false);
});

databaseTest('the table itself refuses an allowed sudo command', async () => {
  const { commandId } = await waitingCommand(sudoRequest);
  const allow = "update commands set status = 'allowed', decided_at = now() where id = $1";
  await expect(pool.query(allow, [commandId])).rejects.toThrow('check constraint');
});

databaseTest(
  'an archived chat stays readable, and a new reply takes it out of the archive',
  async () => {
    const chatId = await store.createChat();
    const archivedAt = new Date('2027-03-01T10:00:00Z');
    expect(await store.archiveChat(chatId, archivedAt)).toBe(true);
    // A second tab archives it again, which changes nothing.
    expect(await store.archiveChat(chatId, new Date('2027-03-02T10:00:00Z'))).toBe(true);
    expect(await store.listChats()).toMatchObject([{ id: chatId, archivedAt }]);
    expect(await store.readChat(chatId)).toEqual([]);

    expect(await store.unarchiveChat(chatId)).toBe(true);
    expect(await store.listChats()).toMatchObject([{ id: chatId, archivedAt: null }]);

    await store.archiveChat(chatId, archivedAt);
    await startReplyIn(chatId);
    expect(await store.listChats()).toMatchObject([{ id: chatId, archivedAt: null }]);

    expect(await store.archiveChat('999', archivedAt)).toBe(false);
    expect(await store.unarchiveChat('999')).toBe(false);
  },
);

/** Everything that names a chat, in the order it was made. */
async function readRest() {
  const sessions = await pool.query('select * from chat_sessions order by chat_id, session_id');
  const sideCalls = await pool.query('select * from side_calls order by id');
  const explanations = await pool.query('select command from explanations order by command');
  return {
    sessions: sessions.rows,
    sideCalls: sideCalls.rows,
    explanations: explanations.rows.map((row) => row.command),
  };
}

databaseTest(
  'a deleted chat leaves its cost and its sessions, and other chats keep all',
  async () => {
    const other = await waitingCommand();
    await sendFiles(other.chatId, [await saveTestFile('kept.txt', 'text/plain', 'Kept')]);
    const before = { ...(await readAllTables()), ...(await readRest()) };

    const { chatId, commandId } = await waitingCommand({ command: 'rm mine.txt' });
    const allowed = await store.allowCommand({
      chatId,
      commandId,
      alwaysAllow: false,
      now: decisionTime,
    });
    await store.useApproval({
      chatId,
      replyId: allowed.replyId,
      callId: 'call-2',
      input: commandInput,
      now: decisionTime,
    });
    await startToolCall(allowed.replyId);
    await store.appendReplyText(allowed.replyId, 'Done.');
    await store.finishReply({ replyId: allowed.replyId, status: 'done', session });
    await sendFiles(chatId, [await saveTestFile('a.txt', 'text/plain', 'Mine')]);
    await store.saveTitleCall({ chatId, title: 'Mine', model: 'haiku', costUsd: 0.25 });
    for (const command of ['rm mine.txt', 'rm old.txt']) {
      await store.saveExplanationCall({ chatId, command, explanation: 'Deletes.', model: 'haiku' });
    }
    const start = new Date(0);
    const cost = await store.readCostSince(start);
    expect(cost).toBeGreaterThan(0.25);
    const mine = (await readRest()).sessions.filter((row) => row.chat_id === chatId);
    expect(mine.length).toBeGreaterThan(0);

    await store.deleteChat(chatId);
    expect(await store.readCostSince(start)).toBe(cost);
    const { sessions, sideCalls, explanations, ...tables } = {
      ...(await readAllTables()),
      ...(await readRest()),
    };
    const { sessions: _s, sideCalls: _c, explanations: _e, ...tablesBefore } = before;
    expect(tables).toEqual(tablesBefore);
    expect(sideCalls.map((row) => row.chat_id)).toEqual(sideCalls.map(() => null));
    // The other chat waits with `rm old.txt`, so that explanation is still in use.
    expect(explanations).toEqual(['rm old.txt']);
    // The id the agent reported here is another one than the server chose, and is not lost either.
    const left = [...mine.map((row) => row.session_id), session.sessionId].sort();
    expect((await store.listLeftSessions()).sort()).toEqual(left);
    expect(sessions.filter((row) => row.chat_id !== null)).toEqual(before.sessions);

    await store.forgetSession(left[0] ?? '');
    expect((await store.listLeftSessions()).sort()).toEqual(left.slice(1));
  },
);

/** The chat of a loop's run that ended, with one reply and one explanation. */
async function addRunChat() {
  const loop = await pool.query(
    `insert into loops (name, task, when_kind, last_day, next_run_at, made_at)
     values ('Free disk space', 'Look at each disk.', 'self', '2027-01-31', now(), now())
     returning id`,
  );
  const loopId = loop.rows[0].id;
  const chatId = await store.createChat();
  await pool.query('update chats set loop_id = $2 where id = $1', [chatId, loopId]);
  await pool.query(
    `insert into loop_runs (loop_id, chat_id, started_at, ended_at, state, result)
     values ($1, $2, now(), now(), 'ended', 'said')`,
    [loopId, chatId],
  );
  await addPaidCalls(chatId);
  return { loopId, chatId };
}

const deleteLoop = (loopId: string, age: string) =>
  pool.query('update loops set deleted_at = now() - $2::interval where id = $1', [loopId, age]);

async function addPaidCalls(chatId: string) {
  const replyId = await startReplyIn(chatId);
  await store.finishReply({ replyId, status: 'done', session });
  const call = { chatId, command: 'rm old.txt', explanation: 'Deletes.', model: 'haiku' };
  await store.saveExplanationCall({ ...call, costUsd: 0.25 });
}

databaseTest('a removed run stays counted', async () => {
  const { loopId, chatId } = await addRunChat();
  await deleteLoop(loopId, '7 days');
  const ownersChatId = await store.createChat();
  await addPaidCalls(ownersChatId);
  const cost = await store.readCostSince(new Date(0));

  await store.deleteChat(chatId);
  await store.deleteChat(ownersChatId);
  expect(await store.readCostSince(new Date(0))).toBe(cost);
  const { rows } = await pool.query(
    'select chat_id, kind, cost_usd::float as cost from side_calls order by id',
  );
  expect(rows).toEqual([
    { chat_id: null, kind: 'loop_run', cost: 0.25 },
    { chat_id: null, kind: 'explanation', cost: 0.25 },
    { chat_id: null, kind: 'loop_run', cost: totals.costUsd },
    { chat_id: null, kind: 'reply', cost: totals.costUsd },
  ]);
});

databaseTest('the removal of a run chat still works', async () => {
  const { loopId, chatId } = await addRunChat();
  const other = await addRunChat();
  await deleteLoop(loopId, '7 days');
  await store.deleteChat(chatId);
  const { rows } = await pool.query('select loop_id, chat_id from loop_runs');
  expect(rows).toEqual([{ loop_id: other.loopId, chat_id: other.chatId }]);
  expect(await store.hasChat(chatId)).toBe(false);
  expect((await pool.query('select from loops')).rowCount).toBe(2);
});

databaseTest("the store refuses the owner's delete of a run chat", async () => {
  const { loopId, chatId } = await addRunChat();
  const before = await readAllTables();
  await expect(store.deleteChat(chatId)).rejects.toThrow(RunChatError);
  // Until then the loop can be set again, and its month counts what this run cost.
  await deleteLoop(loopId, '6 days 23 hours');
  await expect(store.deleteChat(chatId)).rejects.toThrow(RunChatError);
  expect(await readAllTables()).toEqual(before);
  expect((await pool.query('select from loop_runs')).rowCount).toBe(1);
});

databaseTest('the store refuses to clear a run chat', async () => {
  const { chatId } = await addRunChat();
  await pool.query('update chats set has_read_code = true where id = $1', [chatId]);
  const before = await readAllTables();
  await expect(store.clearChat(chatId)).rejects.toThrow(RunChatError);
  expect(await readAllTables()).toEqual(before);
});

databaseTest('a waiting command of a run tells when its loop is closed', async () => {
  const { loopId, chatId } = await addRunChat();
  const replyId = await startReplyIn(chatId);
  const commandId = await addWaiting(commandIn(chatId, replyId));
  const readLoopClosed = async () =>
    (await store.readChat(chatId))?.at(-1)?.commands[0]?.loopClosed;
  await pool.query("update loop_runs set state = 'waiting', result = null, ended_at = null");
  expect(await readLoopClosed()).toBeNull();
  await pool.query('update loops set ended_at = now() where id = $1', [loopId]);
  expect(await readLoopClosed()).toBe('ended');
  await deleteLoop(loopId, '0 days');
  expect(await readLoopClosed()).toBe('deleted');
  // Set again, which brings back the loop but not this run.
  await pool.query('update loops set ended_at = null, deleted_at = null');
  await pool.query("update loop_runs set state = 'ended', result = 'closed', ended_at = now()");
  expect(await readLoopClosed()).toBe('run_ended');
  await store.denyCommand(commandId, new Date());
  expect(await readLoopClosed()).toBeNull();
});

databaseTest('a chat is deleted once, also from two tabs at the same time', async () => {
  const chatId = await store.createChat();
  const results = await Promise.allSettled([store.deleteChat(chatId), store.deleteChat(chatId)]);
  expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  await expect(store.deleteChat(chatId)).rejects.toThrow(ChatNotFoundError);
});

databaseTest(
  'a side call that ends after the delete counts its cost and brings no text back',
  async () => {
    const chatId = await store.createChat();
    await store.deleteChat(chatId);
    await store.saveTitleCall({ chatId, title: 'Late', model: 'haiku', costUsd: 0.5 });
    await store.saveExplanationCall({
      chatId,
      command: 'rm mine.txt',
      explanation: 'Deletes.',
      model: 'haiku',
      costUsd: 0.25,
    });
    expect(await store.readCostSince(new Date(0))).toBe(0.75);
    expect(await store.listChats()).toEqual([]);
    expect(await store.readExplanation('rm mine.txt')).toBeUndefined();
  },
);

databaseTest('the session in use cannot be forgotten', async () => {
  const chatId = await store.createChat();
  const { newSessionId } = await store.startReply(messageIn(chatId));
  await store.forgetSession(newSessionId ?? '');
  expect(await store.listLeftSessions()).toEqual([]);
  expect((await readRest()).sessions).toEqual([{ session_id: newSessionId, chat_id: chatId }]);
});

databaseTest('a chat with a running reply is not deleted', async () => {
  const chatId = await store.createChat();
  await startReplyIn(chatId);
  await expect(store.deleteChat(chatId)).rejects.toThrow(ChatBusyError);
  expect(await store.readChat(chatId)).toHaveLength(2);
});

databaseTest('an explanation goes with the last chat or list that has its command', async () => {
  const explain = async (chatId: string) => {
    const call = { chatId, command: 'rm old.txt', explanation: 'Deletes.', model: 'haiku' };
    await store.saveExplanationCall(call);
  };
  // Two at the same time, each of which could think that the other one keeps it.
  for (let round = 0; round < 5; round += 1) {
    const chats = await Promise.all([waitingCommand(), waitingCommand()]);
    await explain(chats[0].chatId);
    await Promise.all(chats.map(({ chatId }) => store.deleteChat(chatId)));
    expect(await store.readExplanation('rm old.txt')).toBeUndefined();
  }

  const { chatId, commandId } = await waitingCommand();
  await explain(chatId);
  const { replyId } = await store.allowCommand({
    chatId,
    commandId,
    alwaysAllow: true,
    now: decisionTime,
  });
  await store.finishReply({ replyId, status: 'done' });
  await store.deleteChat(chatId);
  expect(await store.readExplanation('rm old.txt')).toBe('Deletes.');
  const [always] = await store.listAlwaysAllowedCommands();
  expect(await store.removeAlwaysAllowedCommand(always?.id ?? '')).toBe(true);
  expect(await store.readExplanation('rm old.txt')).toBeUndefined();
});

databaseTest('a delete and a command that asks to wait never block each other', async () => {
  for (let round = 0; round < 10; round += 1) {
    const chatId = await store.createChat();
    const replyId = await startReplyIn(chatId);
    await store.finishReply({ replyId, status: 'done' });
    const [deleted, asked] = await Promise.allSettled([
      store.deleteChat(chatId),
      store.addWaitingCommand(commandIn(chatId, replyId)),
    ]);
    expect(deleted.status).toBe('fulfilled');
    if (asked.status === 'rejected') expect(asked.reason).not.toHaveProperty('code', '40P01');
  }
  expect((await readAllTables()).commands).toEqual([]);
});

databaseTest('a delete and an always allowed command never block each other', async () => {
  const { chatId: allowedIn, commandId } = await waitingCommand();
  await store.allowCommand({
    chatId: allowedIn,
    commandId,
    alwaysAllow: true,
    now: decisionTime,
  });
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  await store.finishReply({ replyId, status: 'done' });
  const waitingCount = async () => {
    const waiting = `select from pg_locks as waiting join pg_locks as holds using (pid)
      where not waiting.granted and holds.relation = 'messages'::regclass`;
    return (await pool.query(waiting)).rowCount;
  };

  // Both wait for the reply, the delete first, so each holds what it locked before it.
  const holder = await pool.connect();
  await holder.query('begin');
  await holder.query('select id from messages where id = $1 for update', [replyId]);
  const deleted = store.deleteChat(chatId);
  await expect.poll(waitingCount).toBeGreaterThan(0);
  const afterDelete = Number(await waitingCount());
  const used = store.useAllowedCommand(commandIn(chatId, replyId));
  const outcomes = Promise.allSettled([deleted, used]);
  await expect.poll(waitingCount).toBeGreaterThan(afterDelete);
  await holder.query('commit');
  holder.release();

  // The chat is gone when the command has its turn: a missing row, and no deadlock.
  expect(await outcomes).toEqual([
    { status: 'fulfilled', value: undefined },
    { status: 'rejected', reason: expect.objectContaining({ code: '23503' }) },
  ]);
});

databaseTest('a session the agent named itself is on the list of a deleted chat too', async () => {
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  await store.finishReply({ replyId, status: 'done', session });
  await store.deleteChat(chatId);
  expect(await store.listLeftSessions()).toContain('session-1');
});

databaseTest('a deleted chat takes its forgotten rows', async () => {
  const chatId = await store.createChat();
  const otherChatId = await store.createChat();
  const mine = await store.startReply(messageIn(chatId));
  const other = await store.startReply(messageIn(otherChatId));
  await store.finishReply({ replyId: mine.replyId, status: 'done' });
  await pool.query('insert into forgotten_memory_messages values ($1, now()), ($2, now())', [
    mine.userMessageId,
    other.userMessageId,
  ]);
  await store.deleteChat(chatId);
  const { rows } = await pool.query('select message_id from forgotten_memory_messages');
  expect(rows).toEqual([{ message_id: other.userMessageId }]);
});

databaseTest('a deleted meeting takes its lists and leaves the one opening as it was', async () => {
  const addMeeting = async (finishedAt: Date | null) => {
    const chat = await pool.query(
      `insert into chats (is_first_meeting, meeting_finished_at) values (true, $1) returning id`,
      [finishedAt],
    );
    const chatId = chat.rows[0].id;
    const replyId = await startReplyIn(chatId);
    await store.finishReply({ replyId, status: 'done' });
    await pool.query(
      `insert into meeting_lists (chat_id, reply_id, session_id, points, created_at)
       values ($1, $2, 'session-1', '[]', $3), ($1, $2, 'session-1', '[]', $3)`,
      [chatId, replyId, decisionTime],
    );
    return chatId;
  };
  await pool.query('update first_meeting set opened_at = $1', [decisionTime]);
  const finishedId = await addMeeting(decisionTime);
  const chatId = await addMeeting(null);

  await store.deleteChat(chatId);
  const lists = await pool.query('select chat_id from meeting_lists');
  expect(lists.rows).toEqual([{ chat_id: finishedId }, { chat_id: finishedId }]);
  const opening = await pool.query('select opened_at from first_meeting');
  expect(opening.rows).toEqual([{ opened_at: decisionTime }]);
});

databaseTest('a reply cut off with a cost keeps it as an estimate', async () => {
  for (const { costSoFar, costUsd } of [
    { costSoFar: 0.25, costUsd: 0.25 },
    { costSoFar: 0.004, costUsd: LEAST_COST_USD },
    { costSoFar: undefined, costUsd: LEAST_COST_USD },
  ]) {
    for (const end of ['restart', 'stopped', 'failed'] as const) {
      const chatId = await store.createChat();
      await store.finishReply({ replyId: await startReplyIn(chatId), status: 'done', session });
      const chatBefore = await readChatRow(chatId);
      const replyId = await startReplyIn(chatId);
      if (costSoFar !== undefined) {
        await store.saveCostSoFar(replyId, costSoFar / 2);
        await store.saveCostSoFar(replyId, costSoFar);
      }
      expect(await readMessage(replyId)).toMatchObject({ cost_usd: null, cost_is_estimate: false });

      if (end === 'restart') await store.markRunningRepliesInterrupted();
      else await store.finishReply({ replyId, status: end });
      const cutOff = await readMessage(replyId);
      expect(Number(cutOff.cost_usd)).toBe(costUsd);
      expect(cutOff).toMatchObject({ cost_is_estimate: true, input_tokens: null });
      // The next reply of the session is counted from here, as if this one had not been.
      expect(await readChatRow(chatId)).toEqual(chatBefore);
      const shown = (await store.readChat(chatId))?.at(-1);
      expect(shown).toMatchObject({ id: replyId, costUsd, usage: null });
    }
  }
});

databaseTest('a cost so far that comes with the end counts when it is the higher one', async () => {
  for (const { stored, atEnd, costUsd } of [
    { stored: 0.2, atEnd: 0.3, costUsd: 0.3 },
    { stored: 0.3, atEnd: 0.2, costUsd: 0.3 },
    { stored: undefined, atEnd: 0.3, costUsd: 0.3 },
    { stored: undefined, atEnd: 0.001, costUsd: LEAST_COST_USD },
  ]) {
    const replyId = await startReply();
    if (stored !== undefined) await store.saveCostSoFar(replyId, stored);
    await store.finishReply({ replyId, status: 'stopped', costSoFarUsd: atEnd });
    const ended = await readMessage(replyId);
    expect(Number(ended.cost_usd)).toBe(costUsd);
    expect(ended.cost_is_estimate).toBe(true);
  }
});

databaseTest('the next reply after an estimate pays for no reply before the cut one', async () => {
  const before = { ...totals, costUsd: 8 };
  for (const { name, costUsd, ownCost } of [
    { name: 'the total holds the cut spend', costUsd: 8.6, ownCost: 0.6 },
    { name: 'the total does not hold it', costUsd: 8.1, ownCost: 0.1 },
  ]) {
    const chatId = await store.createChat();
    const first = { sessionId: 'session-1', totals: before };
    await store.finishReply({
      replyId: await startReplyIn(chatId),
      status: 'done',
      session: first,
    });
    const cutOffId = await startReplyIn(chatId);
    await store.saveCostSoFar(cutOffId, 0.5);
    await store.markRunningRepliesInterrupted();

    const replyId = await startReplyIn(chatId);
    const next = { sessionId: 'session-1', totals: { ...laterTotals, costUsd } };
    await store.finishReply({ replyId, status: 'done', session: next });
    expect(Number((await readMessage(replyId)).cost_usd), name).toBe(ownCost);
    expect(Number((await readMessage(cutOffId)).cost_usd), name).toBe(0.5);
    expect(await readUsage('chats', chatId), name).toEqual({ ...laterTotals, costUsd });
  }
});

databaseTest('a result wins over the cost so far', async () => {
  for (const status of ['done', 'stopped', 'failed'] as const) {
    const replyId = await startReply();
    await store.saveCostSoFar(replyId, 3);
    await store.finishReply({ replyId, status, session });
    const ended = await readMessage(replyId);
    expect(Number(ended.cost_usd)).toBe(totals.costUsd);
    expect(ended.cost_is_estimate).toBe(false);
  }
});

databaseTest('the cost so far of a reply that has ended is refused', async () => {
  const replyId = await startReply();
  await store.finishReply({ replyId, status: 'done', session });
  const before = await readAllTables();
  await expect(store.saveCostSoFar(replyId, 3)).rejects.toThrow('is not running');
  expect(await readAllTables()).toEqual(before);
});

databaseTest('an estimate counts in the credit, also once its chat is deleted', async () => {
  const credit = createCredit(store, { sizeUsd: 2, cycleDay: 1 });
  const chatId = await store.createChat();
  const replyId = await startReplyIn(chatId);
  await store.saveCostSoFar(replyId, 2);
  expect(await credit.whyUsedUp()).toBeUndefined();
  await store.markRunningRepliesInterrupted();
  expect(await credit.whyUsedUp()).toContain('is used up');
  await store.deleteChat(chatId);
  expect(await credit.whyUsedUp()).toContain('is used up');
});
