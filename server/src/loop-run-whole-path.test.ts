import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import { createCommandGate } from './command-gate.ts';
import { createCredit } from './credit.ts';
import { inTransaction } from './database.ts';
import type { Explanations } from './explanations.ts';
import { createLoopMoney, type LoopMoney, lockMoney } from './loop-money.ts';
import { createLoopRuns, type LoopRuns } from './loop-runs.ts';
import { createLoops, type Loops } from './loops.ts';
import { applyMigrations } from './migrate.ts';
import { agentOptions, type Model, type ModelCall, type ModelEnd } from './model.ts';
import { createReplies, type Replies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

// The database stamps the end of a reply with its own time, so the tests have the real time too.
const NOW = new Date();
const isMiddleOfMonth = NOW.getUTCDate() >= 8 && NOW.getUTCDate() <= 22;
// A week or more from its start and its end, so that no test runs over the edge of a cycle.
const CREDIT = { sizeUsd: 200, cycleDay: isMiddleOfMonth ? 1 : 15 };
const REPLY_COST_USD = 0.5;
const ROUNDS = 100;
// A wait for a lock takes longer beside other work.
vi.setConfig({ testTimeout: 20_000, expect: { poll: { timeout: 10_000, interval: 5 } } });
const MANY_ROUNDS = { timeout: 180_000 };

const BUSY =
  'A run or a reply under way holds the money that is left. Press Allow again when it has ended';
const AT_OWN_LIMIT =
  'This loop is at its limit of $5.00. Raise it under Edit, then press Allow again';
const AT_LIMIT_FOR_ALL =
  'All loops are at their limit of $50.00. Raise it under Loops, then press Allow again';
const CLOSED_BY_END = 'The loop has ended, so this command cannot be allowed';
const CLOSED_BY_DELETE = 'The loop was deleted, so this command cannot be allowed';
const RUN_ENDED = 'This run has ended, so this command cannot be allowed';
const NO_LOOPS = 'This server runs no loops, so this command cannot be decided';
const NO_LONGER_WAITS = 'This command no longer waits for a decision';
const HAS_A_REPLY = 'This chat already has a reply running';

/** What the model does in one reply. */
type Turn = {
  /** What it gives to the tool that ends the run. Without it the tool is not called. */
  finish?: { say?: string };
  play?: (call: ModelCall) => Promise<ModelEnd>;
};

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
let money: LoopMoney;
let loops: Loops;
let loopRuns: LoopRuns;
let replies: Replies;
let app: FastifyInstance;
let calls: ModelCall[];
let turns: Turn[];
let log: ReturnType<typeof vi.spyOn>;
const stopReply = vi.fn<Replies['stop']>();

beforeEach(async () => {
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
  calls = [];
  turns = [];
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  const now = () => NOW;
  money = createLoopMoney({ pool, credit: CREDIT, now });
  loops = createLoops({ pool, now, creditSizeUsd: CREDIT.sizeUsd });
  stopReply.mockReset().mockImplementation((replyId) => replies.stop(replyId));
  loopRuns = createLoopRuns({ pool, money, store, credit: CREDIT, stopReply, now });
  replies = createReplies({
    store,
    model: playedModel,
    commandGateFor: (reply) => createCommandGate({ store, ...reply, now }),
    loopRuns,
  });
  app = open({ loopRuns });
});

afterEach(async () => {
  await app?.close();
  vi.restoreAllMocks();
  if (url === undefined) return;
  await dropSchema();
});

const playedModel: Model = {
  async *reply(call) {
    calls.push(call);
    const { finish, play } = turns.shift() ?? saying();
    if (finish) {
      yield { kind: 'tool_call_started', callId: 'end', name: 'mcp__run__finish', input: {} };
      await call.loopRun?.onFinish(finish);
      yield { kind: 'tool_call_finished', callId: 'end', status: 'done', result: 'Kept' };
    }
    return play ? play(call) : doneEnd();
  },
};

const noExplanations: Explanations = {
  explain: () => Promise.reject(new Error('No explanation is asked for here')),
  stopAll: async () => {},
};

function open(wired: { loopRuns?: LoopRuns }): FastifyInstance {
  const opened = buildApp({ mode: 'development' });
  addChatRoutes(opened, {
    store,
    replies,
    credit: createCredit(store, CREDIT),
    explanations: noExplanations,
    sessionFiles: { removeLeft: async () => {} },
    whyAgentCannotSend: () => undefined,
    ...wired,
  });
  return opened;
}

const doneEnd = (): ModelEnd => ({
  status: 'done',
  sessionId: randomUUID(),
  totals: {
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: REPLY_COST_USD,
  },
});

async function addCommand({ memoryOrigin }: ModelCall, command: string, isSudo = false) {
  if (memoryOrigin === undefined) throw new Error('The reply has no origin');
  const { chatId, replyId } = memoryOrigin;
  await store.addWaitingCommand({
    chatId,
    replyId,
    callId: randomUUID(),
    input: { command },
    command,
    isSudo,
    protectedService: null,
    waitsBecause: 'delete',
    isCodeNoted: false,
  });
}

/** Asks for these commands and ends. */
const asking = (...commands: string[]): Turn => ({
  async play(call) {
    for (const command of commands) await addCommand(call, command);
    return doneEnd();
  },
});

const saying = (say?: string): Turn => ({ finish: { say } });

/** Asks for these commands and runs on until it is stopped. */
const holding = (...commands: string[]): Turn => ({
  async play(call) {
    for (const command of commands) await addCommand(call, command);
    await new Promise((resolve) => {
      call.signal.addEventListener('abort', resolve);
      if (call.signal.aborted) resolve(undefined);
    });
    return { status: 'stopped' };
  },
});

async function addLoop(changes: Record<string, unknown> = {}): Promise<string> {
  const loop = {
    name: 'Free disk space',
    task: 'Look at each disk',
    when_kind: 'self',
    model: 'opus',
    last_day: '2099-01-31',
    next_run_at: NOW,
    made_at: NOW,
    ...changes,
  };
  const places = Object.keys(loop).map((_, index) => `$${index + 1}`);
  const { rows } = await pool.query(
    `insert into loops (${Object.keys(loop).join()}) values (${places.join()}) returning id`,
    Object.values(loop),
  );
  return rows[0].id;
}

const changeLoop = (loopId: string, column: string, value: unknown) =>
  pool.query(`update loops set ${column} = $2 where id = $1`, [loopId, value]);

async function readLoop(loopId: string) {
  return (await pool.query('select * from loops where id = $1', [loopId])).rows[0];
}

/** The newest run of the loop. */
async function readRun(loopId: string) {
  const { rows } = await pool.query(
    'select * from loop_runs where loop_id = $1 order by id desc limit 1',
    [loopId],
  );
  return rows[0];
}

async function readCommands(chatId: string) {
  const { rows } = await pool.query(
    'select id, command, status from commands where chat_id = $1 order by id',
    [chatId],
  );
  return rows;
}

const statusesOf = async (chatId: string) =>
  (await readCommands(chatId)).map(({ status }) => status);

const isInState = (loopId: string, state: string) =>
  expect.poll(async () => (await readRun(loopId)).state).toBe(state);

/** Starts a run of the loop whose first reply plays this turn. */
async function startRun(loopId: string, turn: Turn) {
  turns.push(turn);
  expect(await loopRuns.start(loopId, replies.start)).toEqual({ started: expect.any(String) });
  return readRun(loopId);
}

/** A run that waits for the answer to these commands. */
async function startWaiting(loopId: string, ...commands: string[]) {
  const asked = commands.length === 0 ? ['rm old.txt'] : commands;
  const { chat_id: chatId } = await startRun(loopId, asking(...asked));
  await isInState(loopId, 'waiting');
  const ids: string[] = (await readCommands(chatId)).map(({ id }) => id);
  return { chatId, commandIds: ids, commandId: ids[0] ?? '' };
}

/** A run whose reply runs on, and its commands, which wait already. */
async function startHolding(loopId: string, ...commands: string[]) {
  const { chat_id: chatId } = await startRun(loopId, holding(...commands));
  await expect.poll(() => readCommands(chatId)).toHaveLength(commands.length);
  const { rows } = await pool.query("select id from messages where status = 'running'");
  return { chatId, replyId: String(rows[0].id), commandId: (await readCommands(chatId))[0]?.id };
}

async function post(path: string, payload?: object, to = app) {
  const headers = { origin: 'http://localhost' };
  const { statusCode, body } = await to.inject({ method: 'POST', url: path, headers, payload });
  return body === '' ? { statusCode } : { statusCode, ...JSON.parse(body) };
}

const decide = (commandId: string, decision: 'allow' | 'deny', to = app) =>
  post(`/api/commands/${commandId}/decision`, { decision }, to);

const stopRun = (chatId: string) => loopRuns.stop(chatId, store.denyCommand);

const denyInRun = (commandId: string, chatId: string) =>
  loopRuns.deny({ commandId, chatId }, store.denyCommand);

const refusal = (error: string) => ({ statusCode: 409, error });

/** What a route does for the delete of a loop. */
async function deleteLoop(loopId: string) {
  await loops.delete(loopId);
  await loopRuns.endWithLoop(loopId);
}

/** The cost of another run of the loop, or of a chat of the owner. */
async function spend(loopId: string | null, costUsd: number) {
  const chat = await pool.query('insert into chats (loop_id) values ($1) returning id', [loopId]);
  await pool.query(
    `insert into messages (chat_id, role, status, cost_usd, finished_at)
     values ($1, 'assistant', 'done', $2, $3)`,
    [chat.rows[0].id, costUsd, NOW],
  );
}

/** The page puts the sentence between words of its own, so it brings none of them and no full stop. */
function expectReadsWell(sentence: string) {
  const drawn = `Not allowed. ${sentence}. The command still waits.`;
  expect(drawn.match(/not allowed/gi)).toHaveLength(1);
  expect(drawn).not.toMatch(/\.\s*\.|[,:;]\./);
  expect(sentence).toMatch(/^[A-Z]/);
}

test('the sentences have the form of their route', () => {
  const readme = readFileSync(join(import.meta.dirname, '../../README.md'), 'utf8');
  const ofRuns = [AT_OWN_LIMIT, AT_LIMIT_FOR_ALL, BUSY, CLOSED_BY_END, CLOSED_BY_DELETE, RUN_ENDED];
  for (const sentence of [...ofRuns, NO_LOOPS, NO_LONGER_WAITS, HAS_A_REPLY]) {
    expectReadsWell(sentence);
    expect(readme).toContain(`| 409 | \`${sentence}\``);
  }
});

const WAITING = { state: 'waiting', reserved_usd: null, result: null };

databaseTest.each([
  ['own', AT_OWN_LIMIT],
  ['all', AT_LIMIT_FOR_ALL],
  [
    'credit',
    /^The credit of this month is used up\. Press Allow again from \w{3} \d+ \w{3} \d{4}, 05:30$/,
  ],
])('allow at the last cent: %s', async (limit, sentence) => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  const spendOfLimit = async (usd: number) => {
    if (limit === 'own') await spend(loopId, usd);
    if (limit === 'all') await spend(await addLoop(), usd);
    if (limit === 'credit') await spend(null, usd);
  };
  const size = { own: 5, all: 50, credit: 200 }[limit] ?? 0;
  await spendOfLimit(size - REPLY_COST_USD - 0.01);
  await spendOfLimit(0.001);
  const refused = await decide(commandId, 'allow');
  expect(refused.statusCode).toBe(409);
  expect(refused.error).toMatch(sentence);
  expectReadsWell(refused.error);
  expect(await readRun(loopId)).toMatchObject(WAITING);
  expect(await statusesOf(chatId)).toEqual(['waiting']);
  expect((await readLoop(loopId)).tell_kind).toBe('waits');
  expect(calls).toHaveLength(1);

  await pool.query('delete from messages where cost_usd = 0.001');
  expect(await decide(commandId, 'allow')).toMatchObject({ statusCode: 202 });
  await isInState(loopId, 'ended');
  expect(calls[1]?.loopRun?.budgetUsd).toBe(0.01);
});

databaseTest('allow while a run holds the money', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  const other = await startHolding(await addLoop({ month_limit_usd: 50 }));
  expect(await decide(commandId, 'allow')).toEqual(refusal(BUSY));
  expect(await readRun(loopId)).toMatchObject(WAITING);
  expect(await statusesOf(chatId)).toEqual(['waiting']);

  await replies.stop(other.replyId);
  expect(await decide(commandId, 'allow')).toMatchObject({ statusCode: 202 });
});

databaseTest('allow while a reply of a chat holds the money', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  const ownersChatId = await store.createChat();
  const message = { chatId: ownersChatId, text: 'Hello', sendId: 'send-1' };
  const reply = await store.startReply({ ...message, model: 'opus', effort: 'high' });
  await store.saveCostSoFar(reply.replyId, 200);
  expect(await decide(commandId, 'allow')).toEqual(refusal(BUSY));
  expect(await readRun(loopId)).toMatchObject(WAITING);
  expect(await statusesOf(chatId)).toEqual(['waiting']);
});

databaseTest.each([
  ['before its run was closed', false],
  ['after its run was closed', true],
])('allow after the end: %s', async (_name, isClosed) => {
  const loopId = await addLoop();
  const { commandId } = await startWaiting(loopId);
  await changeLoop(loopId, 'ended_at', NOW);
  if (isClosed) await loopRuns.endWithLoop(loopId);
  expect(await decide(commandId, 'allow')).toEqual(refusal(CLOSED_BY_END));
  await loopRuns.settle((await readRun(loopId)).chat_id);
  expect(await readRun(loopId)).toMatchObject({ state: 'ended', result: 'closed' });
  expect(calls).toHaveLength(1);
});

databaseTest('allow after the delete', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  // The server can stop between the two steps of a delete.
  await loops.delete(loopId);
  expect(await decide(commandId, 'allow')).toEqual(refusal(CLOSED_BY_DELETE));
  await loopRuns.endWithLoop(loopId);
  expect(await decide(commandId, 'allow')).toEqual(refusal(CLOSED_BY_DELETE));
  expect((await store.readChat(chatId))?.at(-1)?.commands[0]?.loopClosed).toBe('deleted');
  expect(calls).toHaveLength(1);
});

databaseTest('allow after delete and set again', async () => {
  const loopId = await addLoop();
  const { commandId } = await startWaiting(loopId);
  await deleteLoop(loopId);
  // The loop goes on, but not with this run.
  await changeLoop(loopId, 'deleted_at', null);
  expect(await decide(commandId, 'allow')).toEqual(refusal(RUN_ENDED));
  expect(calls).toHaveLength(1);
});

databaseTest('allow while paused', async () => {
  const loopId = await addLoop();
  const { commandId } = await startWaiting(loopId);
  await loops.pause(loopId);
  turns.push(saying('The file is gone'));
  const allowed = await decide(commandId, 'allow');
  expect(allowed).toEqual({ statusCode: 202, replyId: expect.any(String) });
  await isInState(loopId, 'ended');
  expect(await readRun(loopId)).toMatchObject({ result: 'said', words: 'The file is gone' });
  expect((await readLoop(loopId)).pause_reason).toBe('owner');
});

databaseTest('a start that fails', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId, {
    async play(call) {
      await addCommand(call, 'sudo reboot', true);
      await addCommand(call, 'rm old.txt');
      return doneEnd();
    },
  });
  await isInState(loopId, 'waiting');
  const [{ id: commandId }] = await readCommands(chatId);
  const noSudo = 'Gengar has no sudo helper yet, so this command cannot run';
  expect(await decide(commandId, 'allow')).toEqual(refusal(noSudo));
  expect(await readRun(loopId)).toMatchObject(WAITING);
  expect(await statusesOf(chatId)).toEqual(['waiting', 'waiting']);
  // The owner has just seen it, and needs no second notification.
  expect((await readLoop(loopId)).tell_kind).toBeNull();
  expect(calls).toHaveLength(1);
});

databaseTest('an Allow that is not committed leaves the run free', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  await pool.query(
    `create function refuse() returns trigger language plpgsql as
     $$ begin raise exception 'No commit'; end $$`,
  );
  await pool.query(
    `create constraint trigger no_commit after update on loop_runs
     deferrable initially deferred for each row execute function refuse()`,
  );
  const approve = vi.fn(replies.approve);
  const allowing = loopRuns.allow({ chatId, commandId, alwaysAllow: false }, approve);
  await expect(allowing).rejects.toThrow('No commit');
  expect(approve).not.toHaveBeenCalled();
  await pool.query('drop trigger no_commit on loop_runs');
  expect(await readRun(loopId)).toMatchObject(WAITING);
  await decide(commandId, 'deny');
  expect((await readRun(loopId)).result).toBe('denied');
});

databaseTest('a start whose answer is lost leaves the run to its reply', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  const allowing = loopRuns.allow({ chatId, commandId, alwaysAllow: false }, async (approval) => {
    await store.allowCommand({ ...approval, now: NOW });
    throw new Error('The connection is gone');
  });
  await expect(allowing).rejects.toThrow('The connection is gone');
  expect(await readRun(loopId)).toMatchObject({ state: 'running', reserved_usd: '4.5' });
});

databaseTest('a command denied while it is being allowed ends the run', async () => {
  const loopId = await addLoop();
  const { chatId, commandIds } = await startWaiting(loopId, 'rm a.txt', 'rm b.txt');
  const [first = '', second = ''] = commandIds;
  await decide(first, 'allow');
  await isInState(loopId, 'waiting');
  const allowing = loopRuns.allow(
    { chatId, commandId: second, alwaysAllow: false },
    async (approval) => {
      await denyInRun(second, chatId);
      return replies.approve(approval);
    },
  );
  await expect(allowing).rejects.toThrow('is denied');
  expect(await readRun(loopId)).toMatchObject({ result: 'denied', reserved_usd: null });
});

databaseTest('not wired', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  const without = open({});
  const before = await readRun(loopId);
  for (const decision of ['allow', 'deny'] as const) {
    expect(await decide(commandId, decision, without)).toEqual(refusal(NO_LOOPS));
  }
  expect(await statusesOf(chatId)).toEqual(['waiting']);
  expect(await readRun(loopId)).toEqual(before);
  await without.close();
});

databaseTest('the bound holds after Allow', async () => {
  const loopId = await addLoop({ model: 'fable' });
  const { commandId } = await startWaiting(loopId);
  await spend(loopId, 1);
  turns.push(holding());
  await decide(commandId, 'allow');
  await expect.poll(() => calls.length).toBe(2);
  const [first, call] = calls;
  if (call === undefined) throw new Error('No reply after Allow');
  expect(await readRun(loopId)).toMatchObject({ state: 'running', reserved_usd: '3.5' });
  expect(call).toMatchObject({ model: 'fable', effort: 'medium', loopRun: { budgetUsd: 3.5 } });
  expect(call.text).toMatch(/^On the page the user allowed this command to run once/);
  expect(call.sessionId).toBeDefined();
  expect(first?.sessionId).toBeUndefined();

  const toy = (name: string) => ({
    server: () => createSdkMcpServer({ name }),
    toolNames: [`mcp__${name}__toy`],
    instructions: `Use ${name}`,
  });
  const settings = {
    apiKey: 'not-a-real-key',
    configDirectory: '/nonexistent/config',
    path: '/usr/bin:/bin',
    home: '/nonexistent/home',
    reminders: toy('reminders'),
    loopRuns: { finish: toy('run'), memory: toy('memory'), instructions: 'A run' },
  };
  const options = agentOptions(settings, call, new AbortController());
  expect(options).toMatchObject({
    maxBudgetUsd: 3.5,
    systemPrompt: { type: 'custom', prompt: 'A run' },
  });
  expect(Object.keys(options.mcpServers ?? {}).sort()).toEqual(['memory', 'run']);
});

databaseTest('deny', async () => {
  const loopId = await addLoop({ failed_in_a_row: 2 });
  const { chatId, commandId } = await startWaiting(loopId);
  expect((await readLoop(loopId)).tell_kind).toBe('waits');
  expect(await decide(commandId, 'deny')).toEqual({ statusCode: 204 });
  expect(await readRun(loopId)).toMatchObject({ state: 'ended', result: 'denied', ended_at: NOW });
  expect(await readLoop(loopId)).toMatchObject({ tell_kind: null, failed_in_a_row: 0 });
  expect(await statusesOf(chatId)).toEqual(['denied']);
  expect(calls).toHaveLength(1);
  await startRun(loopId, saying());
});

databaseTest('deny with one more waiting', async () => {
  const loopId = await addLoop();
  const { chatId, commandIds } = await startWaiting(loopId, 'rm a.txt', 'rm b.txt');
  const [first = '', second = ''] = commandIds;
  expect(await decide(first, 'deny')).toEqual({ statusCode: 204 });
  expect(await readRun(loopId)).toMatchObject(WAITING);
  expect(await statusesOf(chatId)).toEqual(['denied', 'waiting']);
  expect((await readLoop(loopId)).tell_kind).toBeNull();
  expect(await decide(second, 'deny')).toEqual({ statusCode: 204 });
  expect((await readRun(loopId)).result).toBe('denied');
});

databaseTest('a deny sent again ends a run whose first one was cut off', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  await pool.query(
    "alter table loop_runs add constraint refusing check (result is distinct from 'denied')",
  );
  expect((await decide(commandId, 'deny')).statusCode).toBe(500);
  expect(await statusesOf(chatId)).toEqual(['denied']);
  expect(await readRun(loopId)).toMatchObject(WAITING);
  await pool.query('alter table loop_runs drop constraint refusing');
  expect(await decide(commandId, 'deny')).toEqual(refusal(NO_LONGER_WAITS));
  expect((await readRun(loopId)).result).toBe('denied');
});

databaseTest('a late deny keeps what is to be told of a newer command', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  turns.push(asking('rm newer.txt'));
  await decide(commandId, 'allow');
  await isInState(loopId, 'waiting');
  expect(await decide(commandId, 'deny')).toEqual(refusal(NO_LONGER_WAITS));
  expect(await readRun(loopId)).toMatchObject(WAITING);
  expect((await readLoop(loopId)).tell_kind).toBe('waits');
  expect(await statusesOf(chatId)).toEqual(['allowed', 'waiting']);
});

databaseTest('deny while the reply runs on', async () => {
  const loopId = await addLoop();
  const { commandId, replyId } = await startHolding(loopId, 'rm old.txt');
  expect(await decide(commandId, 'deny')).toEqual({ statusCode: 204 });
  expect((await readRun(loopId)).state).toBe('running');
  expect((await store.readReply(replyId))?.status).toBe('running');
});

databaseTest('stop', async () => {
  const loopId = await addLoop();
  const { replyId } = await startHolding(loopId);
  await store.saveCostSoFar(replyId, 0.25);
  expect(await post(`/api/replies/${replyId}/stop`)).toEqual({ statusCode: 204 });
  expect(await readRun(loopId)).toMatchObject({
    state: 'ended',
    result: 'stopped',
    reserved_usd: null,
    stop_asked_at: NOW,
  });
  expect(await money.monthOf(loopId)).toBe(0.25);
  expect(await post(`/api/replies/${replyId}/stop`)).toEqual(refusal('This reply is not running'));
});

databaseTest('stop of a run whose note fails still stops the reply', async () => {
  const loopId = await addLoop();
  const { replyId } = await startHolding(loopId);
  await pool.query('alter table loop_runs add constraint refusing check (stop_asked_at is null)');
  expect(await post(`/api/replies/${replyId}/stop`)).toEqual({ statusCode: 204 });
  expect(calls[0]?.signal.aborted).toBe(true);
  expect(log.mock.calls).toEqual([['A reply was stopped though the store failed (23514)']]);
  expect(await readRun(loopId)).toMatchObject({ state: 'ended', result: 'server_stopped' });
});

databaseTest(
  'stop as the reply after Allow ends, with a command of the first waiting',
  async () => {
    const loopId = await addLoop();
    const { chatId, commandId } = await startWaiting(loopId, 'rm a.txt', 'rm b.txt');
    turns.push({});
    await loopRuns.allow({ chatId, commandId, alwaysAllow: false }, async (approval) => {
      const replyId = await replies.approve(approval);
      await expect.poll(async () => (await store.readReply(replyId))?.status).toBe('done');
      expect(await stopRun(chatId)).toBe(true);
      return replyId;
    });
    expect(await readRun(loopId)).toMatchObject({ result: 'stopped', reserved_usd: null });
    expect((await readLoop(loopId)).tell_kind).toBeNull();
    expect(await statusesOf(chatId)).toEqual(['allowed', 'denied']);
  },
);

databaseTest('stop at each state', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  const waiting = await readRun(loopId);
  expect(await stopRun(chatId)).toBe(false);
  expect(await readRun(loopId)).toEqual(waiting);
  expect(await statusesOf(chatId)).toEqual(['waiting']);

  turns.push(holding());
  await decide(commandId, 'allow');
  expect(await stopRun(chatId)).toBe(true);
  const stopped = await readRun(loopId);
  expect(stopped).toMatchObject({ state: 'ended', result: 'stopped' });
  expect(await stopRun(chatId)).toBe(false);
  expect(await readRun(loopId)).toEqual(stopped);
  expect(await stopRun(await store.createChat())).toBe(false);
});

databaseTest('stop of an older reply leaves the one that runs', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  const { rows } = await pool.query(
    "select id from messages where chat_id = $1 and role = 'assistant'",
    [chatId],
  );
  turns.push(holding());
  await decide(commandId, 'allow');
  expect(await post(`/api/replies/${rows[0].id}/stop`)).toEqual(
    refusal('This reply is not running'),
  );
  expect(await readRun(loopId)).toMatchObject({ state: 'running', stop_asked_at: null });
});

databaseTest('delete at each state', async () => {
  const runningLoopId = await addLoop();
  const running = await startHolding(runningLoopId, 'rm old.txt');
  await deleteLoop(runningLoopId);
  expect(await readRun(runningLoopId)).toMatchObject({ result: 'stopped', reserved_usd: null });
  expect((await store.readReply(running.replyId))?.status).toBe('stopped');

  const waitingLoopId = await addLoop();
  await startWaiting(waitingLoopId);
  await deleteLoop(waitingLoopId);
  expect(await readRun(waitingLoopId)).toMatchObject({ state: 'ended', result: 'closed' });

  const endedLoopId = await addLoop();
  await startRun(endedLoopId, saying());
  await isInState(endedLoopId, 'ended');
  const ended = await readRun(endedLoopId);
  await deleteLoop(endedLoopId);
  expect(await readRun(endedLoopId)).toEqual(ended);
});

databaseTest('a loop that has ended lets its running run go on', async () => {
  const loopId = await addLoop();
  const { replyId } = await startHolding(loopId);
  await changeLoop(loopId, 'ended_at', NOW);
  await loopRuns.endWithLoop(loopId);
  expect((await readRun(loopId)).state).toBe('running');
  expect((await store.readReply(replyId))?.status).toBe('running');
});

databaseTest('stop commits before the reply is stopped', async () => {
  const loopId = await addLoop();
  const { chatId } = await startHolding(loopId);
  let wasNoted = false;
  stopReply.mockImplementation(async (replyId) => {
    await inTransaction(pool, async (client) => {
      // The settle in the stop of a reply takes this lock, and would wait for ever.
      await client.query("set local lock_timeout = '3s'");
      await lockMoney(client);
      const { rows } = await client.query('select stop_asked_at from loop_runs');
      wasNoted = rows[0].stop_asked_at !== null;
    });
    return replies.stop(replyId);
  });
  expect(await stopRun(chatId)).toBe(true);
  expect(wasNoted).toBe(true);
  expect((await readRun(loopId)).result).toBe('stopped');
});

databaseTest('stop with nothing running settles', async () => {
  const loopId = await addLoop();
  const { chat_id: chatId } = await startRun(loopId, {
    play: async () => ({ status: 'failed', error: 'The model could not reply' }),
  });
  // Until nothing of the reply is under way any more.
  const { rows } = await pool.query("select id from messages where role = 'assistant'");
  await replies.stop(rows[0].id);
  expect((await readRun(loopId)).state).toBe('ended');
  // As when the settle at the end of the reply failed.
  await pool.query(
    `update loop_runs set state = 'running', result = null, ended_at = null, reserved_usd = 1`,
  );
  expect(await stopRun(chatId)).toBe(true);
  expect(await readRun(loopId)).toMatchObject({ result: 'stopped', reserved_usd: null });
});

databaseTest('stop wins over a waiting command', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startHolding(loopId, 'rm a.txt', 'rm b.txt');
  expect(await stopRun(chatId)).toBe(true);
  expect(await readRun(loopId)).toMatchObject({
    state: 'ended',
    result: 'stopped',
    reserved_usd: null,
  });
  expect((await readLoop(loopId)).tell_kind).toBeNull();
  expect(await statusesOf(chatId)).toEqual(['denied', 'denied']);
  expect(await decide(commandId, 'allow')).toEqual(refusal(NO_LONGER_WAITS));
  await startRun(loopId, saying());
});

databaseTest('stop during an Allow whose reply does not start', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  const allowing = loopRuns.allow({ chatId, commandId, alwaysAllow: false }, async (approval) => {
    expect(await stopRun(chatId)).toBe(true);
    return replies.approve(approval);
  });
  await expect(allowing).rejects.toThrow('is denied');
  expect(await readRun(loopId)).toMatchObject({ result: 'stopped', reserved_usd: null });
});

databaseTest('stop while the owner denies the same command', async () => {
  const loopId = await addLoop();
  const { chatId } = await startHolding(loopId, 'rm a.txt', 'rm b.txt');
  const denyTwice: Store['denyCommand'] = async (commandId, now) => {
    await store.denyCommand(commandId, now);
    await store.denyCommand(commandId, now);
  };
  expect(await loopRuns.stop(chatId, denyTwice)).toBe(true);
  expect(await statusesOf(chatId)).toEqual(['denied', 'denied']);
});

databaseTest('allow of a run that is not waiting', async () => {
  const loopId = await addLoop();
  const { chatId, commandIds } = await startWaiting(loopId, 'rm a.txt', 'rm b.txt');
  const [first = '', second = ''] = commandIds;
  turns.push(holding());
  await decide(first, 'allow');
  const running = await readRun(loopId);
  expect(running).toMatchObject({ state: 'running', reserved_usd: '4.5' });
  expect(await decide(second, 'allow')).toEqual(refusal(HAS_A_REPLY));
  expect(await readRun(loopId)).toEqual(running);
  expect(await statusesOf(chatId)).toEqual(['allowed', 'waiting']);

  // The server can stop between the end of a stopped run and the denial of its commands.
  await stopRun(chatId);
  await pool.query("update commands set status = 'waiting', decided_at = null where id = $1", [
    second,
  ]);
  const ended = await readRun(loopId);
  expect(await decide(second, 'allow')).toEqual(refusal(RUN_ENDED));
  expect(await readRun(loopId)).toEqual(ended);
  expect(calls).toHaveLength(2);
});

/** Runs the act while another transaction holds the chat, as the delete of the chat does. */
async function whileChatIsLocked(chatId: string, act: () => Promise<unknown>) {
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query('select from chats where id = $1 for update', [chatId]);
    const late = new Promise((resolve) => setTimeout(resolve, 5_000, 'late'));
    return await Promise.race([act(), late]);
  } finally {
    await other.query('rollback');
    other.release();
  }
}

// A second change of a run in one transaction needs the chat, and deadlocks with its delete.
databaseTest('no act on a run needs the row of its chat', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  const allow = () =>
    loopRuns
      .allow({ chatId, commandId, alwaysAllow: false }, () => Promise.reject(new Error('No')))
      .catch((error: Error) => error.message);
  expect(await whileChatIsLocked(chatId, allow)).toBe('No');
  expect(await readRun(loopId)).toMatchObject(WAITING);
  const deny = () => denyInRun(commandId, chatId);
  expect(await whileChatIsLocked(chatId, deny)).toBeUndefined();
  expect((await readRun(loopId)).result).toBe('denied');

  const otherLoopId = await addLoop();
  const other = await startWaiting(otherLoopId);
  const close = () => deleteLoop(otherLoopId);
  expect(await whileChatIsLocked(other.chatId, close)).toBeUndefined();
  expect((await readRun(otherLoopId)).result).toBe('closed');
});

databaseTest('allow beside the delete of its chat', MANY_ROUNDS, async () => {
  for (let round = 0; round < ROUNDS; round += 1) {
    const loopId = await addLoop();
    const { chatId, commandId } = await startWaiting(loopId);
    let removal: Promise<void> | undefined;
    const allowing = loopRuns.allow({ chatId, commandId, alwaysAllow: false }, async () => {
      // The store deletes the chat of a run only once its loop is gone.
      await pool.query("update loops set deleted_at = now() - interval '7 days' where id = $1", [
        loopId,
      ]);
      removal = store.deleteChat(chatId);
      throw new Error('The chat goes');
    });
    await expect(allowing).rejects.toThrow('The chat goes');
    await removal;
    expect(await readRun(loopId)).toBeUndefined();
    await forgetCosts();
  }
  expect(log.mock.calls).toEqual([]);
});

/** So that the limit for all loops is not reached after so many rounds. */
async function forgetCosts() {
  await pool.query('update messages set cost_usd = 0');
  await pool.query('update side_calls set cost_usd = 0');
}

/** One final state: no open run, no money held, and no fault that was only logged. */
async function expectAllEnded(results: string[]) {
  const { rows } = await pool.query(
    'select distinct state, result, reserved_usd as reserved from loop_runs',
  );
  for (const run of rows) {
    expect(run).toEqual({ state: 'ended', result: expect.any(String), reserved: null });
    expect(results).toContain(run.result);
  }
  const running = await pool.query("select from messages where status = 'running'");
  expect(running.rowCount).toBe(0);
  expect(log.mock.calls).toEqual([]);
}

databaseTest('acts at once: Allow and the delete of the loop', MANY_ROUNDS, async () => {
  for (let round = 0; round < ROUNDS; round += 1) {
    // A refused Allow plays none.
    turns = [];
    const loopId = await addLoop();
    const { commandId } = await startWaiting(loopId);
    turns.push(holding());
    const [allowed] = await Promise.all([decide(commandId, 'allow'), deleteLoop(loopId)]);
    expect([202, 409]).toContain(allowed.statusCode);
    expect(await readRun(loopId)).toMatchObject({
      state: 'ended',
      result: allowed.statusCode === 202 ? 'stopped' : 'closed',
    });
    await forgetCosts();
  }
  await expectAllEnded(['stopped', 'closed']);
});

databaseTest('acts at once: Stop and the end of the reply', MANY_ROUNDS, async () => {
  for (let round = 0; round < ROUNDS; round += 1) {
    const loopId = await addLoop();
    const end = Promise.withResolvers<void>();
    const { chat_id: chatId } = await startRun(loopId, {
      async play(call) {
        await addCommand(call, 'rm old.txt');
        await end.promise;
        return doneEnd();
      },
    });
    await expect.poll(() => readCommands(chatId)).toHaveLength(1);
    end.resolve();
    const [isStopped] = await Promise.all([stopRun(chatId), loopRuns.settle(chatId)]);
    await isInState(loopId, isStopped ? 'ended' : 'waiting');
    if (!isStopped) await denyInRun((await readCommands(chatId))[0].id, chatId);
    expect((await readRun(loopId)).result).toBe(isStopped ? 'stopped' : 'denied');
    await forgetCosts();
  }
  await expectAllEnded(['stopped', 'denied']);
});

databaseTest('allow beside a tick', MANY_ROUNDS, async () => {
  for (let round = 0; round < ROUNDS; round += 1) {
    const loopId = await addLoop();
    const { chatId, commandId } = await startWaiting(loopId);
    turns = [holding()];
    const [allowed] = await Promise.all([
      decide(commandId, 'allow'),
      loopRuns.settle(chatId),
      loopRuns.settle(chatId),
    ]);
    expect(allowed.statusCode).toBe(202);
    expect(await readRun(loopId)).toMatchObject({ state: 'running', reserved_usd: '4.5' });
    expect(await stopRun(chatId)).toBe(true);
    await forgetCosts();
  }
  await expectAllEnded(['stopped']);
});

databaseTest('a settle in the middle of Allow leaves the run alone', async () => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId);
  turns.push(holding());
  await loopRuns.allow({ chatId, commandId, alwaysAllow: false }, async (approval) => {
    await loopRuns.settle(chatId);
    expect(await readRun(loopId)).toMatchObject({ state: 'running', reserved_usd: '4.5' });
    return replies.approve(approval);
  });
  expect((await readRun(loopId)).state).toBe('running');
});

databaseTest('stop between the claim and the reply', MANY_ROUNDS, async () => {
  for (let round = 0; round < ROUNDS; round += 1) {
    const loopId = await addLoop();
    turns = [holding()];
    let stopping: Promise<boolean> | undefined;
    await loopRuns.start(loopId, (message) => {
      stopping = stopRun(message.chatId);
      return replies.start(message);
    });
    expect(await stopping).toBe(true);
    expect((await readRun(loopId)).result).toBe('stopped');
    await forgetCosts();
  }
  await expectAllEnded(['stopped']);
});

databaseTest.each(['a stop', 'a delete'])('%s in the middle of Allow', async (act) => {
  const loopId = await addLoop();
  const { chatId, commandId } = await startWaiting(loopId, 'rm a.txt', 'rm b.txt');
  turns.push(holding());
  await loopRuns.allow({ chatId, commandId, alwaysAllow: false }, async (approval) => {
    const replyId = await replies.approve(approval);
    // The reply is stored, but the stop does not find it yet.
    stopReply.mockResolvedValueOnce(false);
    if (act === 'a stop') await stopRun(chatId);
    else await deleteLoop(loopId);
    return replyId;
  });
  expect(await readRun(loopId)).toMatchObject({ result: 'stopped', reserved_usd: null });
  const second = act === 'a stop' ? 'denied' : 'waiting';
  expect(await statusesOf(chatId)).toEqual(['allowed', second]);
});
