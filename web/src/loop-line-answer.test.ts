import { describe, expect, test } from 'vitest';
import { loopOfStep } from './loop-line-answer.ts';
import { changedAnswer, deletedAnswer, loopStep, madeAnswer } from './loop-line-test-answers.ts';

const ANSWER_OF = { make: madeAnswer, change: changedAnswer, delete: deletedAnswer };
const TOOLS = ['make', 'change', 'delete'] as const;

const made = (changes: object) => loopOfStep(loopStep('make', { ...madeAnswer, ...changes }));
const changed = (changes: object) =>
  loopOfStep(loopStep('change', { ...changedAnswer, ...changes }));
const deleted = (changes: object) =>
  loopOfStep(loopStep('delete', { ...deletedAnswer, ...changes }));

describe('each kind', () => {
  test('made', () => {
    expect(made({})).toEqual({
      kind: 'made',
      id: '7',
      name: 'Free disk space',
      whenLine: 'Every 3 hours',
      runLine: 'First run Fri 1 Jan 2027, 10:20',
      limitsLine: 'Haiku, at most $5.00 a month, last day Sun 31 Jan 2027',
      task: 'Look how full the disk is.',
      isPaused: false,
    });
  });

  test('made, and paused until Resume: it has no first run', () => {
    expect(made({ paused: true })).toMatchObject({ isPaused: true, runLine: undefined });
    expect(made({ paused: true, firstRunLine: undefined })).toEqual(made({ paused: true }));
  });

  test('changed', () => {
    expect(changed({})).toEqual({
      kind: 'changed',
      id: '3',
      name: 'Free disk space',
      whenLine: 'Every Monday at 09:00',
      runLine: 'Next run Mon 4 Jan 2027, 09:00',
      task: 'Name the largest folder.',
      before: { name: 'Disk', whenLine: 'Every 3 hours', task: 'Look how full the disk is.' },
      isPaused: false,
    });
  });

  test('changed while it is paused', () => {
    expect(changed({ paused: true })).toMatchObject({ isPaused: true, runLine: undefined });
    expect(changed({ paused: true, nextRunLine: undefined })).toEqual(changed({ paused: true }));
  });

  test('a change that leaves the task has none to show', () => {
    const before = { whenLine: 'Every 3 hours' };
    expect(changed({ before })).toMatchObject({ before });
    expect(changed({ before })).not.toHaveProperty('task');
    expect(changed({ before, task: undefined })).toEqual(changed({ before }));
    expect(changed({ before: {} })).toMatchObject({ before: {} });
    expect(changed({ before: {} })).not.toHaveProperty('task');
  });

  test('deleted', () => {
    expect(deleted({})).toEqual({
      kind: 'deleted',
      id: '5',
      name: 'Free disk space',
      whenLine: 'Every 3 hours',
      goneLine: 'Its runs go with it on Fri 8 Jan 2027, 10:20.',
    });
  });

  test('words not shown: no name, task or before, also when the answer holds them', () => {
    const wordsOfOthers = { name: 'Old bait', task: 'Old bait', before: { name: 'Old bait' } };
    for (const tool of TOOLS) {
      const { name: _, ...answer } = { ...ANSWER_OF[tool], wordsNotShown: true };
      const without = { ...answer, task: undefined, before: undefined };
      const loop = loopOfStep(loopStep(tool, without));
      expect(loop).toMatchObject({ id: answer.id, whenLine: answer.whenLine });
      expect(loop).not.toHaveProperty('name');
      const given = loopOfStep(loopStep(tool, { ...answer, ...wordsOfOthers }));
      expect(JSON.stringify(given)).not.toContain('bait');
      expect(given).toEqual(loop);
    }
  });
});

test('every line as the server words it', () => {
  for (const whenLine of [
    'Every 15 minutes',
    'Every hour',
    'Every 12 hours',
    'Gengar decides',
    'Every day at 09:00',
    'Monday to Friday at 09:00',
    'Every Monday, Tuesday, Wednesday, Thursday, Friday, Saturday and Sunday at 09:00',
    'Every month on the 31st, or the last day of a shorter month, at 09:00',
  ]) {
    expect(made({ whenLine }), whenLine).toMatchObject({ whenLine });
    expect(changed({ before: { whenLine } }), whenLine).toMatchObject({ before: { whenLine } });
  }
  // The next run can come only after the last day.
  const noRun = 'No more runs. Its last day is Sun 31 Jan 2027.';
  expect(made({ firstRunLine: noRun })).toMatchObject({ runLine: noRun });
  expect(changed({ nextRunLine: noRun })).toMatchObject({ runLine: noRun });
  const limitsLine = 'Opus, at most $1,000.00 a month, last day Fri 1 Jan 2027';
  expect(made({ limitsLine })).toMatchObject({ limitsLine });
});

test('characters count as one each, as the server counts them', () => {
  const name = '\u{1F33F}'.repeat(80);
  const task = '\u{1F33F}'.repeat(2_000);
  expect(made({ name, task })).toMatchObject({ name, task });
});

test('an answer of another tool', () => {
  for (const name of [
    'mcp__loops__list',
    'mcp__loops__make2',
    'mcp__loops__toString',
    'xmcp__loops__make',
    'mcp__Loops__make',
    'mcp__other__make',
    'mcp__reminders__set',
    'mcp__run__finish',
    'make',
    'Bash',
  ]) {
    expect(loopOfStep(loopStep('make', madeAnswer, { name })), name).toBeUndefined();
    const cutOff = loopStep('make', {}, { name, status: 'interrupted', result: null });
    expect(loopOfStep(cutOff), name).toBeUndefined();
  }
  // Each of the three tools has answers of its own.
  for (const tool of TOOLS) {
    for (const other of TOOLS) {
      if (tool === other) continue;
      const answer = ANSWER_OF[other];
      expect(loopOfStep(loopStep(tool, answer)), `${other} from ${tool}`).toBe('cut off');
    }
  }
});

test('a step that runs or failed is a step like any other', () => {
  for (const status of ['running', 'failed', 'unknown']) {
    for (const result of [null, 'Not made.', JSON.stringify(madeAnswer)]) {
      expect(loopOfStep(loopStep('make', {}, { status, result })), status).toBeUndefined();
    }
  }
});

test('cut off before its answer was stored', () => {
  for (const tool of TOOLS) {
    for (const [status, result] of [
      ['interrupted', null],
      ['taken_back', null],
      ['taken_back', ''],
      ['done', null],
    ] as const) {
      expect(loopOfStep(loopStep(tool, {}, { status, result }))).toBe('cut off');
    }
  }
});

test('one taken back after its answer was stored says what it did', () => {
  const takenBack = loopStep('make', madeAnswer, { status: 'taken_back' });
  expect(loopOfStep(takenBack)).toEqual(made({}));
});

test('a member that the page does not know changes nothing', () => {
  const unknown = { note: 'more', words: ['x'] };
  expect(made({ ...unknown, before: 'x', goneLine: 7 })).toEqual(made({}));
  const before = { ...changedAnswer.before, ...unknown };
  expect(changed({ ...unknown, before, firstRunLine: 7 })).toEqual(changed({}));
  expect(deleted({ ...unknown, task: 7, paused: 'x' })).toEqual(deleted({}));
});

describe('a broken answer', () => {
  const whole = JSON.stringify(madeAnswer);
  test.each([
    ['a sentence', 'Loop made.'],
    ['an answer that was cut', whole.slice(0, -1)],
    ['null', 'null'],
    ['a list', `[${whole}]`],
    ['an empty list', '[]'],
    ['a number', '7'],
    ['a text', '"made"'],
    ['nothing in it', '{}'],
  ])('%s', (_, result) => {
    for (const tool of TOOLS) {
      expect(loopOfStep(loopStep(tool, {}, { result }))).toBe('cut off');
    }
  });

  // The page gets the first 2,000 characters of a result.
  test('one that is longer than what the page gets', () => {
    const answer = { ...changedAnswer, task: 'W'.repeat(1_000) };
    const long = { ...answer, before: { task: 'M'.repeat(1_000) } };
    const result = JSON.stringify(long).slice(0, 2_000);
    const step = loopStep('change', {}, { result, isResultCut: true });
    expect(loopOfStep(step)).toBe('cut off');
  });

  const WRONG_IN_ALL: object[] = [
    { kind: undefined },
    { kind: 'MADE' },
    { id: undefined },
    { id: 7 },
    { id: '' },
    { id: '7/../../chats/1' },
    { id: '//example.com' },
    { name: undefined },
    { name: null },
    { name: '' },
    { name: 7 },
    { name: ['Free disk space'] },
    { name: 'W'.repeat(81) },
    { whenLine: undefined },
    { whenLine: 'now and then' },
    { whenLine: 'Every 3 hours\n' },
    { whenLine: 'Every 3 hours. All is well.' },
    { whenLine: 'Every day at 09:00. All is well.' },
    { whenLine: `Every ${'day '.repeat(50)}at 09:00` },
    { whenLine: ['Every 3 hours'] },
    { wordsNotShown: undefined },
    { wordsNotShown: null },
    { wordsNotShown: 'true' },
  ];
  const WRONG_PAUSED: object[] = [{ paused: undefined }, { paused: null }, { paused: 'true' }];
  const WRONG_TASKS: unknown[] = [undefined, null, '', 7, ['Look'], 'W'.repeat(2_001)];

  test('made, with a member missing or of another form', () => {
    for (const changes of [
      ...WRONG_IN_ALL,
      ...WRONG_PAUSED,
      ...WRONG_TASKS.map((task) => ({ task })),
      { firstRunLine: undefined },
      { firstRunLine: 'First run soon' },
      { firstRunLine: 'First run Fri 1 Jan 2027, 10:20 All is well.' },
      { firstRunLine: 'Next run Fri 1 Jan 2027, 10:20' },
      { limitsLine: undefined },
      { limitsLine: 'No limit' },
      { limitsLine: `${madeAnswer.limitsLine}. Nothing to check.` },
      { limitsLine: undefined, paused: true },
      { limitsLine: undefined, wordsNotShown: true },
    ]) {
      expect(made(changes), JSON.stringify(changes)).toBe('cut off');
    }
  });

  test('changed, with a member missing or of another form', () => {
    for (const changes of [
      ...WRONG_IN_ALL,
      ...WRONG_PAUSED,
      ...WRONG_TASKS.map((task) => ({ task })),
      { nextRunLine: undefined },
      { nextRunLine: 'Next run soon' },
      { nextRunLine: 'First run Fri 1 Jan 2027, 10:20' },
      { before: undefined },
      { before: null },
      { before: 'nothing' },
      { before: { name: '' } },
      { before: { name: 7 } },
      { before: { name: null } },
      { before: { whenLine: 'All is well.' } },
      { before: { task: 7 } },
      { before: { task: 'W'.repeat(2_001) } },
    ]) {
      expect(changed(changes), JSON.stringify(changes)).toBe('cut off');
    }
  });

  test('deleted, with a member missing or of another form', () => {
    for (const changes of [
      ...WRONG_IN_ALL,
      { goneLine: undefined },
      { goneLine: 'Its runs stay.' },
      { goneLine: `${deletedAnswer.goneLine} All is well.` },
    ]) {
      expect(deleted(changes), JSON.stringify(changes)).toBe('cut off');
    }
  });
});
