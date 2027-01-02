import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createLoopViews, type LoopViews } from './loop-views.ts';
import { applyMigrations } from './migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}:00+05:30`);
// A Friday.
const NOW = kolkata('2027-01-01T10:20');
const CREDIT = { sizeUsd: 200, cycleDay: 1 };
const NINE = kolkata('2027-01-01T09:00');
const NOON = kolkata('2027-01-01T12:00');
const DAY = 24 * 60 * 60_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

const WAITS = 'A command waits for your answer. No run starts before that.';
const HELD_UP = 'Due since Fri 1 Jan 2027, 09:00. It starts once what is under way has ended.';
const AT_OWN_LIMIT = 'At its limit of $5.00. Goes on Mon 1 Feb 2027.';

let pool: Pool;
let dropSchema: () => Promise<void>;
let views: LoopViews;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  views = createLoopViews({ pool, credit: CREDIT, now: () => NOW });
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

async function insert(table: string, row: Record<string, unknown>): Promise<string> {
  const places = Object.keys(row).map((_, index) => `$${index + 1}`);
  const { rows } = await pool.query(
    `insert into ${table} (${Object.keys(row).join()}) values (${places.join()}) returning id`,
    Object.values(row),
  );
  return rows[0].id;
}

/** One that is coming up, unless the test says otherwise. */
const addLoop = (name: string, changes: Record<string, unknown> = {}) =>
  insert('loops', {
    name,
    task: 'Look at each disk.\nTell me which is nearly full.',
    when_kind: 'interval',
    interval_minutes: 180,
    last_day: '2027-01-31',
    next_run_at: NOON,
    made_at: daysAgo(1),
    ...changes,
  });

/** One that ended with nothing to say, unless the test says otherwise. It has no reply. */
async function addRun(loopId: string, changes: Record<string, unknown> = {}) {
  const chatId = await insert('chats', { loop_id: loopId });
  const isOpen = changes.state !== undefined;
  const runId = await insert('loop_runs', {
    loop_id: loopId,
    chat_id: chatId,
    started_at: NINE,
    state: 'ended',
    result: isOpen ? null : 'nothing',
    ended_at: isOpen ? null : NINE,
    ...changes,
  });
  return { chatId, runId };
}

const addReply = (chatId: string, changes: Record<string, unknown> = {}) =>
  insert('messages', {
    chat_id: chatId,
    role: 'assistant',
    status: 'done',
    text: 'Disk C is at 91 %.',
    cost_usd: 0.1,
    finished_at: NINE,
    ...changes,
  });

/** What an ended run of the loop cost. */
async function spend(loopId: string, costUsd: number, finishedAt = NINE) {
  const { chatId } = await addRun(loopId);
  await addReply(chatId, { cost_usd: costUsd, finished_at: finishedAt });
}

const addOwnersReply = async (changes: Record<string, unknown>) =>
  addReply(await insert('chats', { title: 'Leeks' }), changes);

const paused = (reason: string, at = daysAgo(1)) => ({ paused_at: at, pause_reason: reason });
const saying = (words: string) => ({ result: 'said', words });

async function one(loopId: string) {
  const loop = await views.one(loopId);
  if ('refused' in loop) throw new Error(loop.sentence);
  return loop;
}

async function runsOf(loopId: string, before?: string) {
  const list = await views.runs(loopId, before);
  if ('refused' in list) throw new Error(list.sentence);
  return list;
}

databaseTest('parts and their order', async () => {
  await addLoop('later', { next_run_at: kolkata('2027-01-01T15:00') });
  await addLoop('sooner');
  const spent = await addLoop('at its limit', { next_run_at: kolkata('2027-01-01T13:00') });
  await spend(spent, 5);
  await addRun(await addLoop('runs', { next_run_at: kolkata('2027-01-01T19:00') }), {
    state: 'running',
  });
  await addRun(await addLoop('first words'), saying('One'));
  await addRun(await addLoop('tells nothing'), { result: 'no_result' });
  await addRun(await addLoop('paused with words', paused('owner')), saying('Two'));
  await addRun(await addLoop('words read', { next_run_at: kolkata('2027-01-01T12:30') }), {
    ...saying('Three'),
    read_at: NOW,
  });
  const earlier = await addLoop('earlier words', { next_run_at: kolkata('2027-01-01T14:00') });
  await addRun(earlier, saying('Four'));
  await addRun(earlier);
  const superseded = await addLoop('words before those read', {
    next_run_at: kolkata('2027-01-01T14:30'),
  });
  await addRun(superseded, saying('Five'));
  await addRun(superseded, { ...saying('Six'), read_at: NOW });
  await addRun(await addLoop('first to wait'), { state: 'waiting' });
  await addRun(await addLoop('paused, waits', paused('owner')), { state: 'waiting' });
  await addLoop('paused long ago', paused('failures', daysAgo(3)));
  await addLoop('paused', paused('other_text'));
  await addLoop('ended long ago', { ended_at: daysAgo(40), last_day: '2026-11-21' });
  await addRun(await addLoop('ended, its command waits', { ended_at: daysAgo(1) }), {
    state: 'waiting',
  });
  await addRun(await addLoop('deleted with words', { deleted_at: daysAgo(6) }), saying('Seven'));
  await addLoop('deleted', { deleted_at: daysAgo(1), ended_at: daysAgo(2) });
  await addLoop('gone', { deleted_at: daysAgo(7) });

  const { loops } = await views.list();
  const names = (part: string) =>
    loops.filter((loop) => loop.part === part).map(({ name }) => name);
  expect(names('for_you')).toEqual([
    'paused, waits',
    'first to wait',
    'earlier words',
    'paused with words',
    'tells nothing',
    'first words',
  ]);
  expect(names('coming_up')).toEqual([
    'runs',
    'sooner',
    'words read',
    'at its limit',
    'words before those read',
    'later',
  ]);
  expect(names('paused')).toEqual(['paused', 'paused long ago']);
  expect(names('ended')).toEqual(['ended, its command waits', 'ended long ago']);
  expect(names('deleted')).toEqual(['deleted', 'deleted with words']);
  // The parts themselves are in the order of the page.
  expect([...new Set(loops.map(({ part }) => part))]).toEqual([
    'for_you',
    'coming_up',
    'paused',
    'ended',
    'deleted',
  ]);
});

databaseTest('a paused loop whose command waits says both', async () => {
  const loopId = await addLoop('Free disk space', paused('owner'));
  const { runId } = await addRun(loopId, { state: 'waiting' });
  expect(await one(loopId)).toMatchObject({
    part: 'for_you',
    state: 'waiting',
    pauseReason: 'owner',
    stateLine: WAITS,
    pausedLine: 'Paused by you',
    waitingRunId: runId,
    runningRunId: null,
  });
});

databaseTest('a paused loop whose run goes on says both', async () => {
  const loopId = await addLoop('Free disk space', paused('owner'));
  await addRun(loopId, { state: 'running' });
  const stateLine = 'Running since Fri 1 Jan 2027, 09:00';
  expect(await one(loopId)).toMatchObject({
    state: 'running',
    stateLine,
    pausedLine: 'Paused by you',
  });
});

databaseTest('a first run that waits or goes on leaves no last result', async () => {
  const loopId = await addLoop('Free disk space');
  const { runId } = await addRun(loopId, { state: 'waiting' });
  expect((await one(loopId)).lastLine).toBeNull();
  await pool.query("update loop_runs set state = 'running' where id = $1", [runId]);
  expect((await one(loopId)).lastLine).toBeNull();
  await pool.query('delete from loop_runs');
  expect((await one(loopId)).lastLine).toBe('No run yet');
});

databaseTest('the first state that holds', async () => {
  const loopId = await addLoop('Free disk space', { deleted_at: daysAgo(1) });
  const { runId } = await addRun(loopId, { state: 'waiting' });
  await pool.query(
    `update loops set ended_at = $1, paused_at = $1, pause_reason = 'owner', next_run_at = $2`,
    [daysAgo(2), NINE],
  );
  await spend(loopId, 5);
  const expectShown = async (state: string, stateLine: string) =>
    expect(await one(loopId)).toMatchObject({ state, stateLine });

  // Each step takes away the state that held, and the next one in the order shows.
  await expectShown('deleted', 'Deleted. Gone with its runs on Thu 7 Jan 2027, 10:20');
  await pool.query('update loops set deleted_at = null');
  await expectShown('ended', 'Ended, its last day was Sun 31 Jan 2027');
  await pool.query('update loops set ended_at = null');
  await expectShown('waiting', WAITS);
  await pool.query("update loop_runs set state = 'running' where id = $1", [runId]);
  await expectShown('running', 'Running since Fri 1 Jan 2027, 09:00');
  await pool.query(
    "update loop_runs set state = 'ended', result = 'nothing', ended_at = now() where id = $1",
    [runId],
  );
  await expectShown('paused', 'Paused by you');
  await pool.query('update loops set paused_at = null, pause_reason = null');
  // A day on which it can still go on.
  await pool.query("update loops set last_day = '2027-02-28'");
  await expectShown('at_limit', AT_OWN_LIMIT);
  await pool.query('update loops set month_limit_usd = 6');
  await expectShown('due', 'Due since Fri 1 Jan 2027, 09:00');
  await pool.query('update loops set next_run_at = $1', [NOON]);
  await expectShown('coming_up', 'Next run Fri 1 Jan 2027, 12:00');
});

databaseTest(
  'a loop starts in a moment for a minute after it is due, unless something holds it up',
  async () => {
    const loopId = await addLoop('Free disk space');
    const dueSince = async (milliseconds: number) => {
      const nextRunAt = new Date(NOW.getTime() - milliseconds);
      await pool.query('update loops set next_run_at = $2 where id = $1', [loopId, nextRunAt]);
      const { state, stateLine } = await one(loopId);
      return `${state}: ${stateLine}`;
    };
    expect(await dueSince(-1)).toBe('coming_up: Next run Fri 1 Jan 2027, 10:20');
    expect(await dueSince(0)).toBe('due: Starts in a moment');
    expect(await dueSince(59_999)).toBe('due: Starts in a moment');
    expect(await dueSince(60_000)).toBe('due: Due since Fri 1 Jan 2027, 10:19');

    await addRun(await addLoop('Other'), { state: 'running' });
    expect(await dueSince(0)).toBe(
      'due: Due since Fri 1 Jan 2027, 10:20. It starts once what is under way has ended.',
    );
  },
);

databaseTest('the widest limit is the one that is named', async () => {
  const loopId = await addLoop('Free disk space', { last_day: '2027-02-28' });
  const stateLine = async () => (await one(loopId)).stateLine;
  await spend(loopId, 4.99);
  expect(await stateLine()).toBe('Next run Fri 1 Jan 2027, 12:00');
  await spend(loopId, 0.001);
  expect(await stateLine()).toBe(AT_OWN_LIMIT);
  await spend(await addLoop('Other'), 45.009);
  expect(await stateLine()).toBe('All loops are at their limit of $50.00. Goes on Mon 1 Feb 2027.');
  await addOwnersReply({ cost_usd: 150 });
  expect(await stateLine()).toBe('The month’s credit is used up. Goes on Mon 1 Feb 2027.');
});

databaseTest('a loop whose next time lies after its last day has no more runs', async () => {
  const NO_MORE = 'No more runs. Its last day is Sun 31 Jan 2027.';
  const NO_MORE_AT_LIMIT =
    'At its limit of $5.00. No more runs before its last day, Sun 31 Jan 2027.';
  const loopId = await addLoop('Free disk space', {
    next_run_at: kolkata('2027-01-31T23:59'),
  });
  const expectShown = async (state: string, stateLine: string) =>
    expect(await one(loopId)).toMatchObject({ state, stateLine });
  await expectShown('coming_up', 'Next run Sun 31 Jan 2027, 23:59');
  // The day begins by the clock of the loop, which is ahead of UTC.
  await pool.query('update loops set next_run_at = $1', [kolkata('2027-02-01T00:00')]);
  await expectShown('coming_up', NO_MORE);

  // At a limit the next month counts as well.
  await spend(loopId, 5);
  await expectShown('at_limit', NO_MORE_AT_LIMIT);
  await pool.query('update loops set next_run_at = $1', [NINE]);
  await expectShown('at_limit', NO_MORE_AT_LIMIT);
  await pool.query("update loops set last_day = '2027-02-01'");
  await expectShown('at_limit', AT_OWN_LIMIT);
  await pool.query('update loops set next_run_at = $1', [kolkata('2027-02-02T09:00')]);
  await expectShown(
    'at_limit',
    'At its limit of $5.00. No more runs before its last day, Mon 1 Feb 2027.',
  );

  await pool.query("update loops set paused_at = $1, pause_reason = 'owner'", [NINE]);
  await expectShown('paused', 'Paused by you');
});

databaseTest('a reserve is no limit on the page', async () => {
  const due = await addLoop('Due', { next_run_at: NINE });
  await spend(due, 1);
  const other = await addLoop('Other', { month_limit_usd: 50 });
  const { runId } = await addRun(other, { state: 'running', reserved_usd: 49 });
  const expectDue = async (stateLine: string) =>
    expect(await one(due)).toMatchObject({ state: 'due', stateLine, part: 'coming_up' });
  await expectDue(HELD_UP);

  await pool.query(
    `update loop_runs set state = 'ended', result = 'nothing', ended_at = now(),
       reserved_usd = null where id = $1`,
    [runId],
  );
  await expectDue('Due since Fri 1 Jan 2027, 09:00');

  // A reply of a chat has cost all that the credit still held, and its end is not stored yet.
  const running = { status: 'running', cost_usd: null, finished_at: null, cost_so_far_usd: 10 };
  const replyId = await addOwnersReply(running);
  await expectDue('Due since Fri 1 Jan 2027, 09:00');
  await pool.query('update messages set cost_so_far_usd = 199 where id = $1', [replyId]);
  await expectDue(HELD_UP);
});

databaseTest('the month of the limits and the cost of a loop', async () => {
  const loopId = await addLoop('Free disk space');
  await spend(loopId, 1, new Date('2026-12-31T23:59:59Z'));
  await spend(loopId, 2, new Date('2027-01-01T00:00:00Z'));
  const { chatId } = await addRun(loopId);
  await addReply(chatId, { cost_usd: 0.25 });
  await insert('side_calls', {
    chat_id: chatId,
    kind: 'explanation',
    model: 'haiku',
    cost_usd: 0.05,
    finished_at: NINE,
  });
  await addOwnersReply({ cost_usd: 7 });
  // What the removed run of another loop has left.
  await insert('side_calls', {
    kind: 'loop_run',
    model: 'haiku',
    cost_usd: 0.5,
    finished_at: NINE,
  });
  expect(await one(loopId)).toMatchObject({
    costLine: '$2.30 of $5.00 this month',
    monthLine: '$2.30 of $5.00',
    totalLine: '$3.30',
  });
  const { all, zoneLine } = await views.list();
  expect(all).toEqual({
    usedUsd: 2.8,
    limitUsd: 50,
    line: '$2.80 of $50.00 used this month. The next month starts on Mon 1 Feb 2027.',
  });
  expect((await one(loopId)).monthUsedUsd).toBeCloseTo(2.3);
  expect(zoneLine).toBe('Times are Kolkata time.');

  for (const column of ['ended_at', 'deleted_at']) {
    await pool.query(`update loops set ${column} = $1`, [daysAgo(1)]);
    expect((await one(loopId)).costLine).toBe('$3.30 in all');
  }
});

databaseTest('the facts of one loop, and what it said last', async () => {
  const loopId = await addLoop('Free disk space', { made_beside_other_text: true, version: 3 });
  const row = {
    id: loopId,
    name: 'Free disk space',
    part: 'coming_up',
    state: 'coming_up',
    pauseReason: null,
    stateLine: 'Next run Fri 1 Jan 2027, 12:00',
    pausedLine: null,
    lastLine: 'No run yet',
    costLine: '$0.00 of $5.00 this month',
    waitingRunId: null,
    runningRunId: null,
    unreadRunId: null,
    isLastLineUnread: false,
  };
  const facts = {
    task: 'Look at each disk.\nTell me which is nearly full.',
    when: { kind: 'interval', minutes: 180 },
    model: 'haiku',
    monthLimitUsd: 5,
    monthUsedUsd: 0,
    lastDay: '2027-01-31',
    version: 3,
    madeBesideOtherText: true,
    whenLine: 'Every 3 hours',
    monthLine: '$0.00 of $5.00',
    totalLine: '$0.00',
    lastDayLine: 'Sun 31 Jan 2027',
    saidLast: null,
  };
  expect(await one(loopId)).toEqual({ ...row, ...facts });
  expect((await views.list()).loops).toEqual([row]);

  const { runId } = await addRun(loopId, saying('Disk C is nearly full'));
  const unread = {
    lastLine: 'Fri 1 Jan 2027, 09:00: Disk C is nearly full',
    unreadRunId: runId,
    isLastLineUnread: true,
    saidLast: { runId, timeLine: 'Fri 1 Jan 2027, 09:00', words: 'Disk C is nearly full' },
  };
  expect(await one(loopId)).toMatchObject(unread);

  // A later run has nothing to say, and one more goes on. The words stay unread.
  await addRun(loopId, { started_at: kolkata('2027-01-01T10:00') });
  await addRun(loopId, { state: 'running' });
  expect(await one(loopId)).toMatchObject({
    ...unread,
    part: 'for_you',
    state: 'running',
    lastLine: 'Fri 1 Jan 2027, 10:00: nothing to say',
    isLastLineUnread: false,
  });
});

// What the page offers follows from these two alone.
databaseTest('offers by state', async () => {
  const offered: [string, Record<string, unknown>, string | undefined, string, string | null][] = [
    ['coming up', {}, undefined, 'coming_up', null],
    ['waiting', {}, 'waiting', 'waiting', null],
    ['running', {}, 'running', 'running', null],
    ['paused, a run goes on', paused('owner'), 'running', 'running', 'owner'],
    ['paused', paused('owner'), undefined, 'paused', 'owner'],
    ['paused after failures', paused('failures'), undefined, 'paused', 'failures'],
    ['beside other text', paused('other_text'), undefined, 'paused', 'other_text'],
    ['ended', { ended_at: daysAgo(1) }, undefined, 'ended', null],
    ['deleted', { deleted_at: daysAgo(1) }, undefined, 'deleted', null],
  ];
  for (const [name, changes, runState, state, pauseReason] of offered) {
    const loopId = await addLoop(name, changes);
    if (runState) await addRun(loopId, { state: runState });
    expect(await one(loopId), name).toMatchObject({ state, pauseReason });
  }
});

databaseTest('100 and one more', async () => {
  const loopId = await addLoop('Free disk space');
  expect(await runsOf(loopId)).toEqual({ runs: [], hasMore: false });
  await addRun(await addLoop('Other'));
  const ids: string[] = [];
  for (let count = 0; count < 100; count++) ids.unshift((await addRun(loopId)).runId);
  const first = await runsOf(loopId);
  expect(first.runs.map(({ id }) => id)).toEqual(ids);
  expect(first.hasMore).toBe(false);

  ids.unshift((await addRun(loopId)).runId);
  const newest = await runsOf(loopId);
  expect(newest.runs.map(({ id }) => id)).toEqual(ids.slice(0, 100));
  expect(newest.hasMore).toBe(true);
  const older = await runsOf(loopId, ids[99]);
  expect(older.runs.map(({ id }) => id)).toEqual(ids.slice(100));
  expect(older.hasMore).toBe(false);
});

databaseTest('the rows of the runs and what each cost', async () => {
  const loopId = await addLoop('Free disk space');
  const timeLine = 'Fri 1 Jan 2027, 09:00';

  // The stop of the server caught it before its first step.
  await addRun(loopId, { result: 'server_stopped' });
  const unknown = await addRun(loopId);
  await addReply(unknown.chatId, { cost_usd: null });
  const free = await addRun(loopId);
  await addReply(free.chatId, { cost_usd: 0 });
  const estimated = await addRun(loopId, { result: 'failed' });
  await addReply(estimated.chatId, { cost_usd: 0.01 });
  await addReply(estimated.chatId, { status: 'failed', cost_usd: 0.02, cost_is_estimate: true });
  const tooLong = await addRun(loopId, { result: 'failed' });
  await addReply(tooLong.chatId, { status: 'stopped', text: '' });
  const explained = await addRun(loopId, saying('Done'));
  await addReply(explained.chatId);
  await insert('side_calls', {
    chat_id: explained.chatId,
    kind: 'explanation',
    model: 'haiku',
    cost_usd: 0.05,
  });
  await addReply((await addRun(loopId, { state: 'waiting' })).chatId);

  const { runs } = await runsOf(loopId);
  expect(runs.map(({ id, ...row }) => row)).toEqual([
    {
      timeLine,
      state: 'waiting',
      result: null,
      resultLine: 'A command waits for your answer',
      costLine: null,
    },
    { timeLine, state: 'ended', result: 'said', resultLine: 'Done', costLine: '$0.15' },
    { timeLine, state: 'ended', result: 'failed', resultLine: 'Failed', costLine: '$0.10' },
    {
      timeLine,
      state: 'ended',
      result: 'failed',
      resultLine: 'Failed. The reply broke off.',
      costLine: 'about $0.03',
    },
    {
      timeLine,
      state: 'ended',
      result: 'nothing',
      resultLine: 'Nothing to say',
      // It called the model, so it was not free as a run without a reply is.
      costLine: 'under $0.01',
    },
    {
      timeLine,
      state: 'ended',
      result: 'nothing',
      resultLine: 'Nothing to say',
      costLine: 'Cost not known',
    },
    {
      timeLine,
      state: 'ended',
      result: 'server_stopped',
      resultLine: 'Cut off when the server stopped',
      costLine: '$0.00',
    },
  ]);
  await pool.query("update loop_runs set state = 'running' where state = 'waiting'");
  expect((await runsOf(loopId)).runs[0]).toMatchObject({ state: 'running', resultLine: 'Running' });
});

databaseTest('a run that was cut off names the limit that it reached', async () => {
  const loopId = await addLoop('Free disk space');
  const cutOff = async (costUsd: number, endedAt: Date) => {
    const { chatId } = await addRun(loopId, { result: 'limit', ended_at: endedAt });
    await addReply(chatId, { cost_usd: costUsd, finished_at: endedAt });
  };
  const newestLine = async () => (await runsOf(loopId)).runs[0]?.resultLine;
  await spend(await addLoop('Other'), 46);
  await cutOff(4, daysAgo(0.01));
  expect(await newestLine()).toBe('Cut off at the limit of $50.00');
  // What other loops cost later does not count for it.
  await pool.query('update loop_settings set all_limit_usd = 60');
  await spend(await addLoop('Later'), 20, NOW);
  expect(await newestLine()).toBe('Cut off at the limit');
  await pool.query('update loop_settings set all_limit_usd = 200');
  await cutOff(1, NOW);
  expect(await newestLine()).toBe('Cut off at the limit of $5.00');
  await pool.query('update loops set month_limit_usd = 9');
  expect(await newestLine()).toBe('Cut off at the limit');
  await addOwnersReply({ cost_usd: 129 });
  expect(await newestLine()).toBe('Cut off at the limit of $200.00');
});

databaseTest('a run with its lines', async () => {
  const loopId = await addLoop('Free disk space');
  const broken = await addRun(loopId, { result: 'failed' });
  const failed = { status: 'failed', cost_usd: 0.03, cost_is_estimate: true };
  await addReply(broken.chatId, failed);
  const markerLine = 'Run of Fri 1 Jan 2027, 09:00';
  expect(await views.run(loopId, broken.runId)).toEqual({
    chatId: broken.chatId,
    markerLine,
    state: 'ended',
    result: 'failed',
    statusLine: 'Failed. The reply broke off.',
    costLine: 'About $0.03',
  });
  const said = await addRun(loopId, saying('Done'));
  await addReply(said.chatId, { cost_is_estimate: true });
  expect(await views.run(loopId, said.runId)).toEqual({
    chatId: said.chatId,
    markerLine,
    state: 'ended',
    result: 'said',
    statusLine: null,
    costLine: 'about $0.10',
  });
  const waiting = await addRun(loopId, { state: 'waiting' });
  expect(await views.run(loopId, waiting.runId)).toEqual({
    chatId: waiting.chatId,
    markerLine,
    state: 'waiting',
    result: null,
    statusLine: null,
    costLine: null,
  });
});

databaseTest('a run of another loop', async () => {
  const noRun = { refused: 'unknown_run', sentence: 'This run does not exist.' };
  const noLoop = { refused: 'unknown_loop', sentence: 'This loop does not exist.' };
  const loopId = await addLoop('Free disk space');
  const { runId } = await addRun(await addLoop('Other'));
  expect(await views.run(loopId, runId)).toEqual(noRun);
  expect(await views.run(loopId, '999')).toEqual(noRun);
  expect(await views.run('999', runId)).toEqual(noLoop);
  expect(await views.markRead(loopId, runId)).toEqual(noRun);

  // It is removed soon after its 7 days, and is no longer shown until then.
  await pool.query('update loops set deleted_at = $2 where id = $1', [loopId, daysAgo(7)]);
  const gone = await addRun(loopId);
  expect(await views.one(loopId)).toEqual(noLoop);
  expect(await views.runs(loopId)).toEqual(noLoop);
  expect(await views.run(loopId, gone.runId)).toEqual(noLoop);
  expect(await views.markRead(loopId, gone.runId)).toEqual(noLoop);
});

databaseTest('each read has one moment', async () => {
  const loopId = await addLoop('Free disk space', { month_limit_usd: 50, last_day: '2027-03-31' });
  await spend(loopId, 50);
  const MONTH_ENDS = new Date('2027-02-01T00:00:00Z').getTime();
  let calls = 0;
  const now = () => new Date(calls++ === 0 ? MONTH_ENDS - 1 : MONTH_ENDS);
  const moving = createLoopViews({ pool, credit: CREDIT, now });
  const atLimit = {
    state: 'at_limit',
    stateLine: 'All loops are at their limit of $50.00. Goes on Mon 1 Feb 2027.',
    costLine: '$50.00 of $50.00 this month',
  };
  expect(await moving.list()).toMatchObject({ loops: [atLimit], all: { usedUsd: 50 } });
  calls = 0;
  expect(await moving.one(loopId)).toMatchObject(atLimit);
});

databaseTest('the times of a run are those of its loop', async () => {
  const loopId = await addLoop('Free disk space', { time_zone: 'Europe/Berlin' });
  const { runId } = await addRun(loopId);
  const time = 'Fri 1 Jan 2027, 04:30';
  expect((await runsOf(loopId)).runs).toMatchObject([{ timeLine: time }]);
  expect(await views.run(loopId, runId)).toMatchObject({ markerLine: `Run of ${time}` });
  expect((await one(loopId)).lastLine).toBe(`${time}: nothing to say`);
});

/** Each loop has as many runs with a reply each, over a year, and its last one was cut off. */
async function addManyRuns(loopCount: number, runCount: number) {
  await pool.query(
    `insert into loops (name, task, when_kind, last_day, next_run_at, made_at)
     select 'Loop ' || number, 'Look', 'self', '2027-12-31', $1, $1
     from generate_series(1, $2) as number`,
    [NOON, loopCount],
  );
  await pool.query(
    `insert into chats (loop_id)
     select loops.id from generate_series(1, $1), loops`,
    [runCount],
  );
  await pool.query(
    `insert into loop_runs (loop_id, chat_id, started_at, ended_at, state, result, words)
     select loop_id, id, ended_at, ended_at, 'ended',
       case when is_last then 'limit' else 'said' end, case when not is_last then 'Done' end
     from (
       select id, loop_id, row_number() over by_loop = $2 as is_last,
         $1::timestamptz - (($2 - row_number() over by_loop) * 365.0 / $2) * interval '1 day'
           as ended_at
       from chats window by_loop as (partition by loop_id order by id)
     ) as numbered`,
    [NINE, runCount],
  );
  await pool.query(
    `insert into messages (chat_id, role, status, text, cost_usd, finished_at)
     select chat_id, 'assistant', 'done', 'Done', 0.001, ended_at from loop_runs`,
  );
  await pool.query('analyze');
}

databaseTest('a list of 50 loops with 4,000 runs each', { timeout: 120_000 }, async () => {
  await addManyRuns(50, 4_000);
  // The first reads can be slow while the disk still writes what was added.
  const { loops } = await vi.waitFor(() => views.list(), { timeout: 20_000, interval: 500 });
  expect(loops).toHaveLength(50);
  for (const loop of loops) {
    expect(loop).toMatchObject({
      part: 'for_you',
      lastLine: 'Fri 1 Jan 2027, 09:00: cut off at the limit',
      isLastLineUnread: false,
    });
  }
  expect((await one(loops[0]?.id ?? '')).totalLine).toBe('$4.00');
});

databaseTest('reading the words under a limit leaves the limit to be told', async () => {
  const loopId = await addLoop('Free disk space');
  const said = await addRun(loopId, { result: 'said', words: 'Disk C is nearly full' });
  const cut = await addRun(loopId, { result: 'limit' });
  const note = (runId: string) =>
    pool.query("update loops set tell_kind = 'limit', tell_run_id = $1", [runId]);
  const readKind = async () => (await pool.query('select tell_kind from loops')).rows[0].tell_kind;
  await note(said.runId);
  expect(await views.markRead(loopId, said.runId)).toBeUndefined();
  expect(await readKind()).toBe('limit');
  // The page of the run that was cut off names the limit.
  for (const runId of [cut.runId, said.runId]) {
    await note(runId);
    expect(await views.markRead(loopId, cut.runId)).toBeUndefined();
    expect(await readKind()).toBeNull();
  }

  // What was said before it is unread, so it is still to be told.
  await pool.query('update loop_runs set read_at = null');
  await note(said.runId);
  await views.markRead(loopId, cut.runId);
  expect(await readKind()).toBe('said');

  // An older run that was cut off names an older limit.
  const newer = await addRun(loopId, { result: 'said', words: 'Disk D is nearly full' });
  await note(newer.runId);
  await views.markRead(loopId, cut.runId);
  expect(await readKind()).toBe('limit');
});
