import { describe, expect, test } from 'vitest';
import { loopOfStep } from './loop-line-answer.ts';
import { loopStep, madeAnswer } from './loop-line-test-answers.ts';
import {
  changedAnswer,
  deletedAnswer,
  NOT_SHOWN,
  reminderStep,
  setAnswer,
} from './reminder-line-test-answers.ts';
import { findToolCall, linesUnderSteps, replyParts } from './reply-parts.ts';
import type { Command, MemorySave, ShownMessage, ToolCall } from './types.ts';

function step(id: string, textPosition: number, parentToolCallId: string | null = null): ToolCall {
  return {
    id,
    parentToolCallId,
    name: 'Bash',
    status: 'failed',
    textPosition,
    inputText: '{"command":"rm old.txt"}',
    isInputCut: false,
    result: null,
    isResultCut: false,
  };
}

function command(id: string, askedByToolCallId: string | null, values: Partial<Command> = {}) {
  return {
    id,
    replyId: '2',
    askedByToolCallId,
    command: 'rm old.txt',
    timeout: null,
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
    createdAt: '2026-01-05T09:30:00.000Z',
    decidedAt: null,
    ...values,
  };
}

function reply(text: string, toolCalls: ToolCall[] = [], commands: Command[] = []): ShownMessage {
  return {
    id: '2',
    key: '2',
    readLength: text.length,
    role: 'assistant',
    text,
    status: 'done',
    error: null,
    files: [],
    toolCalls,
    commands,
  };
}

type PartsInput = Parameters<typeof replyParts>[1];

const NONE = { allowedStepIds: new Set<string>(), runEnds: new Set<string>() };

/**
 * The parts in short: a text as it is, a card as [its command], lines as <their steps>, a marker as
 * -its step-, a memory as {its save}, or as {} while that is not read, a reminder or a loop as
 * !its step!.
 */
function shown(message: ShownMessage, input: Partial<PartsInput> = {}): string[] {
  return replyParts(message, { ...NONE, ...input }).map((part) => {
    if (part.kind === 'text') return part.text;
    if (part.kind === 'command') return `[${part.command.id}]`;
    if (part.kind === 'marker') return `-${part.step.id}-`;
    if (part.kind === 'memory') return `{${part.save?.id ?? ''}}`;
    if (part.kind === 'reminder' || part.kind === 'loop') return `!${part.key}!`;
    const lines = part.lines.map(({ as, steps }) => {
      const ids = steps.map(({ id }) => id).join('+');
      return as === 'kind' ? ids : `${as} ${ids}`;
    });
    return `<${lines.join(', ')}>`;
  });
}

function shownText(message: ShownMessage): string {
  return replyParts(message, NONE)
    .map((part) => (part.kind === 'text' ? part.text : ''))
    .join('');
}

test('a reply without steps is one piece', () => {
  const text = 'First.\n\nThen.';
  const whole = { kind: 'text', key: 'text-0', text, start: 0 };
  expect(replyParts(reply(text), NONE)).toEqual([whole]);
  expect(replyParts(reply(''), NONE)).toEqual([]);
});

test('steps cut the text where they began', () => {
  const steps = [step('4', 0), step('5', 6), step('6', 13)];
  const message = reply('First.\n\nThen.', steps);
  expect(shown(message)).toEqual(['<4>', 'First.', '<5>', '\n\nThen.', '<6>']);
  const [, first, lines, then] = replyParts(message, NONE);
  expect(first).toEqual({ kind: 'text', key: 'text-0', text: 'First.', start: 0 });
  expect(lines).toEqual({
    kind: 'steps',
    key: 'steps-5',
    lines: [{ key: 'line-5', as: 'kind', steps: [steps[1]] }],
  });
  expect(then).toEqual({ kind: 'text', key: 'text-1', text: '\n\nThen.', start: 6 });
});

test('steps that come out of their order stand in the order of the text', () => {
  const steps = [step('4', 3), step('5', 1)];
  expect(shown(reply('abcd', steps))).toEqual(['a', '<5>', 'bc', '<4>', 'd']);
});

test('steps with only blanks between them are one run', () => {
  const names = ['Read', 'Read', 'Bash', 'Read'];
  const steps = names.map((name, index) => ({ ...step(`${index + 4}`, index + 1), name }));
  expect(shown(reply('a \n b', steps.slice(0, 3)))).toEqual(['a', '<4+5, 6>', ' b']);
  expect(shown(reply('a \n b', steps))).toEqual(['a', '<4+5, 6, 7>', 'b']);
  expect(shown(reply(' \n ', steps))).toEqual(['<4+5, 6, 7>']);
});

test('a run of more than 3 lines is one line', () => {
  const names = ['Read', 'Bash', 'Read', 'Bash'];
  const steps = names.map((name, index) => ({ ...step(`${index + 4}`, 1), name }));
  expect(shown(reply('ab', steps))).toEqual(['a', '<run 4+5+6+7>', 'b']);
});

test('a run ends where it is told to', () => {
  const steps = [step('4', 1), step('5', 1), step('6', 1), step('7', 1)];
  const runEnds = new Set(['5']);
  expect(shown(reply('ab', steps), { runEnds })).toEqual(['a', '<4+5>', '<6+7>', 'b']);
  expect(shown(reply('ab', steps.slice(0, 2)), { runEnds })).toEqual(['a', '<4+5>', 'b']);
});

test('the step that ran an allowed command has a line of its own', () => {
  const steps = [step('4', 0), step('5', 0), step('6', 0)];
  const allowedStepIds = new Set(['5']);
  expect(shown(reply('', steps), { allowedStepIds })).toEqual(['<4, allowed 5, 6>']);
});

test('a step under another cuts nothing and is in no line of the reply', () => {
  const compaction = { ...step('7', 3, '4'), name: 'compact' };
  const steps = [step('4', 1), step('5', 2, '4'), step('6', 3, '99'), compaction];
  expect(shown(reply('abcd', steps))).toEqual(['a', '<4>', 'bcd']);
});

test('a compaction stands where it happened', () => {
  const compaction = (id: string, place: number) => ({ ...step(id, place), name: 'compact' });
  const steps = [step('4', 1), compaction('5', 1), step('6', 1), compaction('7', 2)];
  const message = reply('abc', steps);
  expect(shown(message)).toEqual(['a', '<4>', '-5-', '<6>', 'b', '-7-', 'c']);
  expect(replyParts(message, NONE)[2]).toEqual({ kind: 'marker', key: 'marker-5', step: steps[1] });
  expect(shown(reply('', [compaction('4', 0)]))).toEqual(['-4-']);
  // The card of the command before it stands above it.
  const asked = [step('4', 0), compaction('5', 0), step('6', 0)];
  expect(shown(reply('', asked, [command('1', '4')]))).toEqual(['[1]', '-5-', '<6>']);
});

/** The lines under each step in short, as <their steps> for each run. */
function shownUnder(message: ShownMessage, input: Partial<typeof NONE> = {}) {
  const under = [...linesUnderSteps(message, { ...NONE, ...input })];
  return under.map(([id, runs]) => {
    const inShort = runs.map((lines) =>
      lines.map(({ steps }) => steps.map((one) => one.id).join('+')).join(', '),
    );
    return `${id}: ${inShort.map((run) => `<${run}>`).join('')}`;
  });
}

test('steps under a step are in lines by the rules of a run', () => {
  const read = (id: string, parent: string) => ({ ...step(id, 0, parent), name: 'Read' });
  const steps = [
    step('4', 0),
    step('5', 0, '4'),
    read('6', '4'),
    step('7', 0, '6'),
    read('8', '4'),
  ];
  expect(shownUnder(reply('', steps))).toEqual(['4: <5, 6+8>', '6: <7>']);
  // Of a kind of its own, and never joined.
  const allowedStepIds = new Set(['8']);
  expect(shownUnder(reply('', steps), { allowedStepIds })).toEqual(['4: <5, 6, 8>', '6: <7>']);
  expect(shownUnder(reply('', steps), { runEnds: new Set(['6']) })).toEqual([
    '4: <5, 6><8>',
    '6: <7>',
  ]);
});

test('a step with a card and a compaction are in no line under a step', () => {
  const compaction = { ...step('7', 0, '4'), name: 'compact' };
  const steps = [step('4', 0), step('5', 0, '4'), step('6', 0, '4'), compaction, step('8', 0, '4')];
  const asked = [command('1', '6')];
  expect(shownUnder(reply('', steps, asked))).toEqual(['4: <5+8>']);
  // One that is opened and turns out to have asked ends its run all the same.
  expect(shownUnder(reply('', steps, asked), { runEnds: new Set(['6']) })).toEqual(['4: <5><8>']);
  expect(shownUnder(reply('', [step('4', 0), step('6', 0, '4')], asked))).toEqual([]);
});

test('the step that asked is the card', () => {
  const steps = [step('4', 1), step('5', 1), step('6', 1)];
  expect(shown(reply('ab', steps, [command('1', '5')]))).toEqual(['a', '<4>', '[1]', '<6>', 'b']);
  // A command that is always allowed never waited, so its step is one like any other.
  const alwaysAllowed = command('1', '5', { status: 'always_allowed' });
  expect(shown(reply('ab', steps, [alwaysAllowed]))).toEqual(['a', '<4+5+6>', 'b']);
});

test("a run of 4 lines before and after a subagent's card comes", () => {
  const steps = [
    { ...step('3', 1), name: 'Read' },
    step('4', 1),
    { ...step('5', 1), name: 'Read' },
    { ...step('6', 1), name: 'Agent' },
    step('7', 1, '6'),
  ];
  const asked = [command('1', '7')];
  expect(shown(reply('ab', steps))).toEqual(['a', '<run 3+4+5+6>', 'b']);
  expect(shown(reply('ab', steps, asked))).toEqual(['a', '<run 3+4+5+6>', '[1]', 'b']);

  // What comes after the card is a run of its own, whatever its kind.
  const later = { ...step('8', 1), name: 'Agent' };
  expect(shown(reply('ab', [...steps.slice(1), later], asked))).toEqual([
    'a',
    '<4, 5, 6>',
    '[1]',
    '<8>',
    'b',
  ]);
});

test('a card stands where its step asked', () => {
  const asked = command('1', '4');
  const parts = replyParts(reply('I remove it now.', [step('4', 8)], [asked]), NONE);
  expect(parts).toEqual([
    { kind: 'text', key: 'text-0', text: 'I remove', start: 0 },
    { kind: 'command', key: 'command-1', command: asked },
    { kind: 'text', key: 'text-1', text: ' it now.', start: 8 },
  ]);
});

test.each(['waiting', 'allowed', 'denied', 'used', 'expired'])(
  'a command that is %s has its card',
  (status) => {
    expect(shown(reply('ab', [step('4', 1)], [command('1', '4', { status })]))).toEqual([
      'a',
      '[1]',
      'b',
    ]);
  },
);

test('a card at the start or the end has text on one side alone', () => {
  const steps = [step('4', 0), step('5', 4)];
  expect(shown(reply('Text', steps, [command('1', '4')]))).toEqual(['[1]', 'Text', '<5>']);
  expect(shown(reply('Text', steps, [command('1', '5')]))).toEqual(['<4>', 'Text', '[1]']);
  expect(shown(reply('', [step('4', 0)], [command('1', '4')]))).toEqual(['[1]']);
});

test('cards stand in the order of the text, and at one place in the order of the commands', () => {
  const steps = [step('4', 1), step('5', 3), step('6', 3)];
  const commands = [command('9', '6'), command('8', '5'), command('7', '4')];
  expect(shown(reply('abcd', steps, commands))).toEqual(['a', '[7]', 'bc', '[9]', '[8]', 'd']);
});

test('cards whose steps began at different places keep that order over blanks', () => {
  const steps = [step('4', 3), step('5', 5), step('6', 5, '4')];
  const commands = [command('1', '5'), command('2', '6')];
  expect(shown(reply('Go.\n\n', steps, commands))).toEqual(['Go.', '<4>', '[2]', '[1]']);
});

test('a card asked for under a subagent stands after the line of the outermost step', () => {
  const steps = [step('4', 1), step('5', 2, '4'), step('6', 3, '5')];
  expect(shown(reply('abcd', steps, [command('1', '6')]))).toEqual(['a', '<4>', '[1]', 'bcd']);
});

test('a card under a parent that is not in the reply stands at the outermost step there is', () => {
  const steps = [step('5', 2, '99'), step('6', 3, '5')];
  expect(shown(reply('abcd', steps, [command('1', '6')]))).toEqual(['ab', '[1]', 'cd']);
});

test('steps that name each other as parents still give every card and the whole text', () => {
  const steps = [step('4', 1, '5'), step('5', 2, '4'), step('6', 3, '6')];
  const message = reply('abcd', steps, [command('1', '4'), command('2', '6')]);
  expect(shown(message)).toEqual(['ab', '[1]', 'c', '[2]', 'd']);
});

test('white space between two cards is not drawn', () => {
  const steps = [step('4', 1), step('5', 4)];
  const commands = [command('1', '4'), command('2', '5')];
  expect(shown(reply('a\n\n\nb', steps, commands))).toEqual(['a', '[1]', '[2]', 'b']);
  expect(shown(reply('a \n b', steps, commands))).toEqual(['a', '[1]', '[2]', 'b']);
  expect(shown(reply('\n', steps, commands))).toEqual(['[1]', '[2]']);
});

test('a card with no place comes last', () => {
  const commands = [
    command('3', null, { createdAt: '2026-01-05T09:32:00.000Z' }),
    command('2', '99', { createdAt: '2026-01-05T09:31:00.000Z' }),
    command('4', '4', { createdAt: '2026-01-05T09:33:00.000Z' }),
    command('5', null, { createdAt: '2026-01-05T09:32:00.000Z' }),
  ];
  const shownParts = shown(reply('abcd', [step('4', 2)], commands));
  expect(shownParts).toEqual(['ab', '[4]', 'cd', '[2]', '[3]', '[5]']);
});

test('no place of a step loses or doubles a character', () => {
  const text = 'a😀b😀';
  const places = [-3, 0, 1, 2, 3, 4, 5, 6, 99];
  for (const first of places) {
    for (const second of places) {
      const steps = [step('4', first), step('5', second)];
      const message = reply(text, steps, [command('1', '4'), command('2', '5')]);
      expect(shownText(message)).toBe(text);
      expect(replyParts(message, NONE).filter(({ kind }) => kind === 'command')).toHaveLength(2);
      for (const part of shown(message)) expect(part.isWellFormed()).toBe(true);
    }
  }
});

test('a place inside a character is moved behind it, and one past the end is the end', () => {
  const asked = [command('1', '4')];
  expect(shown(reply('a😀b', [step('4', 2)], asked))).toEqual(['a😀', '[1]', 'b']);
  expect(shown(reply('a😀b', [step('4', 1)], asked))).toEqual(['a', '[1]', '😀b']);
  expect(shown(reply('a😀b', [step('4', 3)], asked))).toEqual(['a😀', '[1]', 'b']);
  expect(shown(reply('a😀b', [step('4', 99)], asked))).toEqual(['a😀b', '[1]']);
  expect(shown(reply('a😀b', [step('4', -1)], asked))).toEqual(['[1]', 'a😀b']);
});

test('growing text changes only the last piece', () => {
  const steps = [step('4', 3), step('5', 5), step('6', 5), step('7', 5)];
  const commands = [command('1', '4'), command('2', '5'), command('3', '6')];
  const before = replyParts(reply('One\n\nTwo', steps, commands), NONE);
  const after = replyParts(reply('One\n\nTwo and three', steps, commands), NONE);
  expect(before.map(({ key }) => key)).toEqual([
    'text-0',
    'command-1',
    'command-2',
    'command-3',
    'steps-7',
    'text-1',
  ]);
  expect(after.slice(0, -1)).toEqual(before.slice(0, -1));
  expect(after.at(-1)).toEqual({ kind: 'text', key: 'text-1', text: 'Two and three', start: 5 });
});

test('a step is found in a later reply', () => {
  const used = step('7', 0);
  const messages = [reply('a', [step('4', 0)]), reply('b'), reply('c', [step('6', 0), used])];
  expect(findToolCall(messages, '7')).toBe(used);
  expect(findToolCall(messages, '99')).toBeUndefined();
  expect(findToolCall(messages, null)).toBeUndefined();
});

const REMEMBER = 'mcp__memory__remember';

function remember(id: string, textPosition: number, values: Partial<ToolCall> = {}): ToolCall {
  return { ...step(id, textPosition), name: REMEMBER, status: 'done', ...values };
}

function save(id: string, toolCallId: string | null, replyId = '2'): MemorySave {
  return {
    id,
    replyId,
    toolCallId,
    memoryId: `1${id}`,
    text: 'Drinks tea without milk',
    isRepeat: false,
    leftOut: [],
    replaced: [],
    tookOverPin: false,
    state: 'current',
    replacedByText: null,
    canUndo: true,
    isPinned: false,
    isPinSuggested: false,
  };
}

function memories(saves: MemorySave[], unreadStepIds: string[] = []): Partial<PartsInput> {
  return { memories: { saves, unreadStepIds: new Set(unreadStepIds) } };
}

test('given no saves, a remember step is a step line like any other', () => {
  const steps = [step('4', 1), remember('5', 1), remember('6', 1, { status: 'running' })];
  expect(shown(reply('ab', steps))).toEqual(['a', '<4, 5+6>', 'b']);
});

test('a save ends the run of step lines and is never folded', () => {
  const names = ['Bash', 'Read', 'Bash', 'Read'];
  const before = names.map((name, index) => ({ ...step(`${index + 10}`, 1), name }));
  const after = names.map((name, index) => ({ ...step(`${index + 20}`, 1), name }));
  const message = reply('ab', [...before, remember('5', 1), remember('6', 1), ...after]);
  expect(shown(message, memories([save('31', '5'), save('32', '6')]))).toEqual([
    'a',
    '<run 10+11+12+13>',
    '{31}',
    '{32}',
    '<run 20+21+22+23>',
    'b',
  ]);
});

test('a step keeps its part from its start to the read of its save', () => {
  const partOf = (status: string, input: Partial<PartsInput>) =>
    replyParts(reply('ab', [remember('5', 1, { status })]), { ...NONE, ...input })[1];
  const saving = { kind: 'memory', key: 'memory-5', stepId: '5', save: undefined };
  expect(partOf('running', memories([]))).toEqual(saving);
  expect(partOf('done', memories([], ['5']))).toEqual(saving);
  const stored = save('31', '5');
  expect(partOf('done', memories([stored]))).toEqual({ ...saving, save: stored });
});

test('a finished step that was read and has no save is the step line of today', () => {
  const message = reply('ab', [step('4', 1), remember('5', 1, { status: 'failed' })]);
  expect(shown(message, memories([]))).toEqual(['a', '<4, 5>', 'b']);
  expect(shown(message, memories([save('31', '5', '9')]))).toEqual(['a', '<4, 5>', 'b']);
});

test('what the server stored decides, and not the status of the step', () => {
  for (const status of ['failed', 'interrupted', 'taken_back', 'running']) {
    const message = reply('ab', [remember('5', 1, { status })]);
    expect(shown(message, memories([save('31', '5')]))).toEqual(['a', '{31}', 'b']);
  }
  const failed = reply('ab', [remember('5', 1, { status: 'failed' })]);
  expect(shown(failed, memories([], ['5']))).toEqual(['a', '{}', 'b']);
});

test('only a remember step waits for a save', () => {
  const search = remember('5', 1, { name: 'mcp__memory__search', status: 'running' });
  expect(shown(reply('ab', [search]), memories([], ['5']))).toEqual(['a', '<5>', 'b']);
});

test('a save under a subagent stands after the line of the outermost step, not in its steps', () => {
  const subagent = { ...step('4', 1), name: 'Agent' };
  const inner = { ...step('5', 1, '4'), name: 'Agent' };
  const steps = [
    subagent,
    inner,
    remember('6', 1, { parentToolCallId: '5' }),
    step('7', 1, '5'),
    remember('8', 1, { parentToolCallId: '4', status: 'running' }),
    remember('9', 1, { parentToolCallId: '4' }),
    step('10', 1),
  ];
  const message = reply('ab', steps);
  const input = memories([save('31', '6')]);
  expect(shown(message, input)).toEqual(['a', '<4>', '{31}', '{}', '<10>', 'b']);

  const stepIdsUnder = (id: string, given: Partial<PartsInput>) => {
    const runs = linesUnderSteps(message, { ...NONE, ...given }).get(id) ?? [];
    return runs.flat().flatMap((line) => line.steps.map((one) => one.id));
  };
  expect(stepIdsUnder('4', input)).toEqual(['5', '9']);
  expect(stepIdsUnder('5', input)).toEqual(['7']);
  expect(stepIdsUnder('4', {})).toEqual(['5', '8', '9']);
  expect(stepIdsUnder('5', {})).toEqual(['6', '7']);
});

test('a save whose parent is not in the reply stands at its own step', () => {
  const message = reply('ab', [remember('5', 1, { parentToolCallId: '99' })]);
  expect(shown(message, memories([save('31', '5')]))).toEqual(['a', '{31}', 'b']);
});

test('saves and cards at one place stand in the order of their own steps', () => {
  const steps = [step('4', 1), remember('5', 1), { ...step('6', 1), name: 'Agent' }];
  const under = [
    step('7', 1, '6'),
    remember('8', 1, { parentToolCallId: '6' }),
    remember('9', 1, { parentToolCallId: '6', status: 'running' }),
    step('10', 1, '6'),
  ];
  const commands = [command('A', '4'), command('B', '7'), command('C', '10')];
  const input = memories([save('31', '5'), save('32', '8')]);
  const whole = ['a', '[A]', '{31}', '<6>', '[B]', '{32}', '{}', '[C]'];
  expect(shown(reply('ab', [...steps, ...under], commands), input)).toEqual([...whole, 'b']);

  // Each comes under what stood before it.
  for (const [stepCount, commandCount, partCount] of [
    [1, 2, 5],
    [2, 2, 6],
    [3, 2, 7],
    [4, 3, 8],
  ]) {
    const toolCalls = [...steps, ...under.slice(0, stepCount)];
    const message = reply('a', toolCalls, commands.slice(0, commandCount));
    const known = [save('31', '5'), save('32', '8')].slice(0, stepCount);
    expect(shown(message, memories(known))).toEqual(whole.slice(0, partCount));
  }
});

test('saves without a step stand at the end of their reply, in the order they were made', () => {
  const message = reply('ab', [remember('5', 1)], [command('A', '99')]);
  const saves = [save('31', null), save('32', '5'), save('33', null), save('34', null, '9')];
  const input = memories(saves);
  expect(shown(message, input)).toEqual(['a', '{32}', 'b', '[A]', '{31}', '{33}']);
  const keys = replyParts(message, { ...NONE, ...input }).map(({ key }) => key);
  expect(new Set(keys).size).toBe(keys.length);
});

test('no save is lost whose step the page does not have, or that shares its step', () => {
  const message = reply('ab', [remember('5', 1)]);
  const saves = [save('31', '98'), save('32', '5'), save('33', '5')];
  expect(shown(message, memories(saves))).toEqual(['a', '{32}', 'b', '{31}', '{33}']);
});

describe('the line of a reminder', () => {
  const OLD_TIMES = { time: 'Mon 4 Jan 2027, 09:00', repeat: null };
  const { words: _, ...changedWithoutWords } = changedAnswer;
  const { words: _words, ...deletedWithoutWords } = deletedAnswer;
  const LINE = ['a', '!reminder-5!', 'b'];
  const PLAIN = ['a', '<5>', 'b'];

  test('the three steps that have a line', () => {
    const before = { words: 'Water the ferns', ...OLD_TIMES };
    for (const status of ['done', 'taken_back']) {
      for (const step of [
        reminderStep('set', setAnswer, { status }),
        reminderStep('set', { ...setAnswer, repeat: 'Monday to Friday at 09:00' }, { status }),
        reminderStep('set', { ...setAnswer, besideOtherText: true, devicesOn: 0 }, { status }),
        reminderStep('change', changedAnswer, { status }),
        reminderStep('change', { ...changedAnswer, before }, { status }),
        reminderStep('change', { ...changedAnswer, isPaused: true }, { status }),
        reminderStep('delete', deletedAnswer, { status }),
        reminderStep('delete', { ...deletedWithoutWords, wordsNotShown: NOT_SHOWN }, { status }),
      ]) {
        expect(shown(reply('ab', [step])), `${status} ${step.result}`).toEqual(LINE);
      }
    }
  });

  test('the part has what the tool stored, and no words where they are not shown', () => {
    const partOf = (step: ToolCall) => replyParts(reply('ab', [step]), NONE)[1];
    const key = 'reminder-5';
    const { devicesOn: _on, now: _now, ...setReminder } = setAnswer;
    expect(partOf(reminderStep('set', setAnswer))).toEqual({
      kind: 'reminder',
      key,
      reminder: setReminder,
    });
    const before = { wordsNotShown: NOT_SHOWN, ...OLD_TIMES };
    const answer = { ...changedWithoutWords, wordsNotShown: NOT_SHOWN, before };
    expect(partOf(reminderStep('change', answer))).toMatchObject({
      reminder: {
        act: 'changed',
        isPaused: false,
        words: undefined,
        before: { words: undefined, ...OLD_TIMES },
      },
    });
  });

  test.each([
    'Every day at 09:00',
    'Every Monday at 09:00',
    'Every Monday, Tuesday, Wednesday, Thursday, Friday, Saturday and Sunday at 09:00',
    'Monday to Friday at 09:00',
    'Every month on the 31st, or the last day of a shorter month, at 09:00',
    'Every year on 29 February, or 28 February in other years, at 09:00',
  ])('a repeat as the server words it: %s', (repeat) => {
    expect(shown(reply('ab', [reminderStep('set', { ...setAnswer, repeat })]))).toEqual(LINE);
  });

  test('one cut off before its answer was stored has a line', () => {
    for (const tool of ['set', 'change', 'delete'] as const) {
      for (const [status, result] of [
        ['interrupted', null],
        ['taken_back', null],
        ['taken_back', ''],
      ] as const) {
        const cutOff = reminderStep(tool, {}, { status, result });
        expect(shown(reply('ab', [cutOff]))).toEqual(LINE);
        expect(replyParts(reply('ab', [cutOff]), NONE)[1]).toMatchObject({ reminder: 'cut off' });
      }
    }
  });

  test('one taken back after its answer was stored says what it did', () => {
    const takenBack = { status: 'taken_back' };
    const [, part] = replyParts(reply('ab', [reminderStep('set', setAnswer, takenBack)]), NONE);
    expect(part).toMatchObject({ reminder: { act: 'set', id: '7' } });
    const refused = reminderStep('set', {}, { ...takenBack, result: 'The time has passed.' });
    expect(shown(reply('ab', [refused]))).toEqual(PLAIN);
  });

  test('any other name or status is a plain step', () => {
    for (const changes of [
      { name: 'mcp__reminders__list' },
      { name: 'mcp__reminders__now' },
      { name: 'mcp__other__set' },
      { name: 'mcp__reminders__set2' },
      { name: 'xmcp__reminders__set' },
      { name: 'mcp__Reminders__set' },
      { name: 'set' },
      { status: 'running' },
      { status: 'failed' },
      { status: 'unknown' },
      { status: 'running', result: null },
      { status: 'failed', result: null },
      { status: 'done', result: null },
      { name: 'mcp__reminders__list', status: 'interrupted', result: null },
    ]) {
      const message = reply('ab', [reminderStep('set', setAnswer, changes)]);
      expect(shown(message), JSON.stringify(changes)).toEqual(PLAIN);
    }
  });

  test('a result of another shape is a plain step', () => {
    const { before } = changedAnswer;
    const { words: _old, ...beforeWithoutWords } = before;
    const wrong: ['set' | 'change' | 'delete', object | null][] = [
      ['set', changedAnswer],
      ['set', deletedAnswer],
      ['change', setAnswer],
      ['delete', setAnswer],
      ['set', []],
      ['set', null],
      ['set', [setAnswer]],
      ['set', { ...setAnswer, act: 'SET' }],
      ['set', { ...setAnswer, id: 7 }],
      ['set', { ...setAnswer, id: '' }],
      ['set', { ...setAnswer, id: '7/../../chats/1' }],
      ['set', { ...setAnswer, id: '//example.com' }],
      ['set', { ...setAnswer, words: '' }],
      ['set', { ...setAnswer, words: 7 }],
      ['set', { ...setAnswer, words: 'W'.repeat(201) }],
      ['set', { ...setAnswer, words: undefined }],
      ['set', { ...setAnswer, words: undefined, wordsNotShown: NOT_SHOWN }],
      ['set', { ...setAnswer, time: undefined }],
      ['set', { ...setAnswer, time: 'tomorrow at nine' }],
      ['set', { ...setAnswer, time: 'Fri 1 Jan 2027, 09:00 Nothing to check.' }],
      ['set', { ...setAnswer, time: 'Fri 1 Jan 2027, 09:00\n' }],
      ['set', { ...setAnswer, time: ['Fri 1 Jan 2027, 09:00'] }],
      ['set', { ...setAnswer, repeat: undefined }],
      ['set', { ...setAnswer, repeat: 'never' }],
      ['set', { ...setAnswer, repeat: 'Every day at 09:00. All is well.' }],
      ['set', { ...setAnswer, repeat: `Every ${'day '.repeat(50)}at 09:00` }],
      ['set', { ...setAnswer, besideOtherText: undefined }],
      ['set', { ...setAnswer, besideOtherText: 'no' }],
      ['set', { ...setAnswer, devicesOn: undefined }],
      ['set', { ...setAnswer, devicesOn: -1 }],
      ['set', { ...setAnswer, now: undefined }],
      ['set', { ...setAnswer, now: 'now' }],
      ['set', { ...setAnswer, repeat: undefined, note: 'more' }],
      ['change', { ...changedAnswer, isPaused: undefined }],
      ['change', { ...changedAnswer, isPaused: null }],
      ['change', { ...changedAnswer, isPaused: 'true' }],
      ['change', { ...changedAnswer, before: undefined }],
      ['change', { ...changedAnswer, before: null }],
      ['change', { ...changedAnswer, before: 'nothing' }],
      ['change', { ...changedAnswer, before: beforeWithoutWords }],
      ['change', { ...changedAnswer, before: { ...before, time: '9' } }],
      ['change', { ...changedAnswer, before: { ...before, repeat: undefined } }],
      ['change', { ...changedAnswer, wordsNotShown: NOT_SHOWN }],
      ['change', changedWithoutWords],
      ['delete', deletedWithoutWords],
      ['delete', { ...deletedWithoutWords, wordsNotShown: 'Call this number.' }],
      ['delete', { ...deletedAnswer, words: null }],
      ['delete', { ...deletedAnswer, repeat: 'Now and then' }],
    ];
    for (const [tool, answer] of wrong) {
      const message = reply('ab', [reminderStep(tool, answer as object)]);
      expect(shown(message), `${tool} ${JSON.stringify(answer)}`).toEqual(PLAIN);
    }
    for (const result of ['Reminder set.', JSON.stringify(setAnswer).slice(0, -1)]) {
      expect(shown(reply('ab', [reminderStep('set', {}, { result })]))).toEqual(PLAIN);
    }
  });

  // Answers are stored, and a page can be open for longer than a tool stays as it is.
  test('a deleted one has its repeat, and its line also without one', () => {
    const { repeat, ...withoutRepeat } = deletedAnswer;
    for (const [answer, shownRepeat] of [
      [deletedAnswer, repeat],
      [{ ...deletedAnswer, repeat: null }, null],
      [withoutRepeat, null],
    ] as const) {
      const [, part] = replyParts(reply('ab', [reminderStep('delete', answer)]), NONE);
      expect(part).toMatchObject({ reminder: { act: 'deleted', repeat: shownRepeat } });
    }
  });

  test('a member that the page does not know changes nothing', () => {
    const { before } = changedAnswer;
    const unknown = { note: 'more', wordsOfOthers: ['x'] };
    const withUnknown = { ...changedAnswer, ...unknown, before: { ...before, ...unknown } };
    const ofAnotherTool = { before: 'x', isPaused: true };
    for (const [known, more] of [
      [reminderStep('set', setAnswer), { ...setAnswer, ...unknown, ...ofAnotherTool }],
      [reminderStep('change', changedAnswer), { ...withUnknown, besideOtherText: true }],
      [reminderStep('delete', deletedAnswer), { ...deletedAnswer, ...unknown, ...ofAnotherTool }],
    ] as const) {
      const given = { ...known, result: JSON.stringify(more) };
      expect(shown(reply('ab', [given]))).toEqual(LINE);
      expect(replyParts(reply('ab', [given]), NONE)).toEqual(
        replyParts(reply('ab', [known]), NONE),
      );
    }
  });

  test('200 characters count as one each, as the server counts them', () => {
    const answer = { ...setAnswer, words: '\u{1F33F}'.repeat(200) };
    expect(shown(reply('ab', [reminderStep('set', answer)]))).toEqual(LINE);
  });

  test('it ends the run of step lines and is never folded', () => {
    const names = ['Bash', 'Read', 'Bash', 'Read'];
    const before = names.map((name, index) => ({ ...step(`${index + 10}`, 1), name }));
    const after = names.map((name, index) => ({ ...step(`${index + 20}`, 1), name }));
    const lines = [reminderStep('set', setAnswer), reminderStep('delete', deletedAnswer)];
    const reminders = lines.map((line, index) => ({ ...line, id: `${index + 5}` }));
    expect(shown(reply('ab', [...before, ...reminders, ...after]))).toEqual([
      'a',
      '<run 10+11+12+13>',
      '!reminder-5!',
      '!reminder-6!',
      '<run 20+21+22+23>',
      'b',
    ]);
  });

  test('under a subagent it stands after the line of the outermost step, not in its steps', () => {
    const steps = [
      { ...step('4', 1), name: 'Agent' },
      reminderStep('set', setAnswer, { parentToolCallId: '4' }),
      remember('6', 1, { parentToolCallId: '4' }),
      step('7', 1, '4'),
    ];
    const message = reply('ab', steps);
    const input = { ...NONE, ...memories([save('31', '6')]) };
    expect(shown(message, input)).toEqual(['a', '<4>', '!reminder-5!', '{31}', 'b']);
    const runs = linesUnderSteps(message, input).get('4') ?? [];
    expect(runs.flat().flatMap((line) => line.steps.map(({ id }) => id))).toEqual(['7']);
  });
});

describe('the line of a loop', () => {
  test('it has what the tool stored, at the place of its step', () => {
    const message = reply('ab', [loopStep('make', madeAnswer)]);
    expect(shown(message)).toEqual(['a', '!loop-5!', 'b']);
    const loop = loopOfStep(loopStep('make', madeAnswer));
    expect(replyParts(message, NONE)[1]).toEqual({ kind: 'loop', key: 'loop-5', loop });
  });

  test('an answer that cannot be read has a line, and a failed step has that of any step', () => {
    const [, part] = replyParts(reply('ab', [loopStep('change', {})]), NONE);
    expect(part).toEqual({ kind: 'loop', key: 'loop-5', loop: 'cut off' });
    const failed = loopStep('change', {}, { status: 'failed', result: 'Not changed.' });
    expect(shown(reply('ab', [failed]))).toEqual(['a', '<5>', 'b']);
  });

  test('it ends the run of step lines and is never folded', () => {
    const names = ['Bash', 'Read', 'Bash', 'Read'];
    const before = names.map((name, index) => ({ ...step(`${index + 10}`, 1), name }));
    const after = names.map((name, index) => ({ ...step(`${index + 20}`, 1), name }));
    const loops = ['5', '6', '7', '8'].map((id) => loopStep('make', madeAnswer, { id }));
    expect(shown(reply('ab', [...before, ...loops, ...after]))).toEqual([
      'a',
      '<run 10+11+12+13>',
      '!loop-5!',
      '!loop-6!',
      '!loop-7!',
      '!loop-8!',
      '<run 20+21+22+23>',
      'b',
    ]);
  });

  test('under a subagent it stands after the line of the outermost step, not in its steps', () => {
    const message = reply('ab', [
      { ...step('4', 1), name: 'Agent' },
      loopStep('make', madeAnswer, { parentToolCallId: '4' }),
      step('7', 1, '4'),
    ]);
    expect(shown(message)).toEqual(['a', '<4>', '!loop-5!', 'b']);
    const runs = linesUnderSteps(message, NONE).get('4') ?? [];
    expect(runs.flat().flatMap((line) => line.steps.map(({ id }) => id))).toEqual(['7']);
  });
});
