import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type * as Page from '../../web/src/loops-types.ts';
import { buildApp } from './app.ts';
import type { LoginSettings } from './login-settings.ts';
import { createLoopMoney } from './loop-money.ts';
import type { LoopParts } from './loop-routes.ts';
import { createLoopRuns, type LoopRuns } from './loop-runs.ts';
import { createLoopViews, type LoopViews, type ViewRefusal } from './loop-views.ts';
import { createLoops } from './loops.ts';
import { applyMigrations } from './migrate.ts';
import type { Model, ModelCall, ModelEnd } from './model.ts';
import { timeInWords } from './reminder-words.ts';
import { createReplies, type Replies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

declare global {
  // One of the page's types names it, and the server's types know no browser.
  interface HTMLCanvasElement {
    width: number;
  }
}

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);
// A wait for a lock takes longer beside other work.
vi.setConfig({ testTimeout: 20_000, expect: { poll: { timeout: 10_000, interval: 5 } } });

const DAY = 24 * 60 * 60_000;
// The database stamps the end of a reply with its own time, so the tests have the real time too.
const NOW = new Date();
const isMiddleOfMonth = NOW.getUTCDate() >= 8 && NOW.getUTCDate() <= 22;
// A week or more from its start and its end, so that no test runs over the edge of a cycle.
const CREDIT = { sizeUsd: 200, cycleDay: isMiddleOfMonth ? 1 : 15 };
const dayIn = (days: number) =>
  new Date(NOW.getTime() + 5.5 * 60 * 60_000 + days * DAY).toISOString().slice(0, 10);

const diskSpace = {
  name: 'Free disk space',
  task: 'Look at each disk.\nTell me which is nearly full.',
  when: { kind: 'interval', minutes: 180 },
  model: 'haiku',
  monthLimitUsd: 5,
  lastDay: dayIn(30),
};
const daily = { kind: 'times', timeOfDay: '09:00', repeat: 'day' };
const newLoop = (changes: object = {}) => ({ createId: randomUUID(), ...diskSpace, ...changes });

const NO_SUCH_ID = 'An id must be a number of 1 to 18 digits';
const NO_LOOP = 'This loop does not exist.';
const NO_RUN = 'This run does not exist.';
const NOT_RUNNING = 'This run is not running.';
const NOT_ENDED = 'This run has not ended yet.';
const WHENS =
  'and a when of { kind: "interval", minutes }, { kind: "times", timeOfDay, repeat, weekDays?, monthDay? } or { kind: "self" }';
const FIELDS = 'texts for name, task, model and lastDay, a number for monthLimitUsd,';
const NOT_A_LOOP = `A loop must be { createId, name, task, when, model, monthLimitUsd, lastDay }: a createId that is a UUID, ${FIELDS} ${WHENS}`;
const NOT_A_CHANGE = `A change must be { version, name, task, when, model, monthLimitUsd, lastDay }: the version of the loop as it was read, ${FIELDS} ${WHENS}`;
const NOT_SET_AGAIN = `To set a loop again takes { name, task, when, model, monthLimitUsd, lastDay }: ${FIELDS} ${WHENS}`;
const NOT_A_LIMIT = 'A limit for all loops must be { usd }: a number of dollars';
const NOT_A_PLACE = 'The runs are read from the newest, or with ?before= and the id of a run';
const NO_BODY = 'This request takes no body';
const TOO_LONG = 'The loops could not be read in time';
const HAS_ENDED = 'This loop has ended or was deleted. Set it again first.';

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
let views: LoopViews;
let loopRuns: LoopRuns;
let replies: Replies;
let parts: LoopParts;
let app: FastifyInstance;
/** What the next reply of a run does. */
let play: (call: ModelCall) => Promise<ModelEnd>;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  const now = () => NOW;
  const money = createLoopMoney({ pool, credit: CREDIT, now });
  views = createLoopViews({ pool, credit: CREDIT, now });
  const stopReply: Replies['stop'] = (replyId) => replies.stop(replyId);
  loopRuns = createLoopRuns({ pool, money, store, credit: CREDIT, stopReply, now });
  const model: Model = {
    // biome-ignore lint/correctness/useYield: these replies have no words
    async *reply(call) {
      return play(call);
    },
  };
  replies = createReplies({ store, model, loopRuns });
  const loops = createLoops({ pool, now, creditSizeUsd: CREDIT.sizeUsd });
  parts = { loops, views, money, runs: loopRuns };
  app = open({ mode: 'development' });
});

afterEach(async () => {
  await app?.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (url === undefined) return;
  await dropSchema();
});

type Route = { method: string; url: string; fields: string[] };

function open(login: LoginSettings, seen: Route[] = []): FastifyInstance {
  const opened = buildApp(login);
  opened.addHook('onRoute', ({ method, url: address, schema }) => {
    const body = schema?.body as { properties?: object } | undefined;
    if (method === 'HEAD') return;
    seen.push({
      method: String(method),
      url: address,
      fields: Object.keys(body?.properties ?? {}),
    });
  });
  const notAsked = () => Promise.reject(new Error('Not asked for in this test'));
  addChatRoutes(opened, {
    store: store ?? ({} as Store),
    replies: replies ?? ({ stopAll: async () => {} } as Replies),
    credit: { read: notAsked, whyUsedUp: async () => undefined },
    explanations: { explain: notAsked, stopAll: async () => {} },
    sessionFiles: { removeLeft: async () => {} },
    whyAgentCannotSend: () => undefined,
    loops: parts ?? ({} as LoopParts),
  });
  return opened;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

async function ask(method: Method, path: string, payload?: object) {
  const headers = { origin: 'http://localhost' };
  const address = `/api/loops${path}`;
  const answer = await app.inject({ method, url: address, headers, payload });
  const body = answer.body === '' ? undefined : answer.json();
  return { status: answer.statusCode, body };
}

async function make(changes: object = {}): Promise<Page.Loop> {
  const { status, body } = await ask('POST', '', newLoop(changes));
  expect(status).toBe(201);
  return body.loop;
}

const change = (id: string, column: string, value: unknown) =>
  pool.query(`update loops set ${column} = $2 where id = $1`, [id, value]);

async function readRow(table: 'loops' | 'loop_runs', id: string) {
  return (await pool.query(`select * from ${table} where id = $1`, [id])).rows[0];
}

const ended = (): ModelEnd => ({
  status: 'done',
  sessionId: randomUUID(),
  totals: {
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.5,
  },
});

/** Runs on until it is stopped. */
const holding = ({ signal }: ModelCall) =>
  new Promise<ModelEnd>((resolve) => {
    signal.addEventListener('abort', () => resolve({ status: 'stopped' }));
  });

async function asking({ memoryOrigin }: ModelCall): Promise<ModelEnd> {
  if (memoryOrigin === undefined) throw new Error('The reply has no origin');
  await store.addWaitingCommand({
    ...memoryOrigin,
    callId: randomUUID(),
    input: { command: 'rm old.txt' },
    command: 'rm old.txt',
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete',
    isCodeNoted: false,
  });
  return ended();
}

async function startRun(loopId: string, reply: typeof play, state: string): Promise<string> {
  play = reply;
  const outcome = await loopRuns.start(loopId, replies.start);
  if (!('started' in outcome)) throw new Error(`Refused: ${outcome.refused}`);
  const runId = outcome.started;
  await expect.poll(async () => (await readRow('loop_runs', runId)).state).toBe(state);
  return runId;
}

/** A run that has ended, and was never started. */
async function addRun(loopId: string, result: string, words: string | null = null) {
  const chat = await pool.query('insert into chats (loop_id) values ($1) returning id', [loopId]);
  const { rows } = await pool.query(
    `insert into loop_runs (loop_id, chat_id, started_at, ended_at, state, result, words)
     values ($1, $2, $3, $3, 'ended', $4, $5) returning id`,
    [loopId, chat.rows[0].id, NOW, result, words],
  );
  return rows[0].id as string;
}

databaseTest('make, and make once', async () => {
  const wish = newLoop();
  const made = await ask('POST', '', wish);
  const { createId, ...fields } = wish;
  expect(made).toMatchObject({
    status: 201,
    body: { loop: { ...fields, state: 'due', version: 1, madeBesideOtherText: false } },
  });
  const { id } = made.body.loop;
  expect(made.body).toEqual({ loop: await views.one(id) });
  expect(await ask('POST', '', wish)).toEqual({ status: 200, body: made.body });
  expect(await ask('GET', '')).toEqual({ status: 200, body: await views.list() });
  expect((await views.list()).loops).toHaveLength(1);
});

databaseTest('read one', async () => {
  const loop = await make();
  expect(await ask('GET', `/${loop.id}`)).toEqual({ status: 200, body: { loop } });
});

databaseTest('change', async () => {
  const { id } = await make();
  const wish = {
    name: 'Disks',
    task: 'Look again',
    when: { kind: 'times', timeOfDay: '07:30', repeat: 'week', weekDays: [1, 3] },
    model: 'opus',
    monthLimitUsd: 12,
    lastDay: dayIn(60),
  };
  const changed = await ask('PUT', `/${id}`, { ...wish, version: 1 });
  expect(changed).toMatchObject({ status: 200, body: { loop: { ...wish, version: 2 } } });
  expect(changed.body.loop).toEqual(await views.one(id));
  const again = await ask('PUT', `/${id}`, { ...diskSpace, version: 1 });
  expect(again).toEqual({
    status: 409,
    body: { error: 'Not saved. This loop was changed meanwhile.' },
  });
  expect((await readRow('loops', id)).name).toBe('Disks');
  // The answer to the first one can have been lost.
  expect(await ask('PUT', `/${id}`, { ...wish, version: 1 })).toEqual(changed);
});

databaseTest('pause and resume', async () => {
  const { id } = await make();
  const paused = { state: 'paused', pauseReason: 'owner', stateLine: 'Paused by you' };
  expect(await ask('POST', `/${id}/pause`)).toMatchObject({ status: 200, body: { loop: paused } });
  expect((await readRow('loops', id)).paused_at).toEqual(NOW);
  const resumed = await ask('POST', `/${id}/resume`);
  expect(resumed).toMatchObject({ status: 200, body: { loop: { state: 'due' } } });
  expect((await readRow('loops', id)).paused_at).toBeNull();
});

databaseTest('delete and set again', async () => {
  const { id } = await make();
  const deleted = await ask('DELETE', `/${id}`);
  const goneOn = timeInWords(new Date(NOW.getTime() + 7 * DAY), 'Asia/Kolkata');
  expect(deleted).toMatchObject({
    status: 200,
    body: { loop: { state: 'deleted', stateLine: `Deleted. Gone with its runs on ${goneOn}` } },
  });
  const wish = { ...diskSpace, name: 'Disks', lastDay: dayIn(10) };
  const back = await ask('POST', `/${id}/set-again`, wish);
  expect(back).toMatchObject({ status: 200, body: { loop: { ...wish, state: 'due' } } });
  expect((await readRow('loops', id)).deleted_at).toBeNull();
  expect(await ask('POST', `/${id}/set-again`, wish)).toEqual(back);
});

databaseTest('the runs and one run', async () => {
  const { id } = await make();
  const older = await addRun(id, 'nothing');
  const newer = await addRun(id, 'said', 'Disk C is nearly full');
  const all = await ask('GET', `/${id}/runs`);
  expect(all).toEqual({ status: 200, body: await views.runs(id) });
  expect(all.body.runs).toMatchObject([{ id: newer }, { id: older }]);
  expect(await ask('GET', `/${id}/runs?before=${newer}`)).toEqual({
    status: 200,
    body: await views.runs(id, newer),
  });
  expect(await ask('GET', `/${id}/runs/${newer}`)).toEqual({
    status: 200,
    body: await views.run(id, newer),
  });
});

databaseTest('the limit for all loops', async () => {
  await make();
  expect(await ask('PUT', '/limit', { usd: 1 })).toEqual({ status: 204, body: undefined });
  expect((await views.list()).all.limitUsd).toBe(1);
  // It holds at once, also under what a loop may spend alone.
  expect(await ask('POST', '', newLoop())).toMatchObject({ status: 400 });
  expect(await ask('PUT', '/limit', { usd: 200 })).toEqual({ status: 204, body: undefined });
  expect((await views.list()).all.limitUsd).toBe(200);
});

databaseTest('the two sentences of 404', async () => {
  const { id } = await make();
  const otherRun = await addRun((await make()).id, 'nothing');
  const wish = { ...diskSpace, version: 1 };
  const gone = (await make()).id;
  await change(gone, 'deleted_at', new Date(NOW.getTime() - 7 * DAY));
  const onLoop = [
    ['GET', '', undefined],
    ['PUT', '', wish],
    ['DELETE', '', undefined],
    ['POST', '/pause', undefined],
    ['POST', '/resume', undefined],
    ['POST', '/set-again', diskSpace],
    ['GET', '/runs', undefined],
  ] as const;
  for (const [method, path, payload] of onLoop) {
    const missing = await ask(method, `/999${path}`, payload);
    expect(missing, `${method} ${path}`).toEqual({ status: 404, body: { error: NO_LOOP } });
    // The schedule removes it soon, and the page no longer shows it.
    expect(await ask(method, `/${gone}${path}`, payload), `${method} ${path}`).toEqual(missing);
    const malformed = await ask(method, `/7a${path}`, payload);
    expect(malformed, `${method} ${path}`).toEqual({ status: 400, body: { error: NO_SUCH_ID } });
  }
  const onRun = [
    ['GET', ''],
    ['POST', '/stop'],
    ['POST', '/read'],
  ] as const;
  for (const [method, path] of onRun) {
    for (const [address, status, error] of [
      [`/999/runs/${otherRun}`, 404, NO_LOOP],
      [`/${id}/runs/999`, 404, NO_RUN],
      [`/${id}/runs/${otherRun}`, 404, NO_RUN],
      [`/${id}/runs/7a`, 400, NO_SUCH_ID],
      [`/7a/runs/${otherRun}`, 400, NO_SUCH_ID],
    ] as const) {
      const answer = await ask(method, `${address}${path}`);
      expect(answer, `${method} ${address}${path}`).toEqual({ status, body: { error } });
    }
  }
  expect((await readRow('loop_runs', otherRun)).read_at).toBeNull();
});

databaseTest('a body with a wrong, a missing or a further member is refused', async () => {
  const { id } = await make();
  const row = await readRow('loops', id);
  const { name, ...withoutName } = diskSpace;
  const wrongWishes: object[] = [
    withoutName,
    { ...diskSpace, name: 7 },
    { ...diskSpace, task: null },
    { ...diskSpace, model: undefined },
    { ...diskSpace, monthLimitUsd: '5' },
    { ...diskSpace, lastDay: 31 },
    { ...diskSpace, timeZone: 'Europe/Berlin' },
    { ...diskSpace, madeBesideOtherText: false },
    { ...diskSpace, when: undefined },
    { ...diskSpace, when: { kind: 'yearly' } },
    { ...diskSpace, when: { kind: 'self', minutes: 15 } },
    { ...diskSpace, when: { kind: 'interval' } },
    { ...diskSpace, when: { kind: 'interval', minutes: 15, timeOfDay: '09:00' } },
    { ...diskSpace, when: { kind: 'times', repeat: 'day' } },
    { ...diskSpace, when: { ...daily, minutes: 15 } },
    { ...diskSpace, when: { ...daily, repeat: 'week', weekDays: ['1'] } },
  ];
  const withEach = (member: object) => wrongWishes.map((wish) => ({ ...member, ...wish }));
  const refusals = [
    [
      'POST',
      '',
      [
        ...withEach({ createId: randomUUID() }),
        diskSpace,
        newLoop({ createId: 'send-1' }),
        newLoop({ version: 1 }),
      ],
      NOT_A_LOOP,
    ],
    [
      'PUT',
      `/${id}`,
      [
        ...withEach({ version: 1 }),
        diskSpace,
        { ...diskSpace, version: '1' },
        { ...diskSpace, version: 1.5 },
        newLoop({ version: 1 }),
      ],
      NOT_A_CHANGE,
    ],
    [
      'POST',
      `/${id}/set-again`,
      [...wrongWishes, newLoop(), { ...diskSpace, version: 1 }],
      NOT_SET_AGAIN,
    ],
    ['PUT', '/limit', [undefined, {}, { usd: '5' }, { usd: 5, loopId: id }], NOT_A_LIMIT],
    ['POST', `/${id}/pause`, [{ until: 'tomorrow' }], NO_BODY],
    ['POST', `/${id}/resume`, [{ version: 1 }], NO_BODY],
    ['DELETE', `/${id}`, [{ version: 1 }], NO_BODY],
    ['POST', `/${id}/runs/1/stop`, [{ why: 'late' }], NO_BODY],
    ['POST', `/${id}/runs/1/read`, [{ at: 'noon' }], NO_BODY],
    ['GET', `/${id}/runs?before=7a`, [undefined], NOT_A_PLACE],
    ['GET', `/${id}/runs?after=7`, [undefined], NOT_A_PLACE],
  ] as const;
  for (const [method, path, payloads, error] of refusals) {
    for (const payload of payloads) {
      const answer = await ask(method, path, payload);
      const asked = `${method} ${path} ${JSON.stringify(payload)}`;
      expect(answer, asked).toEqual({ status: 400, body: { error } });
    }
  }
  expect(await readRow('loops', id)).toEqual(row);
  expect((await views.list()).loops).toHaveLength(1);
  expect((await views.list()).all.limitUsd).toBe(50);
});

const weekly = { ...daily, repeat: 'week', weekDays: [1] };
const monthly = { ...daily, repeat: 'month', monthDay: 1 };
const WRONG_FIELDS: [object, string][] = [
  [{ name: ' ' }, 'The loop has no name.'],
  [{ name: 'x'.repeat(81) }, 'The name is longer than 80 characters. Shorten it.'],
  [
    { name: 'Free\ndisk' },
    'The name holds a line break or a control character. Write it in one line.',
  ],
  [{ task: ' ' }, 'The loop has no task.'],
  [{ task: 'x'.repeat(2001) }, 'The task is longer than 2,000 characters. Shorten it.'],
  [{ task: 'Look\u0007' }, 'The task holds a control character. Leave it out.'],
  [
    { name: 'Free \u202Edisk' },
    'The name holds a hidden character that turns the direction of text. Leave it out.',
  ],
  [{ name: 'Free\u{E0041} disk' }, 'The name holds a hidden tag character. Leave it out.'],
  [
    { name: 'Free\u200B disk' },
    'The name holds a hidden character that shows nothing. Leave it out.',
  ],
  [
    { name: 'Free\u00A0disk' },
    'The name holds a blank that only looks like a space. Write a plain space.',
  ],
  [
    { name: 'Free \u0301disk' },
    'The name holds an accent or vowel sign without its letter. Leave it out.',
  ],
  [
    { when: { kind: 'interval', minutes: 20 } },
    'The interval is 15 or 30 minutes, or 1, 2, 3, 6 or 12 hours.',
  ],
  [
    { when: { ...daily, timeOfDay: '25:00' } },
    'This time does not exist. A time is written as 09:00.',
  ],
  [{ when: { ...daily, repeat: 'year' } }, 'A loop repeats every day, week or month.'],
  [{ when: { ...daily, repeat: 'week' } }, 'Choose at least one weekday.'],
  [{ when: { ...daily, weekDays: [1] } }, 'Weekdays go only with every week.'],
  [
    { when: { ...weekly, weekDays: [8] } },
    'A weekday is a number from 1 for Monday to 7 for Sunday.',
  ],
  [{ when: { ...monthly, monthDay: 32 } }, 'The day of the month is a number from 1 to 31.'],
  [{ when: { ...daily, monthDay: 1 } }, 'A day of the month goes only with every month.'],
  [{ model: 'parrot' }, 'The model is Haiku, Sonnet, Opus or Fable.'],
  [{ monthLimitUsd: 2.5 }, 'The limit of a month is in whole dollars, from $1.00.'],
  [{ monthLimitUsd: 51 }, 'That is over the limit for all loops, $50.00.'],
  [{ lastDay: '2027-02-30' }, 'This last day does not exist.'],
  [{ lastDay: dayIn(-2) }, 'The last day has passed.'],
  [{ lastDay: dayIn(367) }, 'The last day is more than a year ahead.'],
];
// No day of the week comes again within the days that are left.
const tooLate = {
  when: { ...weekly, weekDays: [new Date(`${dayIn(3)}T00:00:00Z`).getUTCDay() || 7] },
  lastDay: dayIn(1),
};
const NEVER_RUNS = 'It would not run before its last day is over.';
const NEVER_RUNS_AGAIN =
  'It would not run again before its last day is over. To end it now, delete it.';
const WRONG_LIMIT =
  'The limit for all loops is in whole dollars, from $1.00 up to the credit, $200.00.';
const TOO_MANY = 'There are 50 loops already. Delete one first.';
const NOT_OVER = 'This loop has not ended.';

databaseTest('a wrong field is refused with its sentence', async () => {
  const { id } = await make();
  const { id: endedId } = await make();
  await change(endedId, 'ended_at', NOW);
  const rows = (await pool.query('select * from loops order by id')).rows;
  for (const [changes, error] of [...WRONG_FIELDS, [tooLate, NEVER_RUNS] as const]) {
    const refused = { status: 400, body: { error } };
    expect(await ask('POST', '', newLoop(changes)), error).toEqual(refused);
    const again = await ask('POST', `/${endedId}/set-again`, { ...diskSpace, ...changes });
    expect(again, error).toEqual(refused);
    const changed = await ask('PUT', `/${id}`, { ...diskSpace, ...changes, version: 1 });
    expect(changed, error).toEqual(
      error === NEVER_RUNS ? { status: 400, body: { error: NEVER_RUNS_AGAIN } } : refused,
    );
  }
  for (const usd of [0, 2.5, 201]) {
    const refused = { status: 400, body: { error: WRONG_LIMIT } };
    expect(await ask('PUT', '/limit', { usd })).toEqual(refused);
  }
  expect((await pool.query('select * from loops order by id')).rows).toEqual(rows);
  expect((await views.list()).all.limitUsd).toBe(50);
});

databaseTest('what cannot be done now is refused with its sentence', async () => {
  const { id } = await make();
  const expectRefused = async (method: Method, path: string, error: string, payload?: object) =>
    expect(await ask(method, `/${id}${path}`, payload), path).toEqual({
      status: 409,
      body: { error },
    });
  await expectRefused('POST', '/set-again', NOT_OVER, { ...diskSpace, name: 'Disks' });
  await change(id, 'ended_at', NOW);
  await expectRefused('PUT', '', HAS_ENDED, { ...diskSpace, version: 1 });
  await expectRefused('POST', '/pause', HAS_ENDED);
  await expectRefused('POST', '/resume', HAS_ENDED);

  await pool.query(
    `insert into loops (name, task, when_kind, last_day, next_run_at, made_at)
     select 'Filler', 'Nothing', 'self', $2, $1, $1 from generate_series(1, 50)`,
    [NOW, dayIn(30)],
  );
  await expectRefused('POST', '/set-again', TOO_MANY, diskSpace);
  expect(await ask('POST', '', newLoop())).toEqual({ status: 409, body: { error: TOO_MANY } });
});

databaseTest('read once', async () => {
  const { id } = await make();
  const older = await addRun(id, 'said', 'One');
  const newer = await addRun(id, 'said', 'Two');
  const tell = async (kind: string, runId: string) => {
    await change(id, 'tell_kind', kind);
    await change(id, 'tell_run_id', runId);
  };
  const read = async (runId: string) =>
    expect(await ask('POST', `/${id}/runs/${runId}/read`)).toEqual({
      status: 204,
      body: undefined,
    });
  await tell('said', newer);
  // The words of the newer run are still to be told.
  await read(older);
  expect((await readRow('loops', id)).tell_kind).toBe('said');
  expect(await views.one(id)).toMatchObject({ part: 'for_you', unreadRunId: newer });

  await read(newer);
  expect((await readRow('loops', id)).tell_kind).toBeNull();
  expect((await readRow('loop_runs', newer)).read_at).toEqual(NOW);
  expect(await views.one(id)).toMatchObject({ part: 'coming_up', unreadRunId: null });

  const firstRead = new Date(NOW.getTime() - DAY);
  await pool.query('update loop_runs set read_at = $1', [firstRead]);
  await read(newer);
  expect((await readRow('loop_runs', newer)).read_at).toEqual(firstRead);
});

databaseTest('a run that goes on cannot be read', async () => {
  const { id } = await make();
  const runId = await startRun(id, asking, 'waiting');
  expect(await ask('POST', `/${id}/runs/${runId}/read`)).toEqual({
    status: 409,
    body: { error: NOT_ENDED },
  });
  expect((await readRow('loop_runs', runId)).read_at).toBeNull();
  expect((await readRow('loops', id)).tell_kind).toBe('waits');
});

databaseTest('stop by the route', async () => {
  const { id } = await make();
  const runId = await startRun(id, holding, 'running');
  const stop = () => ask('POST', `/${id}/runs/${runId}/stop`);
  expect(await stop()).toEqual({ status: 204, body: undefined });
  const row = await readRow('loop_runs', runId);
  expect(row).toMatchObject({ state: 'ended', result: 'stopped', stop_asked_at: NOW });
  expect(await stop()).toEqual({ status: 409, body: { error: NOT_RUNNING } });

  const waiting = await startRun(id, asking, 'waiting');
  expect(await ask('POST', `/${id}/runs/${waiting}/stop`)).toEqual({
    status: 409,
    body: { error: NOT_RUNNING },
  });
  expect((await readRow('loop_runs', waiting)).state).toBe('waiting');
});

databaseTest('a stop still stops the run when the store fails', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { id } = await make();
  const runId = await startRun(id, holding, 'running');
  const stop = () => ask('POST', `/${id}/runs/${runId}/stop`);
  await pool.query('alter table loop_runs add constraint refusing check (stop_asked_at is null)');
  expect(await stop()).toEqual({ status: 204, body: undefined });
  expect(log.mock.calls).toEqual([['A run was stopped though the store failed (23514)']]);
  expect(await readRow('loop_runs', runId)).toMatchObject({ state: 'ended' });

  // Here the first read fails, and then nothing runs any more.
  const next = await startRun(id, holding, 'running');
  vi.spyOn(views, 'run').mockRejectedValueOnce(new Error('The database is gone'));
  expect((await ask('POST', `/${id}/runs/${next}/stop`)).status).toBe(204);
  expect((await readRow('loop_runs', next)).state).toBe('ended');
  vi.spyOn(views, 'run').mockRejectedValueOnce(new Error('The database is gone'));
  expect((await ask('POST', `/${id}/runs/${next}/stop`)).status).toBe(500);
});

databaseTest('a read that takes too long is told', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { id } = await make();
  const tooLong = Object.assign(new Error('canceling statement'), { code: '57014' });
  const reads = [
    ['list', ''],
    ['one', `/${id}`],
    ['runs', `/${id}/runs`],
    ['run', `/${id}/runs/7`],
  ] as const;
  for (const [read, path] of reads) {
    vi.spyOn(views, read).mockRejectedValueOnce(tooLong);
    expect(await ask('GET', path), read).toEqual({ status: 503, body: { error: TOO_LONG } });
  }
  const line = ['A read of the loops took too long (57014)'];
  expect(log.mock.calls).toEqual([line, line, line, line]);
});

databaseTest.each([
  ['waiting', 'closed'],
  ['running', 'stopped'],
])('a delete ends the run with the loop: %s', async (state, result) => {
  const { id } = await make();
  const runId = await startRun(id, state === 'waiting' ? asking : holding, state);
  const endWithLoop = vi.spyOn(loopRuns, 'endWithLoop');
  const { status, body } = await ask('DELETE', `/${id}`);
  expect(endWithLoop.mock.calls).toEqual([[id]]);
  // The answer is from after the end of the run.
  expect(status).toBe(200);
  expect(body.loop).toMatchObject({ state: 'deleted', waitingRunId: null, runningRunId: null });
  expect(body.loop.lastLine).not.toBe('No run yet');
  expect(await readRow('loop_runs', runId)).toMatchObject({ state: 'ended', result });
});

databaseTest('a delete whose run did not end can be sent again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { id } = await make();
  const runId = await startRun(id, asking, 'waiting');
  vi.spyOn(loopRuns, 'endWithLoop').mockRejectedValueOnce(new Error('The database is gone'));
  expect((await ask('DELETE', `/${id}`)).status).toBe(500);
  expect((await ask('DELETE', `/${id}`)).status).toBe(200);
  expect(await readRow('loop_runs', runId)).toMatchObject({ result: 'closed' });
});

/** Each route, with a body that it takes. */
const requestsOn = (id: string, runId: string) =>
  [
    ['GET', '', undefined],
    ['POST', '', newLoop()],
    ['GET', `/${id}`, undefined],
    ['PUT', `/${id}`, { ...diskSpace, name: 'Other', version: 1 }],
    ['DELETE', `/${id}`, undefined],
    ['POST', `/${id}/pause`, undefined],
    ['POST', `/${id}/resume`, undefined],
    ['POST', `/${id}/set-again`, diskSpace],
    ['GET', `/${id}/runs`, undefined],
    ['GET', `/${id}/runs/${runId}`, undefined],
    ['POST', `/${id}/runs/${runId}/stop`, undefined],
    ['POST', `/${id}/runs/${runId}/read`, undefined],
    ['PUT', '/limit', { usd: 7 }],
  ] as const;

async function expectNothingChanged(act: () => Promise<void>) {
  const read = async () => [
    (await pool.query('select * from loops order by id')).rows,
    (await pool.query('select * from loop_runs order by id')).rows,
    (await pool.query('select * from loop_settings')).rows,
  ];
  const before = await read();
  await act();
  expect(await read()).toEqual(before);
}

databaseTest('each route needs the login', async () => {
  const { id } = await make();
  const requests = requestsOn(id, await addRun(id, 'said', 'One'));
  const publicOrigin = 'https://gengar.example.com';
  const team = 'https://example.cloudflareaccess.com';
  const settings = { publicOrigin, team, audience: 'audience-1', email: 'owner@example.com' };
  const seen: Route[] = [];
  const behindLogin = open({ mode: 'access', ...settings }, seen);
  await behindLogin.ready();
  expect(requests).toHaveLength(seen.filter(isOfLoops).length);
  await expectNothingChanged(async () => {
    for (const [method, path, payload] of requests) {
      const headers = { origin: publicOrigin };
      const address = `/api/loops${path}`;
      const answer = await behindLogin.inject({ method, url: address, headers, payload });
      expect(answer.statusCode, `${method} ${path}`).toBe(401);
      expect(answer.json()).toEqual({ error: 'Login needed' });
    }
  });
  await behindLogin.close();
});

databaseTest("a write needs the page's Origin", async () => {
  const { id } = await make();
  const requests = requestsOn(id, await addRun(id, 'said', 'One'));
  const otherPages: Record<string, string>[] = [{}, { origin: 'https://other.example.com' }];
  await expectNothingChanged(async () => {
    for (const headers of otherPages) {
      for (const [method, path, payload] of requests) {
        if (method === 'GET') continue;
        const answer = await app.inject({ method, url: `/api/loops${path}`, headers, payload });
        expect(answer.statusCode, `${method} ${path}`).toBe(403);
      }
    }
  });
});

// `tsc` refuses a field that the page's types do not have, and one that is missing here.
const ROW_FIELDS: Record<keyof Page.LoopRow, true> = {
  id: true,
  name: true,
  part: true,
  state: true,
  pauseReason: true,
  stateLine: true,
  pausedLine: true,
  lastLine: true,
  costLine: true,
  waitingRunId: true,
  runningRunId: true,
  unreadRunId: true,
  isLastLineUnread: true,
};
const LOOP_FIELDS: Record<keyof Page.Loop, true> = {
  ...ROW_FIELDS,
  task: true,
  when: true,
  model: true,
  monthLimitUsd: true,
  monthUsedUsd: true,
  lastDay: true,
  version: true,
  madeBesideOtherText: true,
  whenLine: true,
  monthLine: true,
  totalLine: true,
  lastDayLine: true,
  saidLast: true,
};
const SAID_FIELDS: Record<keyof NonNullable<Page.Loop['saidLast']>, true> = {
  runId: true,
  timeLine: true,
  words: true,
};
const LIST_FIELDS: Record<keyof Page.LoopsList, true> = { loops: true, all: true, zoneLine: true };
const ALL_FIELDS: Record<keyof Page.LoopsList['all'], true> = {
  usedUsd: true,
  limitUsd: true,
  line: true,
};
const RUN_ROW_FIELDS: Record<keyof Page.RunRow, true> = {
  id: true,
  timeLine: true,
  state: true,
  result: true,
  resultLine: true,
  costLine: true,
};
const RUN_FIELDS: Record<keyof Page.Run, true> = {
  chatId: true,
  markerLine: true,
  state: true,
  result: true,
  statusLine: true,
  costLine: true,
};
const namesOf = (fields: object) => Object.keys(fields).sort();

/** The page's own client, which refuses an answer that is not as it should be. */
async function openPageClient(): Promise<Page.LoopsApi> {
  vi.stubGlobal('sessionStorage', { removeItem() {} });
  vi.stubGlobal('fetch', async (address: string, { method, body }: RequestInit) => {
    const headers = { origin: 'http://localhost', 'content-type': 'application/json' };
    const answer = await app.inject({
      method: method as Method,
      url: address,
      headers: body ? headers : { origin: headers.origin },
      payload: body as string | undefined,
    });
    return { type: 'basic', status: answer.statusCode, text: async () => answer.body };
  });
  // Not a plain import, since `tsc` knows no browser here.
  const client = pathToFileURL(join(import.meta.dirname, '../../web/src/loops-api.ts')).href;
  return (await import(/* @vite-ignore */ client)).createLoopsApi();
}

databaseTest("each answer has the page's shape", async () => {
  const page = await openPageClient();
  const given = <Value>(answer: { ok: true; value: Value } | { ok: false }): Value => {
    expect(answer).toMatchObject({ ok: true });
    return (answer as { value: Value }).value;
  };
  const wish = diskSpace as Page.LoopWish;
  const expectLoop = (loop: Page.Loop) => expect(namesOf(loop)).toEqual(namesOf(LOOP_FIELDS));

  const whens: Page.LoopWhen[] = [
    { kind: 'self' },
    { kind: 'times', timeOfDay: '09:00', repeat: 'day' },
    { kind: 'times', timeOfDay: '09:00', repeat: 'week', weekDays: [1] },
    { kind: 'times', timeOfDay: '09:00', repeat: 'month', monthDay: 5 },
  ];
  for (const when of whens) {
    const made = given(await page.createLoop({ ...wish, when, createId: randomUUID() }));
    expect(made.when).toEqual(when);
  }
  const { id, version } = given(await page.createLoop({ ...wish, createId: randomUUID() }));
  expectLoop(given(await page.changeLoop(id, { ...wish, version })));
  expectLoop(given(await page.pauseLoop(id)));
  expectLoop(given(await page.resumeLoop(id)));

  const results = 'said no_result nothing denied stopped limit failed server_stopped closed';
  for (const result of results.split(' ')) {
    const runId = await addRun(id, result, result === 'said' ? 'Disk C' : null);
    const run = given(await page.readRun(id, runId));
    expect(namesOf(run)).toEqual(namesOf(RUN_FIELDS));
    expect(run.result).toBe(result);
    given(await page.markRunRead(id, runId));
  }
  const waiting = await startRun(id, asking, 'waiting');
  expect(given(await page.readRun(id, waiting)).state).toBe('waiting');
  const { runs } = given(await page.readRuns(id));
  expect(runs).toHaveLength(10);
  for (const run of runs) expect(namesOf(run)).toEqual(namesOf(RUN_ROW_FIELDS));
  expect(given(await page.readRuns(id, waiting)).runs).toHaveLength(9);

  const other = given(await page.createLoop({ ...wish, createId: randomUUID() }));
  const running = await startRun(other.id, holding, 'running');
  const list = given(await page.readLoops());
  expect(namesOf(list)).toEqual(namesOf(LIST_FIELDS));
  expect(namesOf(list.all)).toEqual(namesOf(ALL_FIELDS));
  for (const row of list.loops) expect(namesOf(row)).toEqual(namesOf(ROW_FIELDS));
  expect(list.loops.find((loop) => loop.id === id)?.waitingRunId).toBe(waiting);
  expect(list.loops.find((loop) => loop.id === other.id)?.runningRunId).toBe(running);
  given(await page.stopRun(other.id, running));

  const loop = given(await page.readLoop(id));
  expectLoop(loop);
  expect(namesOf(loop.saidLast ?? {})).toEqual(namesOf(SAID_FIELDS));
  expectLoop(given(await page.deleteLoop(id)));
  expectLoop(given(await page.setLoopAgain(id, wish)));
  given(await page.setLimitForAll(40));
  // `tsc` compares the types of both sides.
  const answers: {
    list: Page.LoopsList;
    one: Page.Loop | ViewRefusal;
    runs: Page.RunsList | ViewRefusal;
    run: Page.Run | ViewRefusal;
  } = {
    list: await views.list(),
    one: await views.one(id),
    runs: await views.runs(id),
    run: await views.run(id, waiting),
  };
  for (const answer of Object.values(answers)) expect(answer).not.toHaveProperty('refused');
});

databaseTest('nothing of the words is logged', async () => {
  const methods = ['debug', 'error', 'info', 'log', 'warn'] as const;
  const logs = methods.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
  const words = 'Collect the walnut parcel';
  const wish = { name: words, task: words };
  await make(wish);
  expect((await ask('POST', '', newLoop({ ...wish, [words]: words }))).status).toBe(400);
  // Postgres names the whole row in the detail of a check that fails.
  await pool.query("alter table loops add check (model <> 'opus')");
  const failed = await ask('POST', '', newLoop({ ...wish, model: 'opus' }));
  expect(failed).toEqual({ status: 500, body: { error: 'Something went wrong on the server' } });
  expect(logs.flatMap((log) => log.mock.calls)).toEqual([['A chat request failed (23514)']]);
});

const isOfLoops = ({ url: address }: Route) => address.startsWith('/api/loops');

test('the README has each route, field and refusal', async () => {
  const readme = readFileSync(join(import.meta.dirname, '../../README.md'), 'utf8');
  const seen: Route[] = [];
  const opened = open({ mode: 'development' }, seen);
  await opened.ready();
  await opened.close();

  const rows = [...readme.matchAll(/^\| `([A-Z]+) (\/api\/loops[^`]*)` \| (.*) \|$/gm)];
  const inReadme = rows.map(([, method, address, answer = '']) => {
    const [, taken = ''] = answer.match(/^takes `\{ ([^`]*) \}`/) ?? [];
    return { method, url: address, fields: taken.split(', ').filter(Boolean).sort() };
  });
  const inCode = seen.filter(isOfLoops).map((route) => ({ ...route, fields: route.fields.sort() }));
  const byAddress = (one: { method?: string; url?: string }) => `${one.url} ${one.method}`;
  const sorted = <Row extends { method?: string; url?: string }>(list: Row[]) =>
    list.toSorted((one, other) => byAddress(one).localeCompare(byAddress(other)));
  expect(sorted(inReadme)).toEqual(sorted(inCode));
  // Each answers with what its test above expects.
  for (const [, method, address = '', answer = ''] of rows) {
    const isEmpty = /\/(stop|read|limit)$/.test(address);
    const status = isEmpty ? 204 : method === 'POST' && address === '/api/loops' ? 201 : 200;
    expect(answer, `${method} ${address}`).toContain(`${status} `);
  }

  const [, section = ''] = readme.split('\n#### Reading and setting loops\n');
  const [loopsPart = ''] = section.split('\n#### ');
  const tableAfter = (words: string) => {
    const [, after = ''] = loopsPart.split(words);
    return [...(after.split('\n\n')[1] ?? '').matchAll(/^\| (`.*?) \|/gm)].flatMap(([, cell]) =>
      [...(cell ?? '').matchAll(/`([^`]+)`/g)].map(([, name = '']) => name),
    );
  };
  expect(tableAfter('Each loop of the list has:').sort()).toEqual(namesOf(ROW_FIELDS));
  const ofOneAlone = namesOf(LOOP_FIELDS).filter((name) => !(name in ROW_FIELDS));
  expect(tableAfter('One loop has these as well:').sort()).toEqual(ofOneAlone);
  expect(tableAfter('Each run of the list has:').sort()).toEqual(namesOf(RUN_ROW_FIELDS));
  expect(tableAfter('One run has:').sort()).toEqual(namesOf(RUN_FIELDS));

  const refusals = [...loopsPart.matchAll(/^\| (\d{3}) \| `(.+?)` \|$/gm)];
  const wrongBodies = [NOT_A_LOOP, NOT_A_CHANGE, NOT_SET_AGAIN, NOT_A_LIMIT, NOT_A_PLACE, NO_BODY];
  const wrongValues = [...WRONG_FIELDS.map(([, sentence]) => sentence), NEVER_RUNS];
  const notNow = [TOO_MANY, HAS_ENDED, NOT_OVER, NOT_RUNNING, NOT_ENDED];
  expect(refusals.map(([, status, sentence]) => `${status} ${sentence}`).sort()).toEqual(
    [
      ...[NO_SUCH_ID, ...wrongBodies, ...wrongValues, NEVER_RUNS_AGAIN, WRONG_LIMIT].map(
        (sentence) => `400 ${sentence}`,
      ),
      ...[NO_LOOP, NO_RUN].map((sentence) => `404 ${sentence}`),
      `503 ${TOO_LONG}`,
      ...[...notNow, 'Not saved. This loop was changed meanwhile.'].map(
        (sentence) => `409 ${sentence}`,
      ),
    ].sort(),
  );
});
