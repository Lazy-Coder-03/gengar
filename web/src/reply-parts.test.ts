import { expect, test } from 'vitest';
import { findToolCall, replyParts } from './reply-parts.ts';
import type { Command, ShownMessage, ToolCall } from './types.ts';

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
    toolCalls,
    commands,
  };
}

/** The parts in short: a text as it is, a card as the id of its command in brackets. */
function shown(message: ShownMessage): string[] {
  return replyParts(message).map((part) =>
    part.kind === 'text' ? part.text : `[${part.command.id}]`,
  );
}

function shownText(message: ShownMessage): string {
  return replyParts(message)
    .map((part) => (part.kind === 'text' ? part.text : ''))
    .join('');
}

test('a reply without cards is one piece', () => {
  const text = 'First.\n\nThen.';
  const steps = [step('4', 6)];
  expect(replyParts(reply(text, steps))).toEqual([{ kind: 'text', key: 'text-0', text }]);
  const alwaysAllowed = command('1', '4', { status: 'always_allowed' });
  expect(shown(reply(text, steps, [alwaysAllowed]))).toEqual([text]);
  expect(replyParts(reply(''))).toEqual([]);
  expect(replyParts(reply('', steps, [alwaysAllowed]))).toEqual([]);
});

test('a card stands where its step asked', () => {
  const asked = command('1', '4');
  const parts = replyParts(reply('I remove it now.', [step('3', 2), step('4', 8)], [asked]));
  expect(parts).toEqual([
    { kind: 'text', key: 'text-0', text: 'I remove' },
    { kind: 'command', key: 'command-1', command: asked },
    { kind: 'text', key: 'text-1', text: ' it now.' },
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
  expect(shown(reply('Text', steps, [command('1', '4')]))).toEqual(['[1]', 'Text']);
  expect(shown(reply('Text', steps, [command('1', '5')]))).toEqual(['Text', '[1]']);
  expect(shown(reply('', steps, [command('1', '4')]))).toEqual(['[1]']);
});

test('cards stand in the order of the text, and at one place in the order of the commands', () => {
  const steps = [step('4', 1), step('5', 3), step('6', 3)];
  const commands = [command('9', '6'), command('8', '5'), command('7', '4')];
  expect(shown(reply('abcd', steps, commands))).toEqual(['a', '[7]', 'bc', '[9]', '[8]', 'd']);
});

test('a card asked for under a subagent stands at the outermost step', () => {
  const steps = [step('4', 1), step('5', 2, '4'), step('6', 3, '5')];
  expect(shown(reply('abcd', steps, [command('1', '6')]))).toEqual(['a', '[1]', 'bcd']);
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
      expect(replyParts(message).filter(({ kind }) => kind === 'command')).toHaveLength(2);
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
  const steps = [step('4', 3), step('5', 5), step('6', 5)];
  const commands = [command('1', '4'), command('2', '5'), command('3', '6')];
  const before = replyParts(reply('One\n\nTwo', steps, commands));
  const after = replyParts(reply('One\n\nTwo and three', steps, commands));
  expect(before.map(({ key }) => key)).toEqual([
    'text-0',
    'command-1',
    'command-2',
    'command-3',
    'text-1',
  ]);
  expect(after.slice(0, -1)).toEqual(before.slice(0, -1));
  expect(after.at(-1)).toEqual({ kind: 'text', key: 'text-1', text: 'Two and three' });
});

test('a step is found in a later reply', () => {
  const used = step('7', 0);
  const messages = [reply('a', [step('4', 0)]), reply('b'), reply('c', [step('6', 0), used])];
  expect(findToolCall(messages, '7')).toBe(used);
  expect(findToolCall(messages, '99')).toBeUndefined();
  expect(findToolCall(messages, null)).toBeUndefined();
});
