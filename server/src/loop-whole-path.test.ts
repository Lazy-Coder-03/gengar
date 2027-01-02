import { randomUUID } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import { createCommandGate } from './command-gate.ts';
import { createCredit } from './credit.ts';
import { createLoopMoney } from './loop-money.ts';
import { createLoopRuns } from './loop-runs.ts';
import { createLoopSchedule } from './loop-schedule.ts';
import { createLoopViews } from './loop-views.ts';
import { createLoops } from './loops.ts';
import { applyMigrations } from './migrate.ts';
import { createScriptedModel, type Model, SCRIPTED_USAGE } from './model.ts';
import { createReplies, type Replies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStore } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const CREDIT = { sizeUsd: 200, cycleDay: 1 };
const DAY = 24 * 60 * 60_000;
const WORDS = 'Disk C is nearly full';

/** The quiet hours of these tests last all day, so the schedule tells nothing and sends nowhere. */
const SILENT: Parameters<typeof createLoopSchedule>[0]['telling'] = {
  devices: {
    settings: async () => ({
      publicKey: '',
      hideWords: false,
      devicesOn: 0,
      quietHours: { from: '00:00', to: '24:00' },
    }),
    listOn: async () => [],
    stop: async () => {},
  },
  sender: { send: () => Promise.reject(new Error('Nothing is sent in this test')) },
  views: { one: () => Promise.reject(new Error('Nothing is told in this test')) },
  publicAddress: 'https://gengar.example.com',
};

/** What the test opened, closed in the opposite order. */
const closings: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closings.splice(0).reverse()) await close();
});

/** The scripted model of development mode, which here also calls the tool that ends a run. */
function createFinishingModel(): Model {
  const scripted = createScriptedModel({ usage: SCRIPTED_USAGE });
  return {
    async *reply(call) {
      const finish = { callId: 'end', name: 'mcp__run__finish' };
      yield { kind: 'tool_call_started', ...finish, input: { say: WORDS } };
      await call.loopRun?.onFinish({ say: WORDS });
      yield { kind: 'tool_call_finished', callId: 'end', status: 'done', result: 'Kept' };
      return yield* scripted.reply(call);
    },
  };
}

/** The parts of the loops in the order of `main.ts`. */
async function startServer(databaseUrl: string) {
  const { pool, drop } = await createTestSchema(databaseUrl);
  closings.push(drop);
  await applyMigrations(pool);
  const now = () => new Date();
  const store = createStore(pool);
  const money = createLoopMoney({ pool, credit: CREDIT, now });
  const loopRuns = createLoopRuns({
    pool,
    money,
    store,
    credit: CREDIT,
    stopReply: (replyId) => replies.stop(replyId),
    now,
  });
  const replies: Replies & ReturnType<typeof createReplies> = createReplies({
    store,
    model: createFinishingModel(),
    commandGateFor: (reply) => createCommandGate({ store, ...reply, now }),
    loopRuns,
  });
  const sessionFiles = { removeLeft: async () => {} };
  const app = buildApp({ mode: 'development' });
  addChatRoutes(app, {
    store,
    replies,
    credit: createCredit(store, CREDIT),
    explanations: {
      explain: () => Promise.reject(new Error('No explanation is asked for here')),
      stopAll: async () => {},
    },
    sessionFiles,
    whyAgentCannotSend: () => undefined,
    loopRuns,
    loops: {
      loops: createLoops({ pool, now, creditSizeUsd: CREDIT.sizeUsd }),
      views: createLoopViews({ pool, credit: CREDIT, now }),
      money,
      runs: loopRuns,
    },
  });
  const startReply = replies.start;
  const schedule = createLoopSchedule({
    pool,
    loopRuns,
    replies,
    startReply,
    sessionFiles,
    now,
    telling: SILENT,
  });
  closings.push(async () => {
    await app.close();
    await schedule.stop();
  });
  return { app, schedule, pool };
}

databaseTest('a loop from the page to its run', { timeout: 20_000 }, async () => {
  const { app, schedule, pool } = await startServer(url as string);
  const headers = { origin: 'http://localhost' };
  const post = (path: string, payload?: object) =>
    app.inject({ method: 'POST', url: `/api/loops${path}`, headers, payload });
  const read = async (path: string) => (await app.inject(`/api/loops${path}`)).json();

  const made = await post('', {
    createId: randomUUID(),
    name: 'Free disk space',
    task: 'Look at each disk',
    when: { kind: 'interval', minutes: 180 },
    model: 'haiku',
    monthLimitUsd: 5,
    lastDay: new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10),
  });
  expect(made.statusCode).toBe(201);
  const { id } = made.json().loop;
  const { rows } = await pool.query('select made_beside_other_text from loops');
  expect(rows).toEqual([{ made_beside_other_text: false }]);
  expect(made.json().loop).toMatchObject({ state: 'due', lastLine: 'No run yet' });

  await schedule.tick();
  await vi.waitFor(async () => {
    const { loop } = await read(`/${id}`);
    expect(loop).toMatchObject({ part: 'for_you', state: 'coming_up', isLastLineUnread: true });
  }, 10_000);
  const { loop } = await read(`/${id}`);
  const runId = loop.unreadRunId;
  expect(loop.saidLast).toMatchObject({ runId, words: WORDS });
  expect(await read(`/${id}/runs`)).toMatchObject({
    runs: [{ id: runId, state: 'ended', result: 'said', resultLine: WORDS }],
    hasMore: false,
  });

  const run = await read(`/${id}/runs/${runId}`);
  expect(run).toMatchObject({ state: 'ended', result: 'said', statusLine: null });
  const { messages } = (await app.inject(`/api/chats/${run.chatId}`)).json();
  expect(messages).toMatchObject([
    { role: 'user', text: 'Look at each disk' },
    { role: 'assistant', text: 'This is a scripted reply.', status: 'done' },
  ]);

  expect((await post(`/${id}/runs/${runId}/read`)).statusCode).toBe(204);
  expect((await read(`/${id}`)).loop).toMatchObject({ part: 'coming_up', unreadRunId: null });
  // Its next time is not here yet.
  await schedule.tick();
  expect((await read(`/${id}/runs`)).runs).toHaveLength(1);
});
