import { beforeEach, expect, test, vi } from 'vitest';
import { createExplanationLine } from './explanation-line.ts';
import type { Answer, Command, ShownMessage } from './types.ts';

const failed: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 502, sentence: 'This command was not explained' },
};

let answers: ((answer: Answer<string>) => void)[] = [];
let explainCommand = vi.fn<(commandId: string) => Promise<Answer<string>>>();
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
  return explainCommand.mock.calls.flat();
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
    toolCalls: [],
    commands,
  };
}

test('one request is out at a time, those that cannot run last', async () => {
  const noHelper = command('4', { cannotRunMessage: 'Gengar has no sudo helper yet' });
  line.show('7', [reply(noHelper, command('5')), reply(command('6'))]);
  line.show('7', [reply(noHelper, command('5')), reply(command('6'))]);
  expect(asked()).toEqual(['5']);
  await answer(failed);
  expect(asked()).toEqual(['5', '6']);
  await answer(failed);
  expect(asked()).toEqual(['5', '6', '4']);
});

test('a command is asked for once, and again only when the owner asks', async () => {
  const messages = [reply(command('5'))];
  line.show('7', messages);
  line.askAgain('5');
  await answer(failed);
  line.show('7', []);
  line.show('7', messages);
  expect(asked()).toEqual(['5']);
  line.askAgain('5');
  line.askAgain('5');
  expect(asked()).toEqual(['5', '5']);
  await answer({ ok: true, value: 'Deletes old.txt.' });
  line.show('7', messages);
  line.askAgain('5');
  expect(asked()).toEqual(['5', '5']);
});

test('a chat that is gone gets no request and no answer, also when it is shown again', async () => {
  const heard = vi.fn();
  line.follow(heard);
  const messages = [reply(command('5'), command('6'))];
  line.show('7', messages);
  line.dropChat('7');
  expect(line.read()).toEqual({});
  await answer({ ok: true, value: 'Deletes old.txt.' });
  line.show('7', messages);
  expect(asked()).toEqual(['5']);
  expect(heard).not.toHaveBeenCalled();
  expect(line.read()).toEqual({});
  expect(line.withTexts(messages)).toEqual(messages);
});

test('a text that came fills only its own command, and the other messages stay the same', async () => {
  const messages = [reply(command('5'), command('6')), reply(command('8'))];
  line.show('7', messages);
  await answer({ ok: true, value: 'Deletes old.txt.' });
  const [first, second] = line.withTexts(messages);
  expect(first?.commands.map(({ explanation }) => explanation)).toEqual(['Deletes old.txt.', null]);
  expect(second).toBe(messages[1]);
  const read = [reply(command('5', { explanation: 'From the server.' }))];
  expect(line.withTexts(read)).toEqual(read);
});
