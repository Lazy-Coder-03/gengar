import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { LoopWhen } from './loop-when.ts';
import { createLoops, type Loop, type LoopWish } from './loops.ts';
import { applyMigrations } from './migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}:00+05:30`);
// A Friday.
const NOW = kolkata('2027-01-01T10:20');

const everyThreeHours: LoopWhen = { kind: 'interval', minutes: 180 };
const daily: LoopWhen = { kind: 'times', timeOfDay: '09:00', repeat: 'day' };
const diskSpace: LoopWish = {
  name: 'Free disk space',
  task: 'Look at each disk.\nTell me which is nearly full.',
  when: everyThreeHours,
  model: 'haiku',
  monthLimitUsd: 5,
  lastDay: '2027-01-31',
};

let pool: Pool;
let dropSchema: () => Promise<void>;
let clock: Date;
let loops: ReturnType<typeof createLoops>;

beforeEach(async () => {
  clock = NOW;
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  loops = createLoops({ pool, now: () => clock, creditSizeUsd: 100 });
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

function accepted<Outcome extends object>(outcome: Outcome): Exclude<Outcome, { refused: string }> {
  if ('refused' in outcome) throw new Error(`Refused: ${JSON.stringify(outcome)}`);
  return outcome as Exclude<Outcome, { refused: string }>;
}

const make = async (changes: Partial<LoopWish & { createId: string }> = {}) =>
  accepted(await loops.make({ ...diskSpace, ...changes })).loop;

const change = async ({ id, version }: Loop, changes: Partial<LoopWish>) =>
  accepted(await loops.change(id, { ...diskSpace, ...changes, version }));

async function readRow(id: string) {
  const { rows } = await pool.query('select * from loops where id = $1', [id]);
  return rows[0];
}

async function countLoops(): Promise<number> {
  const { rows } = await pool.query('select count(*)::int as count from loops');
  return rows[0].count;
}

const addFillers = (count: number) =>
  pool.query(
    `insert into loops (name, task, when_kind, last_day, next_run_at, made_at)
     select 'Filler', 'Nothing', 'self', '2027-01-31', $1, $1 from generate_series(1, $2)`,
    [NOW, count],
  );

const setLimitForAll = (dollars: number) =>
  pool.query('update loop_settings set all_limit_usd = $1', [dollars]);

const wrongField = (sentence: string) => ({ refused: 'wrong_field', sentence });
const TOO_MANY = {
  refused: 'not_possible',
  sentence: 'There are 50 loops already. Delete one first.',
};
const HAS_ENDED = {
  refused: 'not_possible',
  sentence: 'This loop has ended or was deleted. Set it again first.',
};

databaseTest('a loop is made with its fields, and runs at once', async () => {
  const outcome = accepted(await loops.make({ ...diskSpace, name: ' Free disk space ' }));
  expect(outcome).toEqual({
    isNew: true,
    loop: {
      ...diskSpace,
      id: expect.stringMatching(/^\d+$/),
      timeZone: 'Asia/Kolkata',
      nextRunAt: NOW,
      pausedAt: null,
      pauseReason: null,
      endedAt: null,
      deletedAt: null,
      version: 1,
      madeBesideOtherText: false,
    },
  });
  expect(await readRow(outcome.loop.id)).toMatchObject({ made_at: NOW, create_id: null });
});

databaseTest.each<[string, LoopWhen, Date]>([
  ['an interval', everyThreeHours, NOW],
  ['its own pace', { kind: 'self' }, NOW],
  ['every day', daily, kolkata('2027-01-02T09:00')],
  [
    'weekdays',
    { kind: 'times', timeOfDay: '09:00', repeat: 'week', weekDays: [1, 5] },
    kolkata('2027-01-04T09:00'),
  ],
  [
    'a day of the month',
    { kind: 'times', timeOfDay: '09:00', repeat: 'month', monthDay: 31 },
    kolkata('2027-01-31T09:00'),
  ],
])('a when is stored whole: %s', async (_name, when, nextRunAt) => {
  const loop = await make({ when });
  expect(loop).toMatchObject({ when, nextRunAt });
  // The same when again is no change of it.
  clock = new Date(NOW.getTime() + HOUR);
  expect(await change(loop, { when })).toMatchObject({ when, nextRunAt });
});

databaseTest('weekdays are kept once each and in order', async () => {
  const weekly = { kind: 'times', timeOfDay: '09:00', repeat: 'week' } as const;
  const loop = await make({ when: { ...weekly, weekDays: [5, 1, 5] } });
  expect(loop.when).toEqual({ ...weekly, weekDays: [1, 5] });
});

databaseTest('made once', async () => {
  const createId = randomUUID();
  const first = await make({ createId });
  // Sent again after a change of the loop and after its last day, it is still the first one.
  const changed = await change(first, { name: 'Disks' });
  clock = kolkata('2027-02-01T10:20');
  const again = await loops.make({ ...diskSpace, createId });
  expect(again).toEqual({ loop: changed, isNew: false });

  for (let round = 0; round < 20; round++) {
    clock = NOW;
    const wish = { ...diskSpace, createId: randomUUID() };
    const both = await Promise.all([loops.make(wish), loops.make(wish)]);
    const [one, other] = both.map(accepted);
    expect(one?.loop).toEqual(other?.loop);
    expect([one?.isNew, other?.isNew].sort()).toEqual([false, true]);
  }
  expect(await countLoops()).toBe(21);
});

databaseTest('the 51st loop', async () => {
  const createId = randomUUID();
  const first = await make({ createId });
  const ended = await make();
  const deleted = await make();
  await pool.query('update loops set ended_at = $1 where id = $2', [NOW, ended.id]);
  accepted(await loops.delete(deleted.id));
  await addFillers(48);
  // The ended and the deleted one do not count, so this is the 50th.
  await make();

  expect(await loops.make(diskSpace)).toEqual(TOO_MANY);
  expect(await loops.setAgain(ended.id, diskSpace)).toEqual(TOO_MANY);
  expect(await loops.setAgain(deleted.id, diskSpace)).toEqual(TOO_MANY);
  // One that is there already is found, changed and deleted as ever.
  expect(accepted(await loops.make({ ...diskSpace, createId }))).toMatchObject({ isNew: false });
  await change(first, { name: 'Disks' });
  accepted(await loops.delete(first.id));
  accepted(await loops.setAgain(ended.id, diskSpace));
  expect(await loops.make(diskSpace)).toEqual(TOO_MANY);
});

databaseTest('two at the limit', async () => {
  await addFillers(49);
  // With every connection open already, the two run at once and not one after another.
  await Promise.all(Array.from({ length: 8 }, () => pool.query('select pg_sleep(0.1)')));
  for (let round = 0; round < 20; round++) {
    const outcomes = await Promise.all([loops.make(diskSpace), loops.make(diskSpace)]);
    expect(outcomes).toContainEqual(TOO_MANY);
    expect(await countLoops()).toBe(50);
    await pool.query("delete from loops where name <> 'Filler'");
  }

  const ended = await make();
  await pool.query('update loops set ended_at = $1 where id = $2', [NOW, ended.id]);
  const outcomes = await Promise.all([loops.setAgain(ended.id, diskSpace), loops.make(diskSpace)]);
  expect(outcomes).toContainEqual(TOO_MANY);
  expect(outcomes.filter((outcome) => 'refused' in outcome)).toHaveLength(1);
});

databaseTest('limits at their edges', async () => {
  const over = (dollars: string) =>
    wrongField(`That is over the limit for all loops, $${dollars}.`);
  const notWhole = wrongField('The limit of a month is in whole dollars, from $1.00.');
  const tryLimit = async (monthLimitUsd: number) => {
    const made = await loops.make({ ...diskSpace, monthLimitUsd });
    return 'refused' in made ? made : made.loop.monthLimitUsd;
  };
  expect(await tryLimit(1)).toBe(1);
  expect(await tryLimit(50)).toBe(50);
  expect(await tryLimit(51)).toEqual(over('50.00'));
  for (const limit of [0, -1, 0.99, 1.5, Number.NaN])
    expect(await tryLimit(limit)).toEqual(notWhole);

  await setLimitForAll(10);
  expect(await tryLimit(10)).toBe(10);
  expect(await tryLimit(11)).toEqual(over('10.00'));
  // All loops together can never use more than the credit has.
  await setLimitForAll(200);
  expect(await tryLimit(100)).toBe(100);
  expect(await tryLimit(101)).toEqual(over('100.00'));
});

databaseTest('last day at its edges', async () => {
  // In Kolkata it is the 2nd already, and in UTC still the 1st.
  clock = new Date('2027-01-01T20:00:00Z');
  const tryDay = async (lastDay: string) => {
    const made = await loops.make({ ...diskSpace, lastDay });
    return 'refused' in made ? made.sentence : made.loop.lastDay;
  };
  expect(await tryDay('2027-01-01')).toBe('The last day has passed.');
  expect(await tryDay('2027-01-02')).toBe('2027-01-02');
  // 365 and 366 days from today.
  expect(await tryDay('2028-01-02')).toBe('2028-01-02');
  expect(await tryDay('2028-01-03')).toBe('The last day is more than a year ahead.');
  for (const day of ['2027-02-30', '2027-13-01', '0000-01-01', '2027-1-31', '']) {
    expect(await tryDay(day), day).toBe('This last day does not exist.');
  }
});

databaseTest('a loop has a run by its last day', async () => {
  const late = wrongField('It would not run before its last day is over.');
  const lateForKept = wrongField(
    'It would not run again before its last day is over. To end it now, delete it.',
  );
  const dailyAt = (timeOfDay: string): LoopWhen => ({ ...daily, timeOfDay });
  const weekly: LoopWhen = { ...daily, repeat: 'week', weekDays: [4] };
  const wish = { ...diskSpace, lastDay: '2027-01-01' };
  expect(await loops.make({ ...wish, when: daily })).toEqual(late);
  expect(await loops.make({ ...wish, when: weekly, lastDay: '2027-01-06' })).toEqual(late);
  await make({ ...wish, when: weekly, lastDay: '2027-01-07' });
  await make({ ...wish, when: { kind: 'self' } });
  const kept = await make({ ...wish, when: dailyAt('10:21') });

  // A new when, or an earlier last day under the when it has.
  const edit = { ...wish, version: kept.version, when: dailyAt('10:20') };
  expect(await loops.change(kept.id, edit)).toEqual(lateForKept);
  const coming = await make({ ...wish, when: daily, lastDay: '2027-01-02' });
  const shorter = { ...wish, version: coming.version, when: daily };
  expect(await loops.change(coming.id, shorter)).toEqual(lateForKept);

  // After its last run it can still get another name.
  await pool.query('update loops set next_run_at = $2 where id = $1', [
    kept.id,
    kolkata('2027-01-02T10:21'),
  ]);
  const renamed = { ...wish, version: kept.version, when: dailyAt('10:21'), name: 'Free memory' };
  expect(await loops.change(kept.id, renamed)).toMatchObject({ name: 'Free memory' });

  await loops.delete(kept.id);
  expect(await loops.setAgain(kept.id, { ...wish, when: dailyAt('10:20') })).toEqual(late);
  expect(await loops.setAgain(kept.id, { ...wish, when: dailyAt('10:21') })).toMatchObject({
    deletedAt: null,
  });
});

databaseTest('the last day is a day of the zone', async () => {
  // 03:00 of the 2nd in Kolkata, when it is still the 1st in UTC.
  const wish = { ...diskSpace, when: { ...daily, timeOfDay: '03:00' } };
  expect(await loops.make({ ...wish, lastDay: '2027-01-01' })).toMatchObject({
    refused: 'wrong_field',
  });
  const { nextRunAt } = await make({ ...wish, lastDay: '2027-01-02' });
  expect(nextRunAt).toEqual(new Date('2027-01-01T21:30:00Z'));
});

databaseTest('a wrong field is refused at a make, an edit and a set again', async () => {
  const kept = await make();
  const deleted = await make();
  await loops.delete(deleted.id);
  const before = await pool.query('select * from loops order by id');
  const cases: [Partial<Record<keyof LoopWish, unknown>>, string][] = [
    [{ name: '' }, 'The loop has no name.'],
    [
      { name: 'Free\u200bdisk' },
      'The name holds a hidden character that shows nothing. Leave it out.',
    ],
    [{ task: 'x'.repeat(2001) }, 'The task is longer than 2,000 characters. Shorten it.'],
    [
      { when: { kind: 'interval', minutes: 45 } },
      'The interval is 15 or 30 minutes, or 1, 2, 3, 6 or 12 hours.',
    ],
    [{ model: 'other' }, 'The model is Haiku, Sonnet, Opus or Fable.'],
    [{ monthLimitUsd: 51 }, 'That is over the limit for all loops, $50.00.'],
    [{ lastDay: '2026-12-31' }, 'The last day has passed.'],
  ];
  for (const [wrong, sentence] of cases) {
    const wish = { ...diskSpace, ...wrong } as LoopWish;
    expect(await loops.make(wish)).toEqual(wrongField(sentence));
    expect(await loops.change(kept.id, { ...wish, version: 1 })).toEqual(wrongField(sentence));
    expect(await loops.setAgain(deleted.id, wish)).toEqual(wrongField(sentence));
  }
  expect((await pool.query('select * from loops order by id')).rows).toEqual(before.rows);
});

databaseTest('each of the four models', async () => {
  for (const model of ['haiku', 'sonnet', 'opus', 'fable'] as const) {
    expect((await make({ model })).model).toBe(model);
  }
});

databaseTest('edit changes the fields, and the next run only with the when', async () => {
  const loop = await make();
  clock = new Date(NOW.getTime() + HOUR);
  const fields = {
    name: 'Disks',
    task: 'Look at the disks.',
    model: 'opus',
    monthLimitUsd: 20,
    lastDay: '2027-02-28',
  } as const;
  const changed = await change(loop, fields);
  expect(changed).toEqual({ ...loop, ...fields, version: 2 });
  expect(changed.nextRunAt).toEqual(NOW);

  const atNine = await change(changed, { when: daily });
  expect(atNine).toMatchObject({ when: daily, version: 3, nextRunAt: kolkata('2027-01-02T09:00') });
  const everyHour = await change(atNine, { when: { kind: 'interval', minutes: 60 } });
  expect(everyHour).toMatchObject({ version: 4, nextRunAt: clock });
});

/** As a loop stands that was made in a chat with text of others. */
const markBesideOtherText = (id: string) =>
  pool.query(
    `update loops set paused_at = $1, pause_reason = 'other_text', made_beside_other_text = true
     where id = $2`,
    [NOW, id],
  );

databaseTest('a save on the page confirms the words, and the loop stays paused', async () => {
  for (const changes of [{}, { task: 'Another one', when: daily }]) {
    const loop = await make();
    await markBesideOtherText(loop.id);
    const confirmed = { pausedAt: NOW, pauseReason: 'other_text', madeBesideOtherText: false };
    expect(await change(loop, changes)).toMatchObject({ ...changes, ...confirmed });

    await markBesideOtherText(loop.id);
    await loops.delete(loop.id);
    const again = await loops.setAgain(loop.id, { ...diskSpace, ...changes });
    expect(again).toMatchObject({ ...changes, ...confirmed, deletedAt: null });
  }
});

databaseTest('resume confirms the words, and pause and delete do not', async () => {
  const { id } = await make();
  await markBesideOtherText(id);
  expect(await loops.pause(id)).toMatchObject({ madeBesideOtherText: true });
  expect(await loops.resume(id)).toMatchObject({ pausedAt: null, madeBesideOtherText: false });

  await pool.query('update loops set made_beside_other_text = true');
  expect(await loops.pause(id)).toMatchObject({ pausedAt: NOW, madeBesideOtherText: true });
  expect(await loops.delete(id)).toMatchObject({ deletedAt: NOW, madeBesideOtherText: true });
});

const TELL_KINDS = ['said', 'waits', 'limit', 'ended', 'paused'];

databaseTest.each<[string, string, (loop: Loop) => Promise<unknown>, string[]]>([
  ['an edit', 'ended_at = null', (loop) => change(loop, {}), TELL_KINDS],
  ['a pause', 'ended_at = null', ({ id }) => loops.pause(id), TELL_KINDS],
  [
    'a resume',
    "paused_at = now(), pause_reason = 'failures'",
    ({ id }) => loops.resume(id),
    ['said', 'waits', 'limit', 'ended'],
  ],
  ['a delete', 'ended_at = null', ({ id }) => loops.delete(id), []],
  [
    'a set again of an ended one',
    'ended_at = now()',
    ({ id }) => loops.setAgain(id, diskSpace),
    ['said', 'paused'],
  ],
])('what is still to be told after %s', async (_name, before, act, staying) => {
  for (const kind of TELL_KINDS) {
    const loop = await make();
    await pool.query(
      `update loops set ${before}, tell_kind = $1, tell_run_id = 7, told_at = $2 where id = $3`,
      [kind, NOW, loop.id],
    );
    accepted((await act(loop)) as object);
    expect(await readRow(loop.id), kind).toMatchObject({
      tell_kind: staying.includes(kind) ? kind : null,
      tell_run_id: '7',
      told_at: NOW,
    });
  }
});

databaseTest('a limit that a delete ends untold does not count as told', async () => {
  const cases = [
    { kind: 'limit', toldAt: null, counts: false },
    { kind: 'limit', toldAt: NOW, counts: true },
    // As after the owner read the run that was cut off.
    { kind: null, toldAt: null, counts: true },
  ];
  for (const { kind, toldAt, counts } of cases) {
    const { id } = await make();
    await pool.query(
      "update loops set tell_kind = $1, limit_told_for = '2027-01-01', told_at = $2 where id = $3",
      [kind, toldAt, id],
    );
    await loops.delete(id);
    expect((await readRow(id)).limit_told_for !== null, `${kind}, ${toldAt}`).toBe(counts);
  }
});

databaseTest('several spaces in a row are one in a name, and stay in a task', async () => {
  const text = `Free${' '.repeat(60)}disk  space`;
  const loop = await make({ name: text, task: text });
  expect(loop).toMatchObject({ name: 'Free disk space', task: text });
  const changed = accepted(await change(loop, { name: 'Full   disk', task: text }));
  expect(changed).toMatchObject({ name: 'Full disk', task: text });
});

const CHANGED_MEANWHILE = {
  refused: 'changed_meanwhile',
  sentence: 'Not saved. This loop was changed meanwhile.',
};

databaseTest('changed meanwhile', async () => {
  const loop = await make();
  const edit = (name: string, version: number) =>
    loops.change(loop.id, { ...diskSpace, name, version });
  const second = accepted(await edit('Second', 1));
  for (const version of [0, 1, 3]) {
    expect(await edit('Third', version)).toEqual(CHANGED_MEANWHILE);
  }
  expect(await readRow(loop.id)).toMatchObject({ name: 'Second', version: 2 });
  expect(accepted(await edit('Third', second.version)).version).toBe(3);

  // Of two edits at once of the same version one is refused.
  for (let version = 3; version < 23; version++) {
    const both = await Promise.all([edit('One', version), edit('Other', version)]);
    expect(both).toContainEqual(CHANGED_MEANWHILE);
    expect(both).toContainEqual(expect.objectContaining({ version: version + 1 }));
  }
});

databaseTest('a change that is sent again is saved already', async () => {
  const loop = await make();
  const wish: LoopWish = {
    ...diskSpace,
    name: ' Disks ',
    when: { kind: 'times', timeOfDay: '09:00', repeat: 'week', weekDays: [5, 1, 5] },
  };
  const changed = accepted(await loops.change(loop.id, { ...wish, version: 1 }));
  clock = new Date(NOW.getTime() + 5 * DAY);
  expect(await loops.change(loop.id, { ...wish, version: 1 })).toEqual(changed);
  // Its last day can have passed since the first request.
  clock = kolkata('2027-02-01T00:00');
  expect(await loops.change(loop.id, { ...wish, version: 1 })).toEqual(changed);

  const others: Partial<LoopWish>[] = [
    { name: 'Disk' },
    { task: 'Look' },
    { when: daily },
    { model: 'opus' },
    { monthLimitUsd: 6 },
    { lastDay: '2027-01-30' },
  ];
  for (const other of others) {
    const outcome = await loops.change(loop.id, { ...wish, ...other, version: 1 });
    expect(outcome, JSON.stringify(other)).toEqual(CHANGED_MEANWHILE);
  }
  // The same words that another change has set since are no repeat of this one.
  for (const version of [0, 3]) {
    expect(await loops.change(loop.id, { ...wish, version })).toEqual(CHANGED_MEANWHILE);
  }
  await pool.query('update loops set made_beside_other_text = true');
  expect(await loops.change(loop.id, { ...wish, version: 1 })).toEqual(CHANGED_MEANWHILE);
});

databaseTest('a set again that is sent again is done already', async () => {
  const loop = await make();
  await loops.delete(loop.id);
  const wish = { ...diskSpace, name: 'Disks' };
  const again = accepted(await loops.setAgain(loop.id, wish));
  clock = new Date(NOW.getTime() + HOUR);
  expect(await loops.setAgain(loop.id, wish)).toEqual(again);
  await pool.query('update loops set made_beside_other_text = true');
  expect(await loops.setAgain(loop.id, wish)).toMatchObject({ refused: 'not_possible' });
});

databaseTest('pause', async () => {
  const loop = await make();
  clock = new Date(NOW.getTime() + HOUR);
  const paused = accepted(await loops.pause(loop.id));
  expect(paused).toEqual({ ...loop, pausedAt: clock, pauseReason: 'owner' });
  clock = new Date(NOW.getTime() + 2 * HOUR);
  expect(await loops.pause(loop.id)).toEqual(paused);

  // One that waits for the owner to read its task still says so.
  await pool.query("update loops set pause_reason = 'other_text'");
  expect(await loops.pause(loop.id)).toMatchObject({ pauseReason: 'other_text' });
});

databaseTest.each<[string, LoopWhen, () => Date]>([
  ['an interval at once', everyThreeHours, () => clock],
  ['its own pace at once', { kind: 'self' }, () => clock],
  ['a set time at its next time', daily, () => kolkata('2027-01-04T09:00')],
])('resume: %s', async (_name, when, nextRunAt) => {
  const loop = await make({ when });
  await loops.pause(loop.id);
  await pool.query("update loops set failed_in_a_row = 3, pause_reason = 'failures'");
  clock = kolkata('2027-01-03T10:20');
  const resumed = accepted(await loops.resume(loop.id));
  expect(resumed).toEqual({ ...loop, nextRunAt: nextRunAt() });
  expect(await readRow(loop.id)).toMatchObject({ failed_in_a_row: 0 });
});

databaseTest('resume: one that is not paused keeps its next run', async () => {
  const loop = await make();
  await pool.query('update loops set failed_in_a_row = 2');
  clock = new Date(NOW.getTime() + HOUR);
  expect(await loops.resume(loop.id)).toEqual(loop);
  expect(await readRow(loop.id)).toMatchObject({ failed_in_a_row: 2 });
});

databaseTest('delete', async () => {
  const loop = await make();
  const deleted = accepted(await loops.delete(loop.id));
  expect(deleted).toEqual({ ...loop, deletedAt: NOW });
  // A second press does not put off the day it goes for good.
  clock = new Date(NOW.getTime() + DAY);
  expect(await loops.delete(loop.id)).toEqual(deleted);
});

databaseTest('an ended or deleted loop is neither edited nor paused nor resumed', async () => {
  for (const column of ['ended_at', 'deleted_at']) {
    const { id } = await make();
    await pool.query(
      `update loops set ${column} = $1, paused_at = $1, pause_reason = 'owner' where id = $2`,
      [NOW, id],
    );
    const before = await readRow(id);
    expect(await loops.change(id, { ...diskSpace, version: 1 })).toEqual(HAS_ENDED);
    expect(await loops.pause(id)).toEqual(HAS_ENDED);
    expect(await loops.resume(id)).toEqual(HAS_ENDED);
    expect(await readRow(id)).toEqual(before);
  }
});

databaseTest('set again: an ended loop, however long ago, and a deleted one', async () => {
  const ended = await make({ when: daily });
  await pool.query('update loops set ended_at = $1', [NOW]);
  clock = kolkata('2027-06-01T10:20');
  const wish: LoopWish = { ...diskSpace, name: 'Disks', lastDay: '2027-07-01' };
  const again = accepted(await loops.setAgain(ended.id, wish));
  expect(again).toEqual({ ...ended, ...wish, version: 2, nextRunAt: clock });

  // The same when again, whose next time has passed by now.
  await pool.query('update loops set ended_at = $1', [clock]);
  await loops.delete(ended.id);
  clock = new Date(clock.getTime() + 2 * HOUR);
  const fromDeleted = accepted(await loops.setAgain(ended.id, wish));
  expect(fromDeleted).toEqual({ ...again, version: 3, nextRunAt: clock });
});

databaseTest('set again: not after 7 days', async () => {
  const loop = await make();
  await loops.delete(loop.id);
  clock = new Date(NOW.getTime() + 7 * DAY);
  const acts = [
    loops.change(loop.id, { ...diskSpace, version: 1 }),
    loops.pause(loop.id),
    loops.resume(loop.id),
    loops.delete(loop.id),
    loops.setAgain(loop.id, diskSpace),
  ];
  // As the page reads it, also while the schedule has not removed it yet.
  for (const outcome of await Promise.all(acts)) {
    expect(outcome).toEqual({ refused: 'unknown_loop', sentence: 'This loop does not exist.' });
  }
  clock = new Date(clock.getTime() - 1);
  expect(await loops.setAgain(loop.id, diskSpace)).toMatchObject({ deletedAt: null });
});

databaseTest('set again: a paused loop stays paused', async () => {
  const loop = await make();
  await pool.query("update loops set paused_at = $1, pause_reason = 'other_text'", [NOW]);
  await loops.delete(loop.id);
  expect(await loops.setAgain(loop.id, diskSpace)).toMatchObject({
    deletedAt: null,
    pausedAt: NOW,
    pauseReason: 'other_text',
  });
});

databaseTest('set again: not one that has not ended', async () => {
  const loop = await make();
  expect(await loops.setAgain(loop.id, { ...diskSpace, name: 'Disks' })).toEqual({
    refused: 'not_possible',
    sentence: 'This loop has not ended.',
  });
  expect(await readRow(loop.id)).toMatchObject({ name: 'Free disk space', version: 1 });
});

databaseTest('a loop that is not there is refused by every act', async () => {
  const acts = [
    loops.change('99', { ...diskSpace, version: 1 }),
    loops.pause('99'),
    loops.resume('99'),
    loops.delete('99'),
    loops.setAgain('99', diskSpace),
  ];
  for (const outcome of await Promise.all(acts)) {
    expect(outcome).toEqual({ refused: 'unknown_loop', sentence: 'This loop does not exist.' });
  }
});

databaseTest('every act waits for the lock of the money', async () => {
  const { id } = await make();
  const acts = [
    () => loops.make(diskSpace),
    () => loops.change(id, { ...diskSpace, version: 1 }),
    () => loops.pause(id),
    () => loops.resume(id),
    () => loops.delete(id),
    () => loops.setAgain(id, diskSpace),
  ];
  for (const act of acts) {
    const holder = await pool.connect();
    try {
      await holder.query('begin');
      await holder.query('select pg_advisory_xact_lock(4312, hashtext(current_schema()))');
      // Held too, so an act that took the loop first would wait for the wrong one.
      await holder.query('select id from loops order by id for update');
      const { rows } = await holder.query('select pg_backend_pid() as pid');
      const outcome = act();
      const isWaiting = `select from pg_locks where locktype = 'advisory' and not granted
        and $1 = any(pg_blocking_pids(pid))`;
      await expect.poll(async () => (await pool.query(isWaiting, [rows[0].pid])).rowCount).toBe(1);
      await holder.query('commit');
      accepted(await outcome);
    } finally {
      holder.release(true);
    }
  }
});
