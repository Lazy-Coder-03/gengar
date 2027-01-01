import { expect, test } from 'vitest';
import {
  allowBlockedSentence,
  alwaysAllowRow,
  cardKind,
  decidedLine,
  hasWords,
  longCommandSentence,
  timeLimit,
  waitingCommands,
  whyItWaits,
} from './command-card-state.ts';
import type { Command, ShownMessage, ToolCall } from './types.ts';

const NOW = new Date(2026, 0, 5, 18, 0);
const EARLIER_TODAY = new Date(2026, 0, 5, 14, 32);
const REPLY_RUNS = { isReplyRunning: true, now: NOW };
const NO_REPLY_RUNS = { isReplyRunning: false, now: NOW };

function command(values: Partial<Command> = {}): Command {
  return {
    id: '1',
    replyId: '2',
    askedByToolCallId: '4',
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

function decided(status: string, decidedAt = EARLIER_TODAY): Command {
  return command({ status, decidedAt: decidedAt.toISOString() });
}

function linesOf(count: number): string {
  return Array.from({ length: count }, (_, index) => `echo ${index}`).join('\n');
}

function step(status: string): ToolCall {
  return {
    id: '7',
    parentToolCallId: null,
    name: 'Bash',
    status,
    textPosition: 0,
    inputText: '{"command":"rm old.txt"}',
    isInputCut: false,
    result: null,
    isResultCut: false,
  };
}

function reply(id: string, commands: Command[]): ShownMessage {
  return {
    id,
    key: id,
    readLength: 0,
    role: 'assistant',
    text: '',
    status: 'done',
    error: null,
    files: [],
    toolCalls: [],
    commands,
  };
}

function formatted(date: Date, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

const TIME = formatted(EARLIER_TODAY, { hour: 'numeric', minute: '2-digit' });

test('only a waiting command that can run can be decided', () => {
  const cannotRunMessage = 'Gengar has no sudo helper yet';
  expect(cardKind(command())).toBe('waiting');
  expect(cardKind(command({ cannotRunMessage }))).toBe('cannot-run');
  expect(cardKind(command({ cannotRunMessage: '' }))).toBe('cannot-run');
  expect(cardKind(command({ status: 'always_allowed' }))).toBe('none');
  for (const status of ['allowed', 'denied', 'used']) {
    expect(cardKind(command({ status }))).toBe('decided');
    expect(cardKind(command({ status, cannotRunMessage }))).toBe('decided');
  }
});

test.each(['expired', 'Waiting', 'waiting ', 'waiting_for_helper', '', 'constructor'])(
  'an unknown status is never waiting: %j',
  (status) => {
    expect(cardKind(command({ status }))).toBe('decided');
    expect(waitingCommands([reply('2', [command({ status })])])).toEqual([]);
  },
);

test('a command whose loop or run is over can no longer be decided', () => {
  for (const loopClosed of ['ended', 'deleted', 'run_ended'] as const) {
    expect(cardKind(command({ loopClosed }))).toBe('cannot-run');
    expect(waitingCommands([reply('2', [command({ loopClosed })])])).toEqual([]);
    expect(cardKind(command({ loopClosed, status: 'denied' }))).toBe('decided');
  }
  expect(cardKind(command({ loopClosed: null }))).toBe('waiting');
});

test('the waiting commands come in the order of the chat', () => {
  const messages = [
    reply('2', [
      command({ id: '9' }),
      command({ id: '3', status: 'denied' }),
      command({ id: '4', cannotRunMessage: 'Gengar has no sudo helper yet' }),
      command({ id: '1' }),
    ]),
    reply('5', []),
    reply('6', [command({ id: '8', status: 'always_allowed' }), command({ id: '2' })]),
  ];
  expect(waitingCommands(messages).map(({ id }) => id)).toEqual(['9', '1', '2']);
});

const REPLY_RUNNING = 'You can allow it once the reply has ended.';
const NO_EXPLANATION = 'You can allow it once there is an explanation.';
const COMMAND_CUT = 'Show the whole command before you allow it.';

const OTHER_DECISION = 'You can allow it once your other decision has arrived.';

test.each([
  { busy: true, other: true, explained: false, cut: true, sentence: REPLY_RUNNING },
  { busy: true, other: false, explained: true, cut: false, sentence: REPLY_RUNNING },
  { busy: false, other: true, explained: false, cut: true, sentence: OTHER_DECISION },
  { busy: false, other: true, explained: true, cut: false, sentence: OTHER_DECISION },
  { busy: false, other: false, explained: false, cut: true, sentence: NO_EXPLANATION },
  { busy: false, other: false, explained: false, cut: false, sentence: NO_EXPLANATION },
  { busy: false, other: false, explained: true, cut: true, sentence: COMMAND_CUT },
  { busy: false, other: false, explained: true, cut: false, sentence: undefined },
])(
  'why Allow cannot be pressed: busy $busy, other decision $other, explained $explained, cut $cut',
  ({ busy, other, explained, cut, sentence }) => {
    const input = { isChatBusy: busy, isOtherDecisionPending: other };
    expect(allowBlockedSentence({ ...input, hasExplanation: explained, isCommandCut: cut })).toBe(
      sentence,
    );
  },
);

const ALWAYS_NOW = 'You always allow this command now, but this one asked before that.';
const ALWAYS_ASKS = 'A command like this always asks.';

test.each([
  { pending: true, blocked: COMMAND_CUT, can: true, always: true, row: {} },
  { pending: true, blocked: undefined, can: true, always: false, row: {} },
  { pending: false, blocked: COMMAND_CUT, can: false, always: false, row: COMMAND_CUT },
  { pending: false, blocked: COMMAND_CUT, can: true, always: true, row: COMMAND_CUT },
  { pending: false, blocked: undefined, can: false, always: true, row: ALWAYS_ASKS },
  { pending: false, blocked: undefined, can: false, always: false, row: ALWAYS_ASKS },
  // As a server that sends less than this page expects.
  { pending: false, blocked: undefined, can: undefined, always: undefined, row: ALWAYS_ASKS },
  { pending: false, blocked: undefined, can: true, always: true, row: ALWAYS_NOW },
  { pending: false, blocked: undefined, can: true, always: false, row: 'the button' },
])(
  'the row under the buttons holds the first that applies: pending $pending, blocked $blocked, can $can, always $always',
  ({ pending, blocked, can, always, row }) => {
    const { sentence, isOffered } = alwaysAllowRow({
      isDecisionPending: pending,
      blockedSentence: blocked,
      canAlwaysAllow: can as boolean,
      isAlwaysAllowed: always as boolean,
      waitsBecause: 'sudo',
    });
    expect(isOffered).toBe(row === 'the button');
    expect(sentence).toBe(isOffered || typeof row === 'object' ? undefined : row);
  },
);

const NOT_IN_THIS_CHAT = 'It cannot be always allowed in a chat that has read code.';

test.each([
  ['code_was_read', NOT_IN_THIS_CHAT],
  // It began to wait before the chat read code.
  ['delete', NOT_IN_THIS_CHAT],
  ['send', NOT_IN_THIS_CHAT],
  ['asked_by_agent', NOT_IN_THIS_CHAT],
  ['sudo', ALWAYS_ASKS],
  ['protected_service', ALWAYS_ASKS],
  [null, ALWAYS_ASKS],
  ['spends_money', ALWAYS_ASKS],
])('why Always allow is not offered: %j', (waitsBecause, sentence) => {
  const row = alwaysAllowRow({
    isDecisionPending: false,
    blockedSentence: undefined,
    canAlwaysAllow: false,
    isAlwaysAllowed: false,
    waitsBecause,
  });
  expect(row).toEqual({ sentence, isOffered: false });
});

test.each([
  ['delete', 'It waits because it may delete files or lose work. It may do more than that.'],
  ['send', 'It waits because it may send mail.'],
  ['sudo', 'It waits because it asks for administrator rights. It may do more than that.'],
  [
    'code_was_read',
    'It waits because this chat has read code from a repository. Every command here asks first until the chat is cleared.',
  ],
  ['asked_by_agent', 'It waits because Gengar’s own check left the decision to you.'],
  ['protected_service', 'It waits because of the warning below. It may do more than that.'],
  [null, undefined],
  ['spends_money', 'It waits for your decision.'],
  ['constructor', 'It waits for your decision.'],
  ['', 'It waits for your decision.'],
])('why it waits: %j', (waitsBecause, sentence) => {
  expect(whyItWaits(waitsBecause)).toBe(sentence);
});

test('a protected service without a warning only asks', () => {
  expect(whyItWaits('protected_service', false)).toBe('It waits for your decision.');
});

test.each([
  ['It lists files.', true],
  ['', false],
  [' \n\t ', false],
  [null, false],
  [undefined, false],
])('whether a text has words: %j', (text, expected) => {
  expect(hasWords(text)).toBe(expected);
});

test.each([
  ['', undefined],
  [linesOf(12), undefined],
  [`${linesOf(12)}\n`, undefined],
  [linesOf(13), 'The command has 13 lines.'],
  [`${linesOf(13)}\n`, 'The command has 13 lines.'],
  // Blank lines count, and only the last line break is no line of its own.
  [`echo 1${'\n'.repeat(12)}echo 2`, 'The command has 13 lines.'],
  [`${linesOf(12)}\n\n`, 'The command has 13 lines.'],
  [linesOf(8003), 'The command has 8,003 lines and 70,917 characters.'],
  // One real line, however many rows it is drawn on.
  ['a'.repeat(500), undefined],
  ['a'.repeat(501), 'The command has 501 characters.'],
  [`echo ${' '.repeat(9_990)}done`, 'The command has 9,999 characters.'],
  [`${'a'.repeat(300)}\n${'b'.repeat(300)}`, 'The command has 600 characters.'],
  [`${linesOf(12)}\n${'a'.repeat(9_000)}`, 'The command has 13 lines and 9,074 characters.'],
  // A line break is no character that a reader sees.
  ['a\n'.repeat(500), 'The command has 500 lines.'],
  [`${'a'.repeat(500)}\n`, undefined],
  // By code point: this emoji is one, though its length is two, and a flag is two.
  ['🥬'.repeat(500), undefined],
  ['🥬'.repeat(501), 'The command has 501 characters.'],
  ['🇳🇴'.repeat(251), 'The command has 502 characters.'],
])('a long command says how many lines and characters it has', (text, sentence) => {
  expect(longCommandSentence(text)).toBe(sentence);
});

test('a time limit that is missing is left out', () => {
  // As a server that sends less than this page expects.
  expect(timeLimit(undefined as unknown as null)).toBeUndefined();
});

test.each([
  [600_000, 'Time limit: 10 minutes'],
  [120_000, 'Time limit: 2 minutes'],
  [119_999, 'Time limit: 119.999 seconds'],
  [150_000, 'Time limit: 150 seconds'],
  [90_000, 'Time limit: 90 seconds'],
  [60_000, 'Time limit: 60 seconds'],
  [2500, 'Time limit: 2.5 seconds'],
  [1000, 'Time limit: 1 second'],
  [999, 'Time limit: 999 milliseconds'],
  [500, 'Time limit: 500 milliseconds'],
  [1500.5, 'Time limit: 1,500.5 milliseconds'],
  [120_000.0001, 'Time limit: 120,000.0001 milliseconds'],
  [0, 'Time limit: 0 milliseconds'],
  [-120_000, 'Time limit: -120,000 milliseconds'],
  [null, undefined],
])('the time limit in words: %j', (timeout, sentence) => {
  expect(timeLimit(timeout)).toBe(sentence);
});

const DENIED = `You denied this command at ${TIME}.`;
const ALLOWED = `You allowed this command at ${TIME}.`;
const NOT_KNOWN = 'It is not known whether it ran.';

test.each([
  ['denied', undefined, NO_REPLY_RUNS, DENIED, 'It did not run.'],
  ['denied', undefined, REPLY_RUNS, DENIED, 'It did not run.'],
  ['allowed', undefined, REPLY_RUNS, ALLOWED, 'It has not run yet.'],
  [
    'allowed',
    undefined,
    NO_REPLY_RUNS,
    ALLOWED,
    'It has not run, and it can run only within 5 minutes of that.',
  ],
  ['used', 'running', REPLY_RUNS, ALLOWED, 'Gengar is working on it.'],
  ['used', 'running', NO_REPLY_RUNS, ALLOWED, NOT_KNOWN],
  ['used', 'done', NO_REPLY_RUNS, ALLOWED, 'It ran.'],
  ['used', 'done', REPLY_RUNS, ALLOWED, 'It ran.'],
  ['used', 'failed', NO_REPLY_RUNS, ALLOWED, 'It failed. It may have run in part, or not at all.'],
  ['used', 'failed', REPLY_RUNS, ALLOWED, 'It failed. It may have run in part, or not at all.'],
  ['used', 'interrupted', REPLY_RUNS, ALLOWED, NOT_KNOWN],
  ['used', 'taken_back', NO_REPLY_RUNS, ALLOWED, NOT_KNOWN],
  ['used', 'queued', REPLY_RUNS, ALLOWED, NOT_KNOWN],
  ['used', undefined, REPLY_RUNS, ALLOWED, NOT_KNOWN],
  [
    'expired',
    'done',
    REPLY_RUNS,
    'This command no longer waits.',
    'This page does not know what came of it.',
  ],
])(
  'a command not always allowed keeps its line: %s, its step %s',
  (status, stepStatus, input, decision, outcome) => {
    const usedBy = stepStatus === undefined ? undefined : step(stepStatus);
    expect(decidedLine(decided(status), usedBy, input)).toEqual({ decision, outcome });
  },
);

const ALWAYS = 'You always allow it, so it runs without asking.';

test.each([
  ['denied', undefined, NO_REPLY_RUNS, `It did not run. ${ALWAYS}`],
  ['allowed', undefined, REPLY_RUNS, `It has not run yet. ${ALWAYS}`],
  ['used', 'running', REPLY_RUNS, `Gengar is working on it. ${ALWAYS}`],
  ['used', 'done', NO_REPLY_RUNS, `It ran. ${ALWAYS}`],
  ['used', 'failed', NO_REPLY_RUNS, `It failed. It may have run in part, or not at all. ${ALWAYS}`],
  ['used', undefined, NO_REPLY_RUNS, `${NOT_KNOWN} ${ALWAYS}`],
  // Nothing more is claimed of a status that this page does not know.
  ['expired', undefined, NO_REPLY_RUNS, 'This page does not know what came of it.'],
])(
  'an always allowed command ends its line with that: %s, its step %s',
  (status, stepStatus, input, outcome) => {
    const usedBy = stepStatus === undefined ? undefined : step(stepStatus);
    const always = { ...decided(status), isAlwaysAllowed: true };
    expect(decidedLine(always, usedBy, input).outcome).toBe(outcome);
  },
);

test('an always allowed command that has not run', () => {
  const always = { ...decided('allowed'), isAlwaysAllowed: true };
  const line = decidedLine(always, undefined, NO_REPLY_RUNS);
  expect(line).toEqual({ decision: ALLOWED, outcome: `It has not run. ${ALWAYS}` });
});

test.each([
  new Date(2026, 0, 4, 14, 32),
  new Date(2025, 11, 5, 14, 32),
  new Date(2025, 0, 5, 14, 32),
])('a decision of another day names the day: %s', (decidedAt) => {
  const day = formatted(decidedAt, { day: 'numeric', month: 'short' });
  const { decision } = decidedLine(decided('denied', decidedAt), undefined, NO_REPLY_RUNS);
  expect(decision).toBe(`You denied this command on ${day} at ${TIME}.`);
});

test.each([null, 'not a time'])('a decision with the time %j is told without one', (decidedAt) => {
  const allowed = command({ status: 'allowed', decidedAt });
  const denied = command({ status: 'denied', decidedAt });
  expect(decidedLine(allowed, undefined, REPLY_RUNS).decision).toBe('You allowed this command.');
  expect(decidedLine(denied, undefined, REPLY_RUNS).decision).toBe('You denied this command.');
});
