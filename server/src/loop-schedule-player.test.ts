import { randomInt, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterEach, beforeEach, expect, type MockInstance, test, vi } from 'vitest';
import { createCommandGate } from './command-gate.ts';
import { cycleAt } from './credit.ts';
import { createLoopMoney } from './loop-money.ts';
import { createLoopRuns } from './loop-runs.ts';
import { createLoopSchedule } from './loop-schedule.ts';
import type { LoopWhen } from './loop-when.ts';
import { createLoops, type LoopWish } from './loops.ts';
import { applyMigrations } from './migrate.ts';
import { type Model, type ModelEnd, RUN_LIMIT_REACHED } from './model.ts';
import { createReplies, type Replies } from './replies.ts';
import { createStore } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Kolkata has had this one offset since 1945. */
const KOLKATA_OFFSET = 5.5 * HOUR;

// The month of the credit begins anew twice on the way.
const START = new Date('2027-01-20T03:00:00Z').getTime();
const END = START + 60 * DAY;
/** More than any draw needs until each step has come to pass. */
const MOST_LIVES = 6;
const LOOPS = 6;
/** Low enough that each of the three limits is reached. */
const CREDIT = { sizeUsd: 40, cycleDay: 1 };
const LIMIT_FOR_ALL_USD = 20;
/** What a run can spend past its budget, as the one response that crosses it. */
const LAST_RESPONSE_USD = 0.3;
const LEAST_BUDGET_USD = 0.01;
const LONGEST_REPLY = 10 * MINUTE;

const RESULTS = 'said, nothing, no_result, denied, stopped, limit, failed, server_stopped, closed';
const WANTED = `${RESULTS}, started interval, started times, started self, missed more than once, passed over for money, removed, ended by its last day, paused after failures, pause, resume, change, delete, set again, allow, deny, stop, restart, crash, start cut off, allow cut off, stop cut off, delete cut off, removal cut off, lost end, lost start, clock set back`;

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

type TurnKind = 'says' | 'nothing' | 'no result' | 'fails' | 'asks' | 'is cut' | 'holds';
type Turn = { kind: TurnKind; share: number; nextInMinutes: number };
/** Where the server breaks off. */
type Cut = 'before the reply' | 'after the reply' | 'at the stop';

type LoopRow = {
  id: string;
  when_kind: LoopWhen['kind'];
  next_run_at: Date;
  paused_at: Date | null;
  pause_reason: string | null;
  ended_at: Date | null;
  deleted_at: Date | null;
  last_day: string;
  month_limit_usd: number;
  version: number;
  /** What its runs cost in the month of the played clock. */
  month_usd: number;
  chat_count: number;
};
type RunRow = {
  id: string;
  loop_id: string;
  chat_id: string;
  state: 'running' | 'waiting' | 'ended';
  result: string | null;
  reserved_usd: string | null;
  reply_id: string | null;
  reply_status: string | null;
  reply_began_at: Date | null;
  command_id: string | null;
};

let pool: Pool;
let dropSchema: () => Promise<void>;
let logged: MockInstance<typeof console.error>;

beforeEach(async () => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  if (url === undefined) return;
  const schema = await createTestSchema(url);
  const { rows } = await schema.pool.query('select current_schema() as name');
  // With its own functions named last, Postgres takes `now()` from this schema. So every time that
  // the store writes or compares is that of the played clock.
  pool = new Pool({
    connectionString: url,
    options: `-c search_path=${rows[0].name},pg_catalog`,
  });
  dropSchema = async () => {
    await pool.end();
    await schema.drop();
  };
  await pool.query('create table played_clock (at timestamptz not null)');
  await pool.query('insert into played_clock values ($1)', [new Date(START)]);
  await pool.query(
    "create function now() returns timestamptz language sql stable as 'select at from played_clock'",
  );
  await applyMigrations(pool);
  await pool.query('update loop_settings set all_limit_usd = $1', [LIMIT_FOR_ALL_USD]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url !== undefined) await dropSchema();
});

/** Numbers from 0 to below 1, the same ones for the same seed (mulberry32). */
function drawsFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const dayInKolkata = (at: number) => new Date(at + KOLKATA_OFFSET).toISOString().slice(0, 10);
const never = () => new Promise<never>(() => {});

const isOver = (loop: LoopRow) => loop.ended_at !== null || loop.deleted_at !== null;

async function readRuns(): Promise<RunRow[]> {
  const { rows } = await pool.query<RunRow>(
    `select loop_runs.*, reply.id as reply_id, reply.status as reply_status,
       reply.created_at as reply_began_at,
       (select min(id) from commands where chat_id = loop_runs.chat_id and status = 'waiting')
         as command_id
     from loop_runs left join lateral (
       select * from messages where chat_id = loop_runs.chat_id and role = 'assistant'
       order by id desc limit 1
     ) as reply on true
     order by loop_runs.id`,
  );
  return rows;
}

async function playSixtyDays(draw: () => number, counts: Map<string, number>): Promise<void> {
  let now = START;
  const clock = () => new Date(now);
  const loops = createLoops({ pool, now: clock, creditSizeUsd: CREDIT.sizeUsd });
  const store = createStore(pool);

  /** What the next reply does. */
  let turn: Turn | undefined;
  /** What fails once in the next start, and where the server breaks off in it. */
  let fault: 'start fails' | 'start is lost' | 'end is lost' | undefined;
  /** A reply tries to save its end twice. */
  let failedSaves = 0;
  let cut: Cut | undefined;
  let broken = Promise.withResolvers<void>();
  let isBroken = false;
  /** The replies that this server runs, and those among them that go on until they are ended. */
  let begun = new Set<string>();
  let held = new Map<string, PromiseWithResolvers<ModelEnd>>();
  let server = openServer();

  /** What the owner's chats cost. */
  let ownerUsd = 0;
  let costOfRuns = 0;
  const results = new Map<string, string>();
  /** The runs that an Allow set going again. The schedule started the others. */
  const allowedRuns = new Set<string>();
  /** The highest limit that a loop had in each month. */
  const highestLimit = new Map<string, number>();

  const oneOf = <Item>(items: Item[]): Item => items[Math.floor(draw() * items.length)] as Item;
  const count = (what: string) => counts.set(what, (counts.get(what) ?? 0) + 1);

  async function breakOff(at: Cut): Promise<void> {
    if (cut !== at) return;
    isBroken = true;
    broken.resolve();
    await never();
  }

  /** The parts of a server in the order of `main.ts`. */
  function openServer() {
    const model: Model = {
      async *reply({ loopRun, memoryOrigin, signal }) {
        if (!turn || !loopRun || !memoryOrigin) throw new Error('No turn was drawn for this reply');
        const { kind, share, nextInMinutes } = turn;
        const { budgetUsd, onFinish } = loopRun;
        const costUsd = Math.min(Number((share * 0.6 + 0.001).toFixed(3)), budgetUsd);
        yield { kind: 'cost_so_far', costUsd: costUsd / 2 };
        if (kind === 'says' || kind === 'nothing') {
          yield { kind: 'tool_call_started', callId: 'end', name: 'mcp__run__finish', input: {} };
          const say = kind === 'says' ? 'Disk C is nearly full' : undefined;
          await onFinish({ say, nextInMinutes });
          yield { kind: 'tool_call_finished', callId: 'end', status: 'done', result: 'Kept' };
        }
        if (kind === 'asks') {
          await store.addWaitingCommand({
            ...memoryOrigin,
            callId: randomUUID(),
            input: { command: 'rm old.txt' },
            command: 'rm old.txt',
            isSudo: share < 0.1,
            protectedService: null,
            waitsBecause: 'delete',
            isCodeNoted: false,
          });
        }
        if (kind === 'holds') {
          const ending = Promise.withResolvers<ModelEnd>();
          held.set(memoryOrigin.replyId, ending);
          signal.addEventListener('abort', () => ending.resolve({ status: 'stopped' }));
          return ending.promise;
        }
        if (kind === 'fails') return { status: 'failed', error: 'The model could not reply' };
        if (kind !== 'is cut') return endOf(costUsd);
        const cutEnd = endOf(budgetUsd + share * LAST_RESPONSE_USD);
        return { ...cutEnd, status: 'failed', error: RUN_LIMIT_REACHED, cutAt: 'budget' };
      },
    };
    const money = createLoopMoney({ pool, credit: CREDIT, now: clock });
    const loopRuns = createLoopRuns({
      pool,
      money,
      store,
      credit: CREDIT,
      async stopReply(replyId) {
        await breakOff('at the stop');
        return replies.stop(replyId);
      },
      now: clock,
    });
    const replies = createReplies({
      store: {
        ...store,
        async finishReply(input) {
          if (fault !== 'end is lost' || failedSaves === 2) return store.finishReply(input);
          failedSaves += 1;
          throw new Error('The database is gone');
        },
      },
      model,
      commandGateFor: (reply) => createCommandGate({ store, ...reply, now: clock }),
      loopRuns,
      now: clock,
    });

    async function asStarted(startIt: () => Promise<string>): Promise<string> {
      await breakOff('before the reply');
      const replyId = await startIt();
      begun.add(replyId);
      if (cut === 'after the reply') await untilQuiet();
      await breakOff('after the reply');
      return replyId;
    }
    const startReply: Replies['start'] = async (message) => {
      if (fault === 'start fails') throw new Error('The database is gone');
      if (fault === 'start is lost') {
        await store.startReply({ ...message, model: 'haiku', effort: 'medium' });
        throw new Error('The database is gone');
      }
      return asStarted(() => replies.start(message));
    };
    const approve: Replies['approve'] = (approval) => asStarted(() => replies.approve(approval));
    const openSchedule = (deleteChat = replies.deleteChat) =>
      createLoopSchedule({
        pool,
        loopRuns,
        replies: { ...replies, deleteChat },
        startReply,
        sessionFiles: { removeLeft: async () => {} },
        now: clock,
        telling: SILENT,
      });
    return { loopRuns, replies, approve, openSchedule, schedule: openSchedule() };
  }

  /** A reply that has ended tells a new listener so at once. */
  function runsHere(replyId: string): boolean {
    let isRunning = true;
    server.replies.subscribe(replyId, () => {
      isRunning = false;
    })();
    return isRunning;
  }

  /** Until each reply has ended or goes on until the player ends it. */
  async function untilQuiet(): Promise<void> {
    const isQuiet = () => [...begun].every((id) => held.has(id) || !runsHere(id));
    while (!isQuiet()) await new Promise((resolve) => setTimeout(resolve, 1));
    for (const id of begun) if (!runsHere(id)) begun.delete(id);
    for (const id of held.keys()) if (!runsHere(id)) held.delete(id);
  }

  async function setClock(at: number): Promise<void> {
    now = at;
    await pool.query('update played_clock set at = $1', [clock()]);
  }

  async function readLoops(): Promise<LoopRow[]> {
    const { cycleStart, cycleEnd } = cycleAt(clock(), CREDIT.cycleDay);
    const { rows } = await pool.query(
      `select *, to_char(last_day, 'YYYY-MM-DD') as last_day,
         (select count(*)::int from chats where loop_id = loops.id) as chat_count,
         (
           select coalesce(sum(messages.cost_usd), 0)::float from messages
           join chats on chats.id = chat_id
           where loop_id = loops.id and finished_at >= $1 and finished_at < $2
         ) as month_usd
       from loops order by id`,
      [cycleStart, cycleEnd],
    );
    return rows;
  }

  /** What the limit for all loops and the credit still hold in the month of the played clock. */
  async function readLeftForAll(): Promise<number> {
    const { cycleStart, cycleEnd } = cycleAt(clock(), CREDIT.cycleDay);
    const { rows } = await pool.query(
      `with paid as (
         select messages.cost_usd, loop_id is not null as is_of_a_run from messages
         join chats on chats.id = chat_id where finished_at >= $1 and finished_at < $2
         union all
         select cost_usd, kind = 'loop_run' from side_calls
         where finished_at >= $1 and finished_at < $2
       )
       select least(
         $3 - coalesce(sum(cost_usd) filter (where is_of_a_run), 0),
         $4 - coalesce(sum(cost_usd), 0)
       )::float as left_usd from paid`,
      [cycleStart, cycleEnd, LIMIT_FOR_ALL_USD, CREDIT.sizeUsd],
    );
    return rows[0].left_usd;
  }

  function drawTurn(): Turn {
    const kinds: TurnKind[] = ['says', 'says', 'says', 'nothing', 'nothing', 'no result'];
    kinds.push(
      'fails',
      'fails',
      'asks',
      'asks',
      'asks',
      'asks',
      'holds',
      'holds',
      'holds',
      'is cut',
    );
    const kind = oneOf(kinds);
    return { kind, share: draw() ** 2, nextInMinutes: 15 + Math.floor(draw() * 2_000) };
  }

  function drawWish(): LoopWish {
    const times = { kind: 'times', timeOfDay: oneOf(['00:00', '09:00', '23:59']) } as const;
    const when = oneOf<LoopWhen>([
      { kind: 'interval', minutes: oneOf([15, 60, 360]) },
      { kind: 'self' },
      { ...times, repeat: 'day' },
      { ...times, repeat: 'week', weekDays: [1, 4] },
      { ...times, repeat: 'month', monthDay: 31 },
    ]);
    return {
      name: 'Free disk space',
      task: 'Look at each disk',
      when,
      model: 'haiku',
      monthLimitUsd: 1 + Math.floor(draw() * 5),
      // Often before the 60 days are over.
      lastDay: dayInKolkata(now + draw() * 50 * DAY),
    };
  }

  /** The start of the server, after a crash or a stop. */
  async function open(): Promise<void> {
    begun = new Set();
    held = new Map();
    cut = undefined;
    fault = undefined;
    broken = Promise.withResolvers();
    isBroken = false;
    server = openServer();
    await store.markRunningRepliesInterrupted();
    await server.loopRuns.markCutOff();
    for (const { state } of await readRuns()) expect(state).not.toBe('running');
  }

  async function restart(): Promise<void> {
    count('restart');
    await server.replies.stopAll();
    await server.schedule.stop();
    await open();
  }

  /** Nothing of the old server goes on: its replies wait for an end that never comes. */
  async function crash(): Promise<void> {
    count('crash');
    await open();
  }

  /** Plays it to its end, or to where the server breaks off in it and starts anew. Tells which. */
  async function orBreakOff(what: string, act: () => Promise<unknown>): Promise<boolean> {
    await Promise.race([act(), broken.promise]);
    cut = undefined;
    if (!isBroken) {
      await untilQuiet();
      return false;
    }
    count(`${what} cut off`);
    await crash();
    return true;
  }

  async function tick(): Promise<void> {
    turn = drawTurn();
    const drawn = draw();
    if (drawn < 0.03) fault = 'start fails';
    else if (drawn < 0.06) fault = 'start is lost';
    else if (drawn < 0.1) fault = 'end is lost';
    else if (drawn < 0.13) cut = 'before the reply';
    else if (drawn < 0.16) {
      cut = 'after the reply';
      turn.kind = 'holds';
    }
    const plannedFault = fault;
    const loopsBefore = await readLoops();
    const runsBefore = new Set((await readRuns()).map(({ id }) => id));
    const isCutOff = await orBreakOff('start', () => server.schedule.tick());
    if (failedSaves === 2) count('lost end');
    failedSaves = 0;
    fault = undefined;

    const started = (await readRuns()).filter(({ id }) => !runsBefore.has(id));
    if (started.length > 0 && plannedFault === 'start is lost') count('lost start');
    expect(started.length).toBeLessThanOrEqual(1);
    for (const { loop_id: loopId } of started) {
      const loop = loopsBefore.find(({ id }) => id === loopId);
      if (loop === undefined) throw new Error('A run of no loop was started');
      expect(loop).toMatchObject({ paused_at: null, ended_at: null, deleted_at: null });
      expect(loop.next_run_at.getTime()).toBeLessThanOrEqual(now);
      expect(loop.last_day >= dayInKolkata(now)).toBe(true);
      count(`started ${loop.when_kind}`);
      if (loop.when_kind === 'interval' && now - loop.next_run_at.getTime() > 12 * HOUR) {
        count('missed more than once');
      }
      const after = (await readLoops()).find(({ id }) => id === loopId);
      // A start without a reply was broken off, and its loop is due at once.
      if (!isCutOff) expect(after?.next_run_at.getTime()).toBeGreaterThan(now);
    }
    if (!isCutOff) await expectAfterTick(loopsBefore, started.length > 0, plannedFault);
  }

  async function expectAfterTick(
    loopsBefore: LoopRow[],
    hasStarted: boolean,
    playedFault: typeof fault,
  ): Promise<void> {
    const loopsNow = await readLoops();
    const runs = await readRuns();
    const isGone = ({ deleted_at: at }: LoopRow) => at !== null && at.getTime() <= now - 7 * DAY;
    const chatsToRemove = (rows: LoopRow[]) =>
      rows.filter(isGone).reduce((sum, row) => sum + row.chat_count, 0);
    expect(chatsToRemove(loopsNow)).toBe(Math.max(0, chatsToRemove(loopsBefore) - 50));
    for (const before of loopsBefore) {
      const loop = loopsNow.find(({ id }) => id === before.id);
      if (loop === undefined) {
        expect(isGone(before)).toBe(true);
        count('removed');
        continue;
      }
      if (isGone(loop)) expect(loop.chat_count).toBeGreaterThan(0);
      const isPast = loop.last_day < dayInKolkata(now);
      if (isPast) expect(isOver(loop)).toBe(true);
      if (loop.ended_at !== null && before.ended_at === null) {
        expect(isPast).toBe(true);
        count('ended by its last day');
      }
    }
    const overIds = new Set(loopsNow.filter(isOver).map(({ id }) => id));
    for (const { state, loop_id: loopId, command_id: commandId, ...run } of runs) {
      if (state === 'waiting') {
        expect(commandId).not.toBeNull();
        expect(overIds.has(loopId)).toBe(false);
      }
      // A reply that was lost in this tick is for the next one.
      if (run.reply_status === 'running' && playedFault === undefined) {
        expect(state).toBe('running');
        expect(held.has(run.reply_id ?? '')).toBe(true);
        expect(now - (run.reply_began_at?.getTime() ?? 0)).toBeLessThan(LONGEST_REPLY);
      }
    }
    if (hasStarted || runs.some(({ state }) => state === 'running')) return;

    const leftForAll = await readLeftForAll();
    const withOpenRun = new Set(
      runs.filter(({ state }) => state !== 'ended').map((run) => run.loop_id),
    );
    for (const loop of loopsNow) {
      const isDue = loop.next_run_at.getTime() <= now && loop.paused_at === null && !isOver(loop);
      if (!isDue || withOpenRun.has(loop.id)) continue;
      const leftUsd = Math.min(leftForAll, loop.month_limit_usd - loop.month_usd);
      expect(Number(leftUsd.toFixed(6))).toBeLessThan(LEAST_BUDGET_USD);
      count('passed over for money');
    }
  }

  async function removalCutOff(): Promise<void> {
    const gone = (await readLoops()).find(
      ({ deleted_at: at, chat_count: chatCount }) =>
        at !== null && at.getTime() <= now - 7 * DAY && chatCount > 1,
    );
    if (gone === undefined) return;
    turn = drawTurn();
    let stopped: Promise<void> | undefined;
    const schedule = server.openSchedule(async (chatId) => {
      await server.replies.deleteChat(chatId);
      stopped = schedule.stop();
    });
    await schedule.tick();
    await stopped;
    await untilQuiet();
    expect((await readLoops()).some(({ id }) => id === gone.id)).toBe(true);
    count('removal cut off');
  }

  async function act(): Promise<void> {
    const rows = await readLoops();
    // A wish can be refused, as one for a day of the month after its last day.
    if (rows.length === 0) return;
    const runs = await readRuns();
    const loop = oneOf(rows);
    const waiting = oneOf(runs.filter(({ state }) => state === 'waiting'));
    const running = oneOf(runs.filter(({ state }) => state === 'running'));
    const isCutHere = draw() < 0.3;
    const countUnlessRefused = (what: string, outcome: object) => {
      if (!('refused' in outcome)) count(what);
    };
    const acts = {
      pause: async () => countUnlessRefused('pause', await loops.pause(loop.id)),
      async resume() {
        const paused = oneOf(rows.filter((row) => row.paused_at !== null && !isOver(row)));
        if (paused) countUnlessRefused('resume', await loops.resume(paused.id));
      },
      async change() {
        const wish = { ...drawWish(), version: loop.version };
        countUnlessRefused('change', await loops.change(loop.id, wish));
      },
      async delete() {
        // Half of them while a run is open, which the delete has to end.
        const open = waiting ?? running;
        const id = open !== undefined && draw() < 0.5 ? open.loop_id : loop.id;
        countUnlessRefused('delete', await loops.delete(id));
        if (isCutHere && draw() < 0.5) {
          count('delete cut off');
          return crash();
        }
        if (isCutHere) cut = 'at the stop';
        await orBreakOff('delete', () => server.loopRuns.endWithLoop(id));
      },
      async 'set again'() {
        const over = oneOf(rows.filter(isOver));
        if (over) countUnlessRefused('set again', await loops.setAgain(over.id, drawWish()));
      },
      async allow() {
        if (!waiting?.command_id) return;
        turn = drawTurn();
        if (isCutHere) cut = oneOf<Cut>(['before the reply', 'after the reply']);
        if (cut === 'after the reply') turn.kind = 'holds';
        const approval = {
          commandId: waiting.command_id,
          chatId: waiting.chat_id,
          alwaysAllow: false,
        };
        await orBreakOff('allow', async () => {
          allowedRuns.add(waiting.id);
          const outcome = await server.loopRuns.allow(approval, server.approve);
          countUnlessRefused('allow', outcome);
        });
      },
      async deny() {
        if (!waiting?.command_id) return;
        const command = { commandId: waiting.command_id, chatId: waiting.chat_id };
        count('deny');
        if (!isCutHere) return server.loopRuns.deny(command, store.denyCommand);
        await store.denyCommand(command.commandId, clock());
        await crash();
      },
      async stop() {
        if (!running) return;
        count('stop');
        if (isCutHere) cut = 'at the stop';
        await orBreakOff('stop', () => server.loopRuns.stop(running.chat_id, store.denyCommand));
      },
      async 'end a reply'() {
        const [replyId] = held.keys();
        if (replyId === undefined) return;
        held.get(replyId)?.resolve(endOf(0.05));
        held.delete(replyId);
        await untilQuiet();
      },
      async spend() {
        // A chat of the owner, for which no loop holds anything back.
        const costUsd = Number(draw().toFixed(3));
        const chatId = await store.createChat();
        await pool.query(
          `insert into messages (chat_id, role, status, model, cost_usd, finished_at)
           values ($1, 'assistant', 'done', 'haiku', $2, now())`,
          [chatId, costUsd],
        );
        ownerUsd += costUsd;
      },
      restart,
      crash,
    };
    // What needs a run of one kind is drawn often, since there is seldom one.
    const drawn: (keyof typeof acts)[] = [
      ...Array<'allow'>(5).fill('allow'),
      ...Array<'deny'>(3).fill('deny'),
      ...Array<'stop'>(5).fill('stop'),
      ...Array<'end a reply'>(2).fill('end a reply'),
      ...([
        'pause',
        'resume',
        'resume',
        'resume',
        'change',
        'delete',
        'delete',
        'set again',
      ] as const),
      ...(['spend', 'restart', 'crash'] as const),
    ];
    await acts[oneOf(drawn)]();
    await untilQuiet();
  }

  async function passTime(): Promise<void> {
    const drawn = draw();
    if (drawn < 0.02) {
      count('clock set back');
      await setClock(now - (draw() < 0.5 ? HOUR : DAY));
    } else if (drawn < 0.5) await setClock(now + draw() * 15 * MINUTE);
    else if (drawn < 0.75) {
      // To the tick after the next time, as on a server that runs without a stop.
      const ahead = (await readLoops())
        .filter((loop) => loop.paused_at === null && !isOver(loop))
        .map((loop) => loop.next_run_at.getTime())
        .filter((time) => time > now);
      if (ahead.length > 0) await setClock(Math.min(...ahead) + draw() * 15_000);
    } else if (drawn < 0.97) await setClock(now + draw() * 5 * HOUR);
    else {
      await setClock(now + draw() * 3 * DAY);
      await restart();
    }
  }

  async function expectRules(): Promise<void> {
    const month = cycleAt(clock(), CREDIT.cycleDay).cycleStart.toISOString();
    for (const loop of await readLoops()) {
      const key = `${loop.id} ${month}`;
      const limitUsd = Math.max(highestLimit.get(key) ?? 0, loop.month_limit_usd);
      highestLimit.set(key, limitUsd);
      expect(loop.month_usd).toBeLessThanOrEqual(limitUsd + LAST_RESPONSE_USD);
      if (loop.pause_reason === 'failures') pausedByFailures.add(`${loop.id} ${loop.paused_at}`);
    }

    const open = new Set<string>();
    let scheduledUnderWay = 0;
    for (const run of await readRuns()) {
      if (run.state !== 'running') expect(run.reserved_usd).toBeNull();
      else expect(Number(run.reserved_usd)).toBeGreaterThanOrEqual(LEAST_BUDGET_USD);
      if (run.state === 'ended') {
        // What a run came to never changes.
        if (!results.has(run.id)) count(run.result ?? '');
        else expect(run.result).toBe(results.get(run.id));
        results.set(run.id, run.result ?? '');
        continue;
      }
      expect(open.has(run.loop_id)).toBe(false);
      open.add(run.loop_id);
      if (run.state === 'running' && !allowedRuns.has(run.id)) scheduledUnderWay += 1;
    }
    expect(scheduledUnderWay).toBeLessThanOrEqual(1);

    const { rows } = await pool.query(
      `select (
         select coalesce(sum(messages.cost_usd), 0) from messages join chats on chats.id = chat_id
         where loop_id is not null
       )::float + (
         select coalesce(sum(cost_usd), 0) from side_calls where kind = 'loop_run'
       )::float as usd`,
    );
    expect(rows[0].usd + ownerUsd).toBeCloseTo(await store.readCostSince(new Date(0)), 6);
    expect(rows[0].usd).toBeGreaterThanOrEqual(costOfRuns - 1e-6);
    costOfRuns = rows[0].usd;

    for (const [line] of logged.mock.calls) {
      expect(line).toMatch(
        /^The (reply of a run could not be started|end of a reply could not be saved) \(Error\)$/,
      );
    }
    logged.mockClear();
  }

  const pausedByFailures = new Set<string>();
  while (now < END) {
    const going = (await readLoops()).filter((loop) => !isOver(loop));
    if (going.length < LOOPS) await loops.make(drawWish());
    await passTime();
    await expectRules();
    if (draw() < 0.5) await removalCutOff();
    if (draw() < 0.8) await tick();
    await expectRules();
    if (draw() < 0.6) await act();
    await expectRules();
  }
  for (const _pause of pausedByFailures) count('paused after failures');
  await server.replies.stopAll();
}

function endOf(costUsd: number): ModelEnd {
  const tokens = { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 };
  return { status: 'done', sessionId: randomUUID(), totals: { ...tokens, costUsd } };
}

databaseTest('sixty days of loops in a drawn order', { timeout: 600_000 }, async () => {
  const seed = Number(process.env.LOOP_PLAYER_SEED ?? randomInt(2 ** 31));
  console.info(`The days are drawn from LOOP_PLAYER_SEED=${seed}`);
  const draw = drawsFrom(seed);
  const counts = new Map<string, number>();
  // The rules mean little for a step that never came to pass.
  const missing = () => WANTED.split(', ').filter((what) => !counts.has(what));
  // How often a step comes is drawn too, so a seldom one gets more days.
  for (let life = 0; missing().length > 0 && life < MOST_LIVES; life += 1) {
    await pool.query('update played_clock set at = $1', [new Date(START)]);
    await playSixtyDays(draw, counts);
    await pool.query('truncate loops cascade');
  }
  if (process.env.LOOP_PLAYER_COUNTS) console.info(Object.fromEntries(counts));
  expect(missing()).toEqual([]);
});
