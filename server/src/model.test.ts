import { getEventListeners } from 'node:events';
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  createAgentModel,
  createScriptedModel,
  type Model,
  type ModelCall,
  type ModelEnd,
} from './model.ts';

type AgentInput = Parameters<typeof createAgentModel>[0];
type Prompt = AsyncIterable<SDKUserMessage>;
type Script = (call: {
  prompt: Prompt;
  interrupted: Promise<void>;
}) => AsyncGenerator<unknown, void>;

const apiKey = 'dummy-value-for-tests';
const generalFailure = 'The model could not reply';

const opusUsage = {
  inputTokens: 1,
  outputTokens: 20,
  cacheReadInputTokens: 300,
  cacheCreationInputTokens: 4000,
};
const helperUsage = {
  inputTokens: 5,
  outputTokens: 60,
  cacheReadInputTokens: 700,
  cacheCreationInputTokens: 8000,
};
const opusTotals = {
  inputTokens: 1,
  outputTokens: 20,
  cacheReadTokens: 300,
  cacheWriteTokens: 4000,
  costUsd: 0.25,
};

const initMessage = { type: 'system', subtype: 'init', apiKeySource: 'ANTHROPIC_API_KEY' };
const successResult = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'Hello there',
  session_id: 'session-1',
  total_cost_usd: 0.25,
  modelUsage: { opus: opusUsage },
};
const errorResult = {
  ...successResult,
  subtype: 'error_during_execution',
  is_error: true,
  errors: ['Something broke'],
};
const zeroUsage = {
  total_cost_usd: 0,
  modelUsage: {
    opus: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    },
  },
};

function textFrame(text: string, parentToolUseId: string | null = null) {
  return {
    type: 'stream_event',
    parent_tool_use_id: parentToolUseId,
    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  };
}

function assistantMessage(error?: string) {
  return {
    type: 'assistant',
    parent_tool_use_id: null,
    message: { role: 'assistant', content: [{ type: 'text', text: 'The full text' }] },
    error,
  };
}

function waitForever(): Promise<never> {
  return new Promise(() => {});
}

// Stands in for the SDK's query, so no test starts the agent.
function createFakeQuery(script: Script, firstMessages: unknown[] = [initMessage]) {
  const optionsSeen: Options[] = [];
  const interrupted = Promise.withResolvers<void>();
  const interrupt = vi.fn(async () => interrupted.resolve());
  const query = vi.fn((input: { prompt: Prompt; options: Options }) => {
    optionsSeen.push(input.options);
    const send = async function* () {
      yield* firstMessages;
      yield* script({ prompt: input.prompt, interrupted: interrupted.promise });
    };
    return Object.assign(send() as AsyncGenerator<SDKMessage, void>, { interrupt });
  });
  return { query, interrupt, optionsSeen };
}

// Receives messages whether or not anyone reads them, as the SDK does.
function createQueuedQuery() {
  const queue: unknown[] = [];
  let wakeReader = () => {};
  const send = (message: unknown) => {
    queue.push(message);
    wakeReader();
  };
  async function* read() {
    while (true) {
      while (queue.length > 0) yield queue.shift();
      await new Promise<void>((resolve) => {
        wakeReader = resolve;
      });
    }
  }
  const query = () => Object.assign(read(), { interrupt: async () => {} });
  return { query, send };
}

function agentModelWith(query: unknown): Model {
  return createAgentModel({
    query: query as AgentInput['query'],
    apiKey,
    configDirectory: '/srv/gengar/agent',
    path: '/usr/bin:/bin',
    home: '/srv/gengar',
  });
}

function modelSending(...messages: unknown[]): Model {
  const { query } = createFakeQuery(async function* () {
    yield* messages;
  });
  return agentModelWith(query);
}

function callWith(changes: Partial<ModelCall> = {}): ModelCall {
  return {
    text: 'Hello',
    model: 'opus',
    effort: 'high',
    signal: new AbortController().signal,
    ...changes,
  };
}

async function readReply(
  model: Model,
  call: ModelCall,
): Promise<{ pieces: string[]; end: ModelEnd }> {
  const reply = model.reply(call);
  const pieces: string[] = [];
  while (true) {
    const next = await reply.next();
    if (next.done) return { pieces, end: next.value };
    pieces.push(next.value);
  }
}

// The other clocks stay real, so a test sees that nothing but the stop limit is waited for.
function useFakeStopTimer(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test('passes the fixed options and a four-variable environment', async () => {
  const { query, optionsSeen } = createFakeQuery(async function* () {
    yield successResult;
  });
  const model = agentModelWith(query);
  await readReply(model, callWith({ sessionId: 'session-0' }));
  await readReply(model, callWith({ text: 'Another text', model: 'sonnet', effort: 'low' }));

  const [resumed, fresh] = optionsSeen;
  expect(resumed).toEqual({
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    verbatimPrompts: true,
    settings: { promptCacheTtl: '1h' },
    systemPrompt: { type: 'custom', prompt: expect.stringMatching(/\S/), snapshot: true },
    includePartialMessages: true,
    title: 'Gengar chat',
    cwd: '/srv/gengar/agent',
    model: 'opus',
    effort: 'high',
    abortController: expect.any(AbortController),
    resume: 'session-0',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: '/srv/gengar',
      CLAUDE_CONFIG_DIR: '/srv/gengar/agent',
      ANTHROPIC_API_KEY: apiKey,
    },
  });
  expect(fresh).toMatchObject({
    model: 'sonnet',
    effort: 'low',
    systemPrompt: resumed?.systemPrompt,
  });
  expect(fresh).not.toHaveProperty('resume');
});

test("ignores key and token variables of the server's own environment", async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'dummy-key-of-the-server');
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'dummy-token-of-the-server');
  vi.stubEnv('CLAUDE_CODE_PROMPT_CACHE_TTL', 'dummy-lifetime');
  const before = { ...process.env };
  const { query, optionsSeen } = createFakeQuery(async function* () {
    yield successResult;
  });
  await readReply(agentModelWith(query), callWith());

  const options = JSON.stringify(optionsSeen);
  expect(options).toContain(apiKey);
  expect(options).not.toContain('dummy-key-of-the-server');
  expect(options).not.toContain('dummy-token-of-the-server');
  expect(options).not.toContain('dummy-lifetime');
  expect({ ...process.env }).toEqual(before);
});

test('sends one message and closes the input after the result', async () => {
  const events: string[] = [];
  const sent: SDKUserMessage[] = [];
  const inputClosed = Promise.withResolvers<void>();
  const { query } = createFakeQuery(async function* ({ prompt }) {
    const readInput = async () => {
      for await (const message of prompt) sent.push(message);
      events.push('input closed');
      inputClosed.resolve();
    };
    void readInput();
    yield textFrame('Hi');
    await new Promise((resolve) => setTimeout(resolve, 20));
    events.push('result');
    yield successResult;
  });
  await readReply(agentModelWith(query), callWith({ text: 'What is new?' }));
  await inputClosed.promise;

  expect(sent).toEqual([
    {
      type: 'user',
      message: { role: 'user', content: 'What is new?' },
      parent_tool_use_id: null,
    },
  ]);
  expect(events).toEqual(['result', 'input closed']);
});

test('yields text from top-level partial frames only', async () => {
  const model = modelSending(
    { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start' } },
    {
      type: 'stream_event',
      parent_tool_use_id: null,
      event: { type: 'content_block_delta', delta: { type: 'thinking_delta', text: 'Hm' } },
    },
    textFrame('Hello '),
    textFrame('nested', 'tool-1'),
    textFrame('there'),
    assistantMessage(),
    successResult,
  );
  const { pieces } = await readReply(model, callWith());
  expect(pieces).toEqual(['Hello ', 'there']);
});

const endings: { name: string; messages: unknown[]; end: ModelEnd }[] = [
  {
    name: 'success',
    messages: [successResult],
    end: { status: 'done', sessionId: 'session-1', totals: opusTotals },
  },
  {
    name: 'no credit, with a success result',
    messages: [assistantMessage('billing_error'), successResult],
    end: {
      status: 'failed',
      error: 'The API key has no credit left',
      sessionId: 'session-1',
      totals: opusTotals,
    },
  },
  {
    name: 'refused key, with an error result',
    messages: [assistantMessage('authentication_failed'), errorResult],
    end: {
      status: 'failed',
      error: 'The API key was refused',
      sessionId: 'session-1',
      totals: opusTotals,
    },
  },
  {
    name: 'another model error, with a success result',
    messages: [assistantMessage('rate_limit'), successResult],
    end: { status: 'failed', error: generalFailure, sessionId: 'session-1', totals: opusTotals },
  },
  {
    name: 'error result',
    messages: [errorResult],
    end: { status: 'failed', error: generalFailure, sessionId: 'session-1', totals: opusTotals },
  },
  {
    name: 'success marked as an error',
    messages: [{ ...successResult, is_error: true }],
    end: { status: 'failed', error: generalFailure, sessionId: 'session-1', totals: opusTotals },
  },
  {
    name: 'failure with all counts zero',
    messages: [{ ...errorResult, ...zeroUsage }],
    end: { status: 'failed', error: generalFailure, sessionId: 'session-1' },
  },
  {
    name: 'failure with only a cost',
    messages: [{ ...errorResult, ...zeroUsage, total_cost_usd: 0.5 }],
    end: {
      status: 'failed',
      error: generalFailure,
      sessionId: 'session-1',
      totals: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.5,
      },
    },
  },
  {
    name: 'no result at all',
    messages: [textFrame('Hel')],
    end: { status: 'failed', error: generalFailure },
  },
  {
    name: 'no credit, without a result',
    messages: [assistantMessage('billing_error')],
    end: { status: 'failed', error: 'The API key has no credit left' },
  },
];

test.each(endings)('maps each ending: $name', async ({ messages, end }) => {
  expect((await readReply(modelSending(...messages), callWith())).end).toStrictEqual(end);
});

test('maps each ending: a query that throws at once or partway', async () => {
  const throwing = agentModelWith(() => {
    throw new Error('No such program');
  });
  const { query } = createFakeQuery(async function* () {
    yield textFrame('Hel');
    throw new Error('The process ended');
  });
  const { query: refusedKey } = createFakeQuery(async function* () {
    yield assistantMessage('authentication_failed');
    throw new Error('The process ended');
  });
  const failed = { status: 'failed', error: generalFailure };
  expect(await readReply(throwing, callWith())).toEqual({ pieces: [], end: failed });
  expect(await readReply(agentModelWith(query), callWith())).toEqual({
    pieces: ['Hel'],
    end: failed,
  });
  expect((await readReply(agentModelWith(refusedKey), callWith())).end).toEqual({
    status: 'failed',
    error: 'The API key was refused',
  });
});

test('sums totals over every model', async () => {
  const result = { ...successResult, modelUsage: { opus: opusUsage, helper: helperUsage } };
  const { end } = await readReply(modelSending(result), callWith());
  expect(end.totals).toEqual({
    inputTokens: 6,
    outputTokens: 80,
    cacheReadTokens: 1000,
    cacheWriteTokens: 12000,
    costUsd: 0.25,
  });
});

test('stops when the agent is not using the API key', async () => {
  const { query, optionsSeen } = createFakeQuery(
    async function* () {
      yield textFrame('Billed elsewhere');
      yield successResult;
    },
    [{ ...initMessage, apiKeySource: 'none' }],
  );
  expect(await readReply(agentModelWith(query), callWith())).toEqual({
    pieces: [],
    end: {
      status: 'failed',
      error: 'The agent would not use the API key, so it did not reply',
    },
  });
  expect(optionsSeen[0]?.abortController?.signal.aborted).toBe(true);
});

test.each([
  { name: 'text', messages: [textFrame('Billed elsewhere'), initMessage, successResult] },
  { name: 'a successful result', messages: [successResult] },
])('refuses $name before the agent says it uses the API key', async ({ messages }) => {
  const { query, optionsSeen } = createFakeQuery(async function* () {
    yield* messages;
  }, []);
  expect(await readReply(agentModelWith(query), callWith())).toEqual({
    pieces: [],
    end: {
      status: 'failed',
      error: 'The agent would not use the API key, so it did not reply',
    },
  });
  expect(optionsSeen[0]?.abortController?.signal.aborted).toBe(true);
});

test('a failure before the agent names its key keeps its own sentence', async () => {
  const { query } = createFakeQuery(async function* () {
    yield assistantMessage('authentication_failed');
    yield successResult;
  }, []);
  expect((await readReply(agentModelWith(query), callWith())).end).toMatchObject({
    status: 'failed',
    error: 'The API key was refused',
  });
});

test('a stop before the agent names its key is stopped and yields no text', async () => {
  const stop = new AbortController();
  const { query } = createFakeQuery(async function* ({ interrupted }) {
    await interrupted;
    yield textFrame('Billed elsewhere');
    yield successResult;
  }, []);
  const reading = readReply(agentModelWith(query), callWith({ signal: stop.signal }));
  stop.abort();
  expect(await reading).toEqual({
    pieces: [],
    end: { status: 'stopped', sessionId: 'session-1', totals: opusTotals },
  });
});

test('stop interrupts and keeps the cost', async () => {
  const stop = new AbortController();
  const { query, interrupt, optionsSeen } = createFakeQuery(async function* ({ interrupted }) {
    yield textFrame('Hel');
    await interrupted;
    yield errorResult;
  });
  const reply = agentModelWith(query).reply(callWith({ signal: stop.signal }));
  expect(await reply.next()).toEqual({ done: false, value: 'Hel' });
  expect(interrupt).not.toHaveBeenCalled();
  stop.abort();

  expect(await reply.next()).toEqual({
    done: true,
    value: { status: 'stopped', sessionId: 'session-1', totals: opusTotals },
  });
  expect(interrupt).toHaveBeenCalledTimes(1);
  expect(optionsSeen[0]?.abortController?.signal.aborted).toBe(false);
});

test('a stopped call that reports only zeros has no totals', async () => {
  const stop = new AbortController();
  const { query } = createFakeQuery(async function* ({ interrupted }) {
    yield textFrame('Hel');
    await interrupted;
    yield { ...errorResult, ...zeroUsage };
  });
  const reply = agentModelWith(query).reply(callWith({ signal: stop.signal }));
  await reply.next();
  stop.abort();
  expect(await reply.next()).toStrictEqual({
    done: true,
    value: { status: 'stopped', sessionId: 'session-1' },
  });
});

test('stop aborts after five seconds', async () => {
  useFakeStopTimer();
  const stop = new AbortController();
  const { query, interrupt, optionsSeen } = createFakeQuery(async function* () {
    yield textFrame('Hel');
    await waitForever();
  });
  const reply = agentModelWith(query).reply(callWith({ signal: stop.signal }));
  await reply.next();
  const ending = reply.next();
  stop.abort();

  await vi.advanceTimersByTimeAsync(4999);
  expect(optionsSeen[0]?.abortController?.signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(optionsSeen[0]?.abortController?.signal.aborted).toBe(true);
  expect(await ending).toStrictEqual({ done: true, value: { status: 'stopped' } });
  expect(interrupt).toHaveBeenCalledTimes(1);
});

test('stop ends the agent after five seconds even when nobody reads the reply', async () => {
  useFakeStopTimer();
  const stop = new AbortController();
  const { query, optionsSeen } = createFakeQuery(async function* () {
    yield textFrame('Hel');
    await waitForever();
  });
  const reply = agentModelWith(query).reply(callWith({ signal: stop.signal }));
  await reply.next();
  stop.abort();
  await vi.advanceTimersByTimeAsync(5000);
  expect(optionsSeen[0]?.abortController?.signal.aborted).toBe(true);
  expect(await reply.next()).toStrictEqual({ done: true, value: { status: 'stopped' } });
});

test('a result that arrived in time keeps its cost when the reader comes back late', async () => {
  useFakeStopTimer();
  const stop = new AbortController();
  const { query, send } = createQueuedQuery();
  send(initMessage);
  send(textFrame('Hel'));
  const reply = agentModelWith(query).reply(callWith({ signal: stop.signal }));
  await reply.next();
  stop.abort();
  send(textFrame('lo'));
  send(errorResult);
  await vi.advanceTimersByTimeAsync(6000);

  expect(await reply.next()).toEqual({ done: false, value: 'lo' });
  expect(await reply.next()).toEqual({
    done: true,
    value: { status: 'stopped', sessionId: 'session-1', totals: opusTotals },
  });
});

test('a stop request the agent does not take is logged without its error', async () => {
  const stop = new AbortController();
  const continued = Promise.withResolvers<void>();
  const { query, interrupt } = createFakeQuery(async function* () {
    yield textFrame('Hel');
    await continued.promise;
    yield errorResult;
  });
  interrupt.mockRejectedValue(new Error(`Request with ${apiKey} failed`));
  const reply = agentModelWith(query).reply(callWith({ signal: stop.signal }));
  await reply.next();
  stop.abort();
  continued.resolve();
  expect((await reply.next()).value).toMatchObject({ status: 'stopped' });
  expect(vi.mocked(console.error).mock.calls).toEqual([
    ['The agent did not take the stop request'],
  ]);
});

test('a process that ends without a result after a stop is a stopped call', async () => {
  const scripts: Script[] = [
    async function* ({ interrupted }) {
      yield textFrame('Hel');
      await interrupted;
    },
    async function* ({ interrupted }) {
      yield textFrame('Hel');
      await interrupted;
      throw new Error('The process ended');
    },
  ];
  for (const script of scripts) {
    const stop = new AbortController();
    const reply = agentModelWith(createFakeQuery(script).query).reply(
      callWith({ signal: stop.signal }),
    );
    await reply.next();
    stop.abort();
    expect(await reply.next()).toStrictEqual({ done: true, value: { status: 'stopped' } });
  }
});

test('a call stopped before it starts never reaches the model', async () => {
  const { query } = createFakeQuery(async function* () {
    yield successResult;
  });
  const call = callWith({ signal: AbortSignal.abort() });
  expect(await readReply(agentModelWith(query), call)).toEqual({
    pieces: [],
    end: { status: 'stopped' },
  });
  expect(query).not.toHaveBeenCalled();
});

test('a finished call no longer listens for a stop', async () => {
  vi.useFakeTimers();
  const stop = new AbortController();
  const { query, interrupt } = createFakeQuery(async function* () {
    yield successResult;
  });
  await readReply(agentModelWith(query), callWith({ signal: stop.signal }));
  stop.abort();
  expect(interrupt).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('a stopped call leaves no timer behind', async () => {
  vi.useFakeTimers();
  const stop = new AbortController();
  const { query } = createFakeQuery(async function* ({ interrupted }) {
    yield textFrame('Hel');
    await interrupted;
    yield errorResult;
  });
  const reply = agentModelWith(query).reply(callWith({ signal: stop.signal }));
  await reply.next();
  stop.abort();
  await reply.next();
  expect(vi.getTimerCount()).toBe(0);
});

test('leaving a reply partway ends the agent', async () => {
  const { query, optionsSeen } = createFakeQuery(async function* () {
    yield textFrame('Hel');
    await waitForever();
  });
  for await (const _piece of agentModelWith(query).reply(callWith())) break;
  expect(optionsSeen[0]?.abortController?.signal.aborted).toBe(true);
});

test('the key is in no error and no log', async () => {
  const leaking = `Request with ${apiKey} failed`;
  const { query: failsPartway } = createFakeQuery(async function* () {
    yield textFrame('Hel');
    throw new Error(leaking);
  });
  const models = [
    agentModelWith(() => {
      throw new Error(leaking);
    }),
    agentModelWith(failsPartway),
    modelSending({ ...errorResult, errors: [leaking] }),
    modelSending({ ...successResult, is_error: true, result: leaking }),
    modelSending(assistantMessage('authentication_failed'), { ...successResult, result: leaking }),
  ];
  for (const model of models) {
    // A thrown error would fail the test here, so nothing is left to leak through one.
    const { end } = await readReply(model, callWith());
    expect(end.status).toBe('failed');
    expect(JSON.stringify(end)).not.toContain(apiKey);
  }

  const logged = [...vi.mocked(console.error).mock.calls, ...vi.mocked(console.log).mock.calls];
  expect(logged).toHaveLength(models.length);
  for (const values of logged) {
    for (const value of values) expect(value).toEqual(expect.any(String));
  }
  expect(JSON.stringify(logged)).not.toContain(apiKey);
});

test('scripted model: yields its pieces in order and records each call', async () => {
  const model = createScriptedModel({ pieces: ['One ', 'two'] });
  const first = callWith();
  const second = callWith({ sessionId: 'session-7' });
  expect(await readReply(model, first)).toEqual({
    pieces: ['One ', 'two'],
    end: { status: 'done', sessionId: 'scripted-session' },
  });
  expect((await readReply(model, second)).end).toEqual({ status: 'done', sessionId: 'session-7' });
  expect(model.calls).toEqual([first, second]);
});

test('scripted model: has a default sentence of several words', async () => {
  const { pieces } = await readReply(createScriptedModel(), callWith());
  expect(pieces.length).toBeGreaterThan(1);
  for (const piece of pieces) expect(piece.trim()).toMatch(/^\S+$/);
});

test('scripted model: ends as it is told to', async () => {
  const end = { status: 'failed', error: generalFailure, totals: opusTotals } as const;
  const model = createScriptedModel({ pieces: ['One'], end });
  expect(await readReply(model, callWith())).toEqual({
    pieces: ['One'],
    end: { ...end, sessionId: 'scripted-session' },
  });
});

test('scripted model: waits before each piece', async () => {
  vi.useFakeTimers();
  const model = createScriptedModel({ pieces: ['One ', 'two'], pauseMilliseconds: 1000 });
  const pieces: string[] = [];
  const reading = (async () => {
    for await (const piece of model.reply(callWith())) pieces.push(piece);
  })();
  await vi.advanceTimersByTimeAsync(999);
  expect(pieces).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(pieces).toEqual(['One ']);
  await vi.advanceTimersByTimeAsync(1000);
  expect(pieces).toEqual(['One ', 'two']);
  await reading;
});

test('scripted model: a stop between two pieces ends the reply at once', async () => {
  vi.useFakeTimers();
  const stop = new AbortController();
  const model = createScriptedModel({ pieces: ['One ', 'two'], pauseMilliseconds: 1000 });
  const reading = readReply(model, callWith({ signal: stop.signal }));
  await vi.advanceTimersByTimeAsync(1500);
  stop.abort();
  expect(await reading).toEqual({ pieces: ['One '], end: { status: 'stopped' } });
  expect(vi.getTimerCount()).toBe(0);
});

test('scripted model: a stop before the start or after the last piece still stops', async () => {
  const model = createScriptedModel({ pieces: ['One'] });
  expect(await readReply(model, callWith({ signal: AbortSignal.abort() }))).toEqual({
    pieces: [],
    end: { status: 'stopped' },
  });

  const stop = new AbortController();
  const reply = model.reply(callWith({ signal: stop.signal }));
  await reply.next();
  stop.abort();
  expect(await reply.next()).toEqual({ done: true, value: { status: 'stopped' } });
});

test('scripted model: a call stopped before it starts does not wait', async () => {
  vi.useFakeTimers();
  const model = createScriptedModel({ pauseMilliseconds: 1000 });
  await readReply(model, callWith({ signal: AbortSignal.abort() }));
  expect(vi.getTimerCount()).toBe(0);
});

test('scripted model: a reply leaves no listeners on its signal', async () => {
  const { signal } = new AbortController();
  await readReply(createScriptedModel(), callWith({ signal }));
  expect(getEventListeners(signal, 'abort')).toEqual([]);
});
