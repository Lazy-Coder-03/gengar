import { beforeEach, expect, test, vi } from 'vitest';
import { createExplanationLine } from './explanation-line.ts';
import type { Answer, Api, Command, ShownMessage } from './types.ts';

const failed: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 502, sentence: 'This command was not explained' },
};

let answers: ((answer: Answer<string>) => void)[] = [];
let explainCommand = vi.fn<Api['explainCommand']>();
let line: ReturnType<typeof createExplanationLine>;

beforeEach(() => {
  answers = [];
  explainCommand = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
  line = createExplanationLine(explainCommand);
});

/** Answers the one request that is out. */
async function answer(given: Answer<string>) {
  const [resolve, ...others] = answers;
  if (!resolve || others.length > 0) throw new Error(`${answers.length} requests are out`);
  answers = [];
  resolve(given);
  await new Promise((done) => setTimeout(done));
}

function asked() {
  return explainCommand.mock.calls.map(([commandId]) => commandId);
}

function command(id: string, changes: Partial<Command> = {}): Command {
  return {
    id,
    replyId: '2',
    askedByToolCallId: null,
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
    ...changes,
  };
}

function reply(...commands: Command[]): ShownMessage {
  return {
    id: '2',
    key: '2',
    role: 'assistant',
    text: '',
    readLength: 0,
    status: 'done',
    error: null,
    files: [],
    toolCalls: [],
    commands,
  };
}

test('one request is out at a time, those that cannot run last', async () => {
  const noHelper = command('4', { cannotRunMessage: 'Gengar has no sudo helper yet' });
  line.show('7', [noHelper, command('5'), command('6')]);
  line.show('7', [noHelper, command('5'), command('6')]);
  expect(asked()).toEqual(['5']);
  await answer(failed);
  expect(asked()).toEqual(['5', '6']);
  await answer(failed);
  expect(asked()).toEqual(['5', '6', '4']);
});

test('a command is asked for once, and again only when the owner asks', async () => {
  const commands = [command('5')];
  line.show('7', commands);
  line.askAgain('5');
  await answer(failed);
  line.show('7', []);
  line.show('7', commands);
  expect(asked()).toEqual(['5']);
  line.askAgain('5');
  line.askAgain('5');
  expect(explainCommand.mock.calls).toEqual([
    ['5', false],
    ['5', true],
  ]);
  await answer({ ok: true, value: 'Deletes old.txt.' });
  line.show('7', commands);
  line.askAgain('5');
  expect(asked()).toEqual(['5', '5']);
});

test.each(['', ' \n'])('an explanation without words is asked for: %j', async (explanation) => {
  const messages = [reply(command('5', { explanation }))];
  line.show('7', messages[0]?.commands ?? []);
  expect(asked()).toEqual(['5']);
  expect(line.read()).toEqual({ 5: { kind: 'on-its-way' } });
  await answer({ ok: true, value: 'Deletes old.txt.' });
  expect(line.withTexts(messages)[0]?.commands[0]?.explanation).toBe('Deletes old.txt.');
});

test('a chat that is gone gets no request and no answer, also when it is shown again', async () => {
  const heard = vi.fn();
  line.follow(heard);
  const commands = [command('5'), command('6')];
  line.show('7', commands);
  line.dropChat('7');
  expect(line.read()).toEqual({});
  await answer({ ok: true, value: 'Deletes old.txt.' });
  line.show('7', commands);
  expect(asked()).toEqual(['5']);
  expect(heard).not.toHaveBeenCalled();
  expect(line.read()).toEqual({});
  expect(line.withTexts([reply(...commands)])).toEqual([reply(...commands)]);
});

test('a deleted chat leaves nothing behind', async () => {
  line.show('7', [command('5'), command('6')]);
  await answer({ ok: true, value: 'Deletes old.txt.' });
  await answer(failed);
  line.show('8', [command('8'), command('9')]);
  await answer({ ok: true, value: 'Deletes new.txt.' });
  await answer(failed);
  line.dropChat('7');
  expect(line.read()).toEqual({ 9: { kind: 'none' } });
  const [ofDeleted, ofOther] = line.withTexts([reply(command('5')), reply(command('8'))]);
  expect(ofDeleted).toEqual(reply(command('5')));
  expect(ofOther?.commands[0]?.explanation).toBe('Deletes new.txt.');
});

test('a text that came fills only its own command, and the other messages stay the same', async () => {
  const messages = [reply(command('5'), command('6')), reply(command('8'))];
  line.show(
    '7',
    messages.flatMap(({ commands }) => commands),
  );
  await answer({ ok: true, value: 'Deletes old.txt.' });
  const [first, second] = line.withTexts(messages);
  expect(first?.commands.map(({ explanation }) => explanation)).toEqual(['Deletes old.txt.', null]);
  expect(second).toBe(messages[1]);
  const read = [reply(command('5', { explanation: 'From the server.' }))];
  expect(line.withTexts(read)).toEqual(read);
});
