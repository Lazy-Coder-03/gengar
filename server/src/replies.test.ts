import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createScriptedModel, type Model, type ModelCall, type ModelEnd } from './model.ts';
import { createReplies } from './replies.ts';
import {
  ChatBusyError,
  ChatNotFoundError,
  type EarlierMessage,
  type ReplyEvent,
  type ReplyStatus,
  type Store,
} from './store.ts';

const NOT_SAVED = 'The reply could not be saved';
const totals = {
  inputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: 30,
  cacheWriteTokens: 40,
  costUsd: 0.5,
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type SavedReply = {
  chatId: string;
  sendId: string;
  text: string;
  status: ReplyStatus;
  error?: string;
  events: ReplyEvent[];
};
type FinishInput = Parameters<Store['finishReply']>[0];

// Keeps replies in memory by the rules of the real store. `calls` counts every write from 1.
function createMemoryStore(options: { failAtCalls?: number[]; error?: Error } = {}) {
  const { failAtCalls = [], error = new Error('The database is gone') } = options;
  const replies = new Map<string, SavedReply>();
  const sessionIds = new Map<string, string>([['1', '']]);
  let earlier: EarlierMessage[] = [];
  const calls: string[] = [];
  const finished: FinishInput[] = [];
  let pauseMilliseconds = 0;

  async function write(name: string) {
    calls.push(name);
    const mustFail = failAtCalls.includes(calls.length);
    if (pauseMilliseconds > 0) {
      await new Promise((resolve) => setTimeout(resolve, pauseMilliseconds));
    }
    if (mustFail) throw error;
  }

  function runningReply(replyId: string): SavedReply {
    const reply = replies.get(replyId);
    if (reply?.status !== 'running') throw new Error(`Reply ${replyId} is not running`);
    return reply;
  }

  return {
    replies,
    calls,
    finished,
    makeSlow(milliseconds: number) {
      pauseMilliseconds = milliseconds;
    },
    addEarlier(...messages: EarlierMessage[]) {
      earlier = messages;
    },
    addChat(chatId: string, sessionId = '') {
      sessionIds.set(chatId, sessionId);
    },
    async startReply({ chatId, sendId }: { chatId: string; sendId: string }) {
      await write('startReply');
      const sessionId = sessionIds.get(chatId);
      if (sessionId === undefined) throw new ChatNotFoundError();
      for (const [replyId, reply] of replies) {
        if (reply.chatId === chatId && reply.sendId === sendId) {
          const known = { userMessageId: '0', replyId, sessionId: sessionId || undefined };
          return { ...known, earlier: [], isRepeat: true };
        }
      }
      for (const reply of replies.values()) {
        if (reply.chatId === chatId && reply.status === 'running') throw new ChatBusyError();
      }
      const replyId = String(replies.size + 1);
      replies.set(replyId, { chatId, sendId, text: '', status: 'running', events: [] });
      const known = { userMessageId: '0', replyId, sessionId: sessionId || undefined };
      return { ...known, earlier, isRepeat: false };
    },
    async appendReplyText(replyId: string, text: string) {
      await write('appendReplyText');
      const reply = runningReply(replyId);
      reply.text += text;
      const number = reply.events.length + 1;
      reply.events.push({ number, kind: 'text', payload: { text } });
      return number;
    },
    async finishReply(input: FinishInput) {
      await write('finishReply');
      const { replyId, status, error: reason, session } = input;
      const reply = runningReply(replyId);
      finished.push(input);
      reply.status = status;
      reply.error = reason;
      if (session) sessionIds.set(reply.chatId, session.sessionId);
      const number = reply.events.length + 1;
      reply.events.push({ number, kind: 'finished', payload: { status, error: reason } });
      return number;
    },
  };
}

type MemoryStore = ReturnType<typeof createMemoryStore>;

function open(store: MemoryStore, model: Model) {
  return createReplies({ store, model });
}

function reply(store: MemoryStore, replyId: string): SavedReply {
  const saved = store.replies.get(replyId);
  if (!saved) throw new Error(`No reply ${replyId}`);
  return saved;
}

// Sends the pieces the test gives it, when the test gives them.
function createManualModel() {
  const calls: ModelCall[] = [];
  let pieces: string[] = [];
  let end: ModelEnd | Error | undefined;
  let wake = () => {};
  const model: Model = {
    async *reply(call) {
      calls.push(call);
      const onAbort = () => {
        end ??= { status: 'stopped', sessionId: 'session-1', totals };
        wake();
      };
      call.signal.addEventListener('abort', onAbort);
      while (true) {
        const arrived = pieces;
        pieces = [];
        yield* arrived;
        if (pieces.length > 0) continue;
        if (end instanceof Error) throw end;
        if (end) return end;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
  return {
    ...model,
    calls,
    send(...sent: string[]) {
      pieces.push(...sent);
      wake();
    },
    end(value: ModelEnd | Error) {
      end = value;
      wake();
    },
  };
}

test('stores the message before calling the model', async () => {
  const store = createMemoryStore();
  store.makeSlow(50);
  const startReply = vi.spyOn(store, 'startReply');
  const model = createScriptedModel({ pauseMilliseconds: 1000 });
  const starting = open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.advanceTimersByTimeAsync(49);
  expect(store.calls).toEqual(['startReply']);
  expect(model.calls).toEqual([]);

  await vi.advanceTimersByTimeAsync(1);
  expect(await starting).toBe('1');
  const settings = { text: 'Hello', model: 'sonnet', effort: 'medium' };
  expect(startReply).toHaveBeenCalledWith({ chatId: '1', sendId: 'send-1', ...settings });
  expect(model.calls).toEqual([
    { ...settings, sessionId: undefined, signal: expect.any(AbortSignal) },
  ]);
  expect(reply(store, '1').status).toBe('running');
  await vi.runAllTimersAsync();
});

test("resumes the chat's session", async () => {
  const store = createMemoryStore();
  store.addChat('1', 'session-7');
  const model = createScriptedModel({ end: { totals } });
  const replies = open(store, model);
  await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  expect(model.calls[0]?.sessionId).toBe('session-7');
  expect(store.finished).toEqual([
    { replyId: '1', status: 'done', session: { sessionId: 'session-7', totals } },
  ]);
});

test('an end without totals saves no session', async () => {
  const store = createMemoryStore();
  await open(store, createScriptedModel()).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  expect(store.finished).toEqual([{ replyId: '1', status: 'done' }]);
});

test('a repeated send gives the first reply and calls the model once', async () => {
  const store = createMemoryStore();
  const model = createScriptedModel({ pieces: ['One'], pauseMilliseconds: 10 });
  const replies = open(store, model);
  const message = { chatId: '1', text: 'Hello', sendId: 'send-1' };
  expect(await Promise.all([replies.start(message), replies.start(message)])).toEqual(['1', '1']);
  const listener = vi.fn();
  replies.subscribe('1', listener);
  await vi.runAllTimersAsync();
  expect(listener).toHaveBeenCalledTimes(2);
  expect(listener).not.toHaveBeenCalledWith({ error: NOT_SAVED });
  expect(await replies.start(message)).toBe('1');
  await vi.runAllTimersAsync();
  expect(model.calls).toHaveLength(1);
  expect(store.calls).toHaveLength(5);
  expect(reply(store, '1')).toMatchObject({ text: 'One', status: 'done' });
});

test('a refused start calls no model', async () => {
  const store = createMemoryStore();
  const model = createScriptedModel();
  const start = open(store, model).start({ chatId: '9', text: 'Hello', sendId: 'send-1' });
  await expect(start).rejects.toBeInstanceOf(ChatNotFoundError);
  expect(model.calls).toEqual([]);
});

test('a reply finishes and is stored in full with no page connected', async () => {
  const store = createMemoryStore();
  const pieces = ['One ', 'two ', 'three.'];
  const model = createScriptedModel({ pieces, pauseMilliseconds: 150 });
  await open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  expect(reply(store, '1')).toMatchObject({
    text: 'One two three.',
    status: 'done',
    events: [
      { number: 1, kind: 'text', payload: { text: 'One ' } },
      { number: 2, kind: 'text', payload: { text: 'two ' } },
      { number: 3, kind: 'text', payload: { text: 'three.' } },
      { number: 4, kind: 'finished', payload: { status: 'done' } },
    ],
  });
});

test('fast pieces are saved together', async () => {
  const store = createMemoryStore();
  const pieces = Array.from({ length: 50 }, (_, index) => `${index} `);
  const model = createScriptedModel({ pieces, pauseMilliseconds: 1 });
  await open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.advanceTimersByTimeAsync(99);
  await vi.runAllTimersAsync();
  const saves = store.calls.filter((name) => name === 'appendReplyText');
  expect(saves.length).toBeGreaterThan(0);
  expect(saves.length).toBeLessThanOrEqual(2);
  expect(reply(store, '1').text).toBe(pieces.join(''));
});

test('a piece is saved 100 ms after it arrives', async () => {
  const store = createMemoryStore();
  const model = createManualModel();
  await open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  model.send('One ');
  await vi.advanceTimersByTimeAsync(60);
  model.send('two');
  await vi.advanceTimersByTimeAsync(39);
  expect(reply(store, '1').text).toBe('');
  await vi.advanceTimersByTimeAsync(1);
  expect(reply(store, '1').text).toBe('One two');
  model.end({ status: 'done' });
  await vi.runAllTimersAsync();
});

test('pieces that arrive during a save wait for it and are saved together', async () => {
  const store = createMemoryStore();
  const model = createManualModel();
  await open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  store.makeSlow(500);
  model.send('One ');
  await vi.advanceTimersByTimeAsync(200);
  model.send('two ');
  await vi.advanceTimersByTimeAsync(200);
  model.send('three');
  await vi.advanceTimersByTimeAsync(199);
  expect(store.calls).toEqual(['startReply', 'appendReplyText']);
  await vi.advanceTimersByTimeAsync(700);
  expect(reply(store, '1').events.map((event) => event.payload)).toEqual([
    { text: 'One ' },
    { text: 'two three' },
  ]);
  model.end({ status: 'done' });
  await vi.runAllTimersAsync();
});

test('pages are told after the save', async () => {
  const store = createMemoryStore();
  const model = createManualModel();
  const replies = open(store, model);
  const replyId = await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  store.makeSlow(500);
  const savedWhenTold: string[] = [];
  replies.subscribe(replyId, () => {
    const saved = reply(store, replyId);
    savedWhenTold.push(`${saved.status}: ${saved.text}`);
  });
  const listenerThatLeft = vi.fn();
  replies.subscribe(replyId, listenerThatLeft)();

  model.send('One');
  await vi.advanceTimersByTimeAsync(599);
  expect(savedWhenTold).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(savedWhenTold).toEqual(['running: One']);
  model.end({ status: 'done' });
  await vi.advanceTimersByTimeAsync(499);
  expect(savedWhenTold).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(savedWhenTold).toEqual(['running: One', 'done: One']);
  expect(listenerThatLeft).not.toHaveBeenCalled();
});

test('a page that asks for a reply not running here is told it is lost', () => {
  const replies = open(createMemoryStore(), createScriptedModel());
  const listener = vi.fn();
  replies.subscribe('1', listener)();
  expect(listener.mock.calls).toEqual([[{ error: NOT_SAVED }]]);
});

test('a NUL character does not lose the rest of the text', async () => {
  const store = createMemoryStore();
  const model = createScriptedModel({ pieces: ['One\0 t\0', '\0', 'wo'] });
  await open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  expect(reply(store, '1')).toMatchObject({ text: 'One two', status: 'done' });
});

test('a character split between pieces is saved whole', async () => {
  const store = createMemoryStore();
  const pieces = ['One \ud83d', '\ude00 two', ' \ud83d'];
  const model = createScriptedModel({ pieces, pauseMilliseconds: 150 });
  await open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  expect(reply(store, '1').events.map((event) => event.payload)).toEqual([
    { text: 'One ' },
    { text: '\u{1F600} two' },
    { text: ' \uFFFD' },
    { status: 'done', error: undefined },
  ]);
});

test('half a character in the middle of the text is replaced', async () => {
  const store = createMemoryStore();
  const model = createScriptedModel({ pieces: ['a\ud83db\ude00c'] });
  await open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  expect(reply(store, '1').text).toBe('a\uFFFDb\uFFFDc');
});

test('stop ends the reply and keeps what arrived', async () => {
  const store = createMemoryStore();
  const model = createManualModel();
  const replies = open(store, model);
  const replyId = await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  model.send('One ');
  await vi.advanceTimersByTimeAsync(150);
  model.send('two');
  await vi.advanceTimersByTimeAsync(10);
  store.makeSlow(100);

  let isStopped = false;
  const stopping = replies.stop(replyId).then((result) => {
    isStopped = true;
    return result;
  });
  expect(model.calls[0]?.signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(199);
  expect(isStopped).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await stopping).toBe(true);
  expect(reply(store, replyId)).toMatchObject({ text: 'One two', status: 'stopped' });
  expect(store.finished).toEqual([
    { replyId, status: 'stopped', session: { sessionId: 'session-1', totals } },
  ]);
  expect(vi.getTimerCount()).toBe(0);
  expect(await replies.stop(replyId)).toBe(false);
  expect(await replies.stop('999')).toBe(false);
});

test('stop during a save keeps every piece', async () => {
  const store = createMemoryStore();
  const model = createManualModel();
  const replies = open(store, model);
  const replyId = await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  store.makeSlow(500);
  model.send('One ');
  await vi.advanceTimersByTimeAsync(200);
  model.send('two ', 'three');
  await vi.advanceTimersByTimeAsync(10);
  const stopping = replies.stop(replyId);
  await vi.runAllTimersAsync();
  expect(await stopping).toBe(true);
  expect(reply(store, replyId)).toMatchObject({ text: 'One two three', status: 'stopped' });
  expect(store.calls).toEqual(['startReply', 'appendReplyText', 'appendReplyText', 'finishReply']);
});

test('a failed model ends the reply as failed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = createMemoryStore();
  const refused = { status: 'failed', error: 'The API key was refused' } as const;
  const failing = createManualModel();
  const throwing = createManualModel();
  await open(store, failing).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  failing.send('One');
  failing.end(refused);
  await vi.runAllTimersAsync();
  await open(store, throwing).start({ chatId: '1', text: 'Hello', sendId: 'send-2' });
  throwing.send('Two');
  throwing.end(new Error('broken'));
  await vi.runAllTimersAsync();
  expect(reply(store, '1')).toMatchObject({ ...refused, text: 'One' });
  expect(reply(store, '2')).toMatchObject({
    text: 'Two',
    status: 'failed',
    error: 'The model could not reply',
  });
});

test('a failed save stops the reply and marks it failed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = createMemoryStore({ failAtCalls: [3] });
  const model = createManualModel();
  const replies = open(store, model);
  const replyId = await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  model.send('One ');
  await vi.advanceTimersByTimeAsync(100);
  model.send('two');
  await vi.advanceTimersByTimeAsync(100);
  expect(model.calls[0]?.signal.aborted).toBe(true);
  expect(reply(store, replyId)).toMatchObject({ text: 'One ', status: 'failed', error: NOT_SAVED });
  expect(store.finished).toEqual([
    {
      replyId,
      status: 'failed',
      error: NOT_SAVED,
      session: { sessionId: 'session-1', totals },
    },
  ]);
});

test('text that arrives after a failed save is not saved', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = createMemoryStore({ failAtCalls: [2] });
  const model = createManualModel();
  await open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  store.makeSlow(500);
  model.send('One ');
  await vi.advanceTimersByTimeAsync(200);
  model.send('two');
  await vi.runAllTimersAsync();
  expect(store.calls).toEqual(['startReply', 'appendReplyText', 'finishReply']);
  expect(reply(store, '1')).toMatchObject({ text: '', status: 'failed', error: NOT_SAVED });
});

test('an end that cannot be saved is saved as failed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = createMemoryStore({ failAtCalls: [3] });
  const model = createScriptedModel({ pieces: ['One'] });
  await open(store, model).start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  expect(reply(store, '1')).toMatchObject({ text: 'One', status: 'failed', error: NOT_SAVED });
});

test('a failed save that cannot be marked still tells the page', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // The first store fails to save the text and then the end, the second one the end twice.
  for (const failAtCalls of [
    [2, 3],
    [3, 4],
  ]) {
    const store = createMemoryStore({ failAtCalls });
    const replies = open(store, createScriptedModel({ pieces: ['One'], pauseMilliseconds: 10 }));
    const replyId = await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
    const listener = vi.fn();
    replies.subscribe(replyId, listener);
    await vi.runAllTimersAsync();
    expect(store.calls).toHaveLength(failAtCalls[1] ?? 0);
    expect(listener.mock.lastCall).toEqual([{ error: NOT_SAVED }]);
    expect(await replies.stop(replyId)).toBe(false);
  }
});

test('the next send saves an end that was lost, with the session it had', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = createMemoryStore({ failAtCalls: [3, 4] });
  const model = createScriptedModel({ pieces: ['One'], end: { totals } });
  const replies = open(store, model);
  await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  expect(reply(store, '1').status).toBe('running');

  expect(await replies.start({ chatId: '1', text: 'Again', sendId: 'send-2' })).toBe('2');
  await vi.runAllTimersAsync();
  expect(reply(store, '1')).toMatchObject({ text: 'One', status: 'done', error: undefined });
  expect(reply(store, '2')).toMatchObject({ text: 'One', status: 'done' });
  expect(model.calls.map((call) => call.sessionId)).toEqual([undefined, 'scripted-session']);
  expectLifecycleRules(store);
});

test('a lost end of a reply with lost text is saved as failed', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = createMemoryStore({ failAtCalls: [2, 3] });
  const replies = open(store, createScriptedModel({ pieces: ['One'] }));
  await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  await replies.start({ chatId: '1', text: 'Again', sendId: 'send-2' });
  expect(reply(store, '1')).toMatchObject({ text: '', status: 'failed', error: NOT_SAVED });
  await vi.runAllTimersAsync();
});

test('a chat stays busy while a lost end still cannot be saved, and is tried at each send', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // Calls 3 and 4 lose the end. Call 5 is the next start, calls 6 and 7 the saves it tries.
  const store = createMemoryStore({ failAtCalls: [3, 4, 6, 7] });
  store.addChat('2');
  const model = createScriptedModel({ pieces: ['One'] });
  const replies = open(store, model);
  await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  const again = { chatId: '1', text: 'Again', sendId: 'send-2' };
  await expect(replies.start(again)).rejects.toBeInstanceOf(ChatBusyError);
  expect(model.calls).toHaveLength(1);

  await replies.start({ chatId: '2', text: 'Elsewhere', sendId: 'send-3' });
  expect(reply(store, '1').status).toBe('running');
  expect(await replies.start(again)).toBe('3');
  expect(reply(store, '1').status).toBe('done');
  await vi.runAllTimersAsync();
  expectLifecycleRules(store);
});

test('two sends at once after a lost end start one reply', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = createMemoryStore({ failAtCalls: [3, 4] });
  const model = createScriptedModel({ pieces: ['One'] });
  const replies = open(store, model);
  await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  await vi.runAllTimersAsync();
  const sends = await Promise.allSettled([
    replies.start({ chatId: '1', text: 'Again', sendId: 'send-2' }),
    replies.start({ chatId: '1', text: 'And again', sendId: 'send-3' }),
  ]);
  expect(sends.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  await vi.runAllTimersAsync();
  expect(model.calls).toHaveLength(2);
  expectLifecycleRules(store);
});

test('without a session the model gets the earlier messages with the new one', async () => {
  const store = createMemoryStore();
  store.addEarlier(
    { role: 'user', text: 'My cat is called Pepper' },
    { role: 'assistant', text: 'A good' },
  );
  const startReply = vi.spyOn(store, 'startReply');
  const model = createScriptedModel();
  await open(store, model).start({ chatId: '1', text: "What's her name?", sendId: 'send-1' });
  expect(startReply.mock.lastCall?.[0]).toMatchObject({ text: "What's her name?" });
  expect(model.calls[0]?.text).toBe(
    `This chat goes on from these earlier messages:

User: My cat is called Pepper

You: A good

The user's new message:

What's her name?`,
  );
  await vi.runAllTimersAsync();
});

test('a stop whose end cannot be saved does not claim to have stopped', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = createMemoryStore({ failAtCalls: [2, 3] });
  const replies = open(store, createScriptedModel({ pauseMilliseconds: 10 }));
  const replyId = await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  expect(await replies.stop(replyId)).toBe(false);
});

test('no error text from the model or the database reaches a page or a saved message', async () => {
  const key = 'invented-key-1234';
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const secretError = Object.assign(new Error(`refused ${key}`), { detail: key });
  const pieces = ['One'];
  const stores = [
    createMemoryStore(),
    createMemoryStore({ failAtCalls: [2], error: secretError }),
    createMemoryStore({ failAtCalls: [2, 3], error: secretError }),
  ];
  const told: unknown[] = [];
  for (const store of stores) {
    const model = createManualModel();
    const replies = open(store, model);
    const replyId = await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
    replies.subscribe(replyId, (lost) => told.push(lost));
    model.send(...pieces);
    model.end(secretError);
    await vi.runAllTimersAsync();
  }
  expect(reply(stores[0] as MemoryStore, '1').error).toBe('The model could not reply');
  expect(told).toContainEqual({ error: NOT_SAVED });
  expect(log).toHaveBeenCalled();
  const saved = stores.map((store) => [...store.replies.values()]);
  const everything = JSON.stringify([saved, told, log.mock.calls.flat().map(String)]);
  expect(everything).not.toContain(key);
});

function expectLifecycleRules(store: MemoryStore) {
  const runningChats: string[] = [];
  for (const saved of store.replies.values()) {
    expect(saved.events.map((event) => event.number)).toEqual(saved.events.map((_, i) => i + 1));
    const textEvents = saved.events.filter((event) => event.kind === 'text');
    const texts = textEvents.map((event) => (event.payload as { text: string }).text);
    expect(saved.text).toBe(texts.join(''));
    const finishedAt = saved.events.findIndex((event) => event.kind === 'finished');
    if (saved.status === 'running') {
      expect(finishedAt).toBe(-1);
      runningChats.push(saved.chatId);
    } else {
      expect(finishedAt).toBe(saved.events.length - 1);
    }
  }
  expect(new Set(runningChats).size).toBe(runningChats.length);
}

const pausedPieces = { pieces: ['One ', 'two ', 'three'], pauseMilliseconds: 150 };

type Step = (replies: ReturnType<typeof createReplies>) => unknown;
const wait = (milliseconds: number) => () => vi.advanceTimersByTimeAsync(milliseconds);
const start = (chatId: string) => (replies: ReturnType<typeof createReplies>) =>
  replies.start({ chatId, text: 'Hello', sendId: randomUUID() });
const stop =
  (replyId: string, expected: boolean) =>
  async (replies: { stop: (id: string) => Promise<boolean> }) =>
    expect(await replies.stop(replyId)).toBe(expected);

const lifecycles: { name: string; steps: Step[]; statuses: ReplyStatus[] }[] = [
  {
    name: 'runs to its end',
    steps: [start('1'), wait(200), wait(200), wait(200)],
    statuses: ['done'],
  },
  {
    name: 'stop before the first piece',
    steps: [start('1'), stop('1', true), wait(1000)],
    statuses: ['stopped'],
  },
  {
    name: 'stop twice',
    steps: [
      start('1'),
      wait(200),
      (replies) => Promise.all([stop('1', true)(replies), stop('1', true)(replies)]),
      wait(1000),
    ],
    statuses: ['stopped'],
  },
  {
    name: 'stop after the end',
    steps: [start('1'), wait(1000), stop('1', false), wait(1000)],
    statuses: ['done'],
  },
  {
    name: 'a second start on a busy chat',
    steps: [
      start('1'),
      wait(200),
      (replies) => expect(start('1')(replies)).rejects.toBeInstanceOf(ChatBusyError),
      wait(1000),
    ],
    statuses: ['done'],
  },
  {
    name: 'a new start after the end',
    steps: [start('1'), wait(1000), start('1'), wait(200), stop('2', true), start('1'), wait(1000)],
    statuses: ['done', 'stopped', 'done'],
  },
  {
    name: 'stopAll with two chats running',
    steps: [start('1'), wait(200), start('2'), wait(200), (replies) => replies.stopAll()],
    statuses: ['stopped', 'stopped'],
  },
];

test.each(lifecycles)('reply lifecycle: $name', async ({ steps, statuses }) => {
  const store = createMemoryStore();
  store.addChat('2');
  const replies = open(store, createScriptedModel(pausedPieces));
  for (const step of steps) {
    await step(replies);
    expectLifecycleRules(store);
  }
  expect([...store.replies.values()].map((saved) => saved.status)).toEqual(statuses);
  expect(vi.getTimerCount()).toBe(0);
});

test('reply lifecycle: a store that fails at any one call breaks no rule', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // Call 1 starts the reply, 2 to 4 save its pieces and 5 ends it.
  for (const failingCall of [2, 3, 4, 5]) {
    const store = createMemoryStore({ failAtCalls: [failingCall] });
    const replies = open(store, createScriptedModel(pausedPieces));
    await replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
    for (let step = 0; step < 10; step += 1) {
      await vi.advanceTimersByTimeAsync(75);
      expectLifecycleRules(store);
    }
    expect(store.calls.length).toBeGreaterThanOrEqual(failingCall);
    expect(reply(store, '1')).toMatchObject({ status: 'failed', error: NOT_SAVED });
    await replies.start({ chatId: '1', text: 'Again', sendId: 'send-2' });
    await vi.runAllTimersAsync();
    expect(reply(store, '2')).toMatchObject({ status: 'done', text: 'One two three' });
    expectLifecycleRules(store);
  }
});

test('reply lifecycle: stopAll also stops a reply that is just starting', async () => {
  const store = createMemoryStore();
  store.makeSlow(50);
  const replies = open(store, createScriptedModel(pausedPieces));
  const starting = replies.start({ chatId: '1', text: 'Hello', sendId: 'send-1' });
  const stopping = replies.stopAll();
  await expect(replies.start({ chatId: '1', text: 'Late', sendId: 'send-2' })).rejects.toThrow(
    'shutting down',
  );
  await vi.runAllTimersAsync();
  await stopping;
  expect(reply(store, await starting).status).toBe('stopped');
  expect(store.calls).toEqual(['startReply', 'finishReply']);
});
