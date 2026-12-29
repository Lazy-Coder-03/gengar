import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createCommandGate } from './command-gate.ts';
import { applyMigrations } from './migrate.ts';
import { createStore, ReplyEndedError } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

// Every command here is only read as text. No test runs one.

const now = new Date('2026-01-05T10:00:00Z');
const reply = { chatId: '7', replyId: '12' };
const callId = 'call-1';
const ACCEPTED_MEMBERS = '`command`, `description` and `timeout` only';

let loggedErrors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  loggedErrors = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function open({ isApproved = false, isAlwaysAllowed = false, hasReadCode = false } = {}) {
  const store = {
    useApproval: vi.fn(async (_use: object) => isApproved),
    useAllowedCommand: vi.fn(async (_use: object) => isAlwaysAllowed),
    addWaitingCommand: vi.fn(
      async (
        _command: object,
      ): Promise<{ commandId: string } | { refused: 'too_many_waiting' }> => ({
        commandId: '3',
      }),
    ),
    noteCodeRead: vi.fn(async (_reply: object) => true),
    noteOtherText: vi.fn(async (_reply: object) => true),
    hasReadCode: vi.fn(async (_chatId: string) => hasReadCode),
    hasReadCodeWhileRunning: vi.fn(async (_reply: object) => hasReadCode),
  };
  return { store, gate: createCommandGate({ store, ...reply, now: () => now }) };
}

function expectNoStoreCall(store: ReturnType<typeof open>['store']) {
  expect(store.useApproval).not.toHaveBeenCalled();
  expect(store.useAllowedCommand).not.toHaveBeenCalled();
  expect(store.addWaitingCommand).not.toHaveBeenCalled();
  expect(store.hasReadCode).not.toHaveBeenCalled();
  expect(store.hasReadCodeWhileRunning).not.toHaveBeenCalled();
  expect(store.noteOtherText).not.toHaveBeenCalled();
}

const refusedInputs: [name: string, input: unknown][] = [
  ['no input', undefined],
  ['null', null],
  ['a text', 'ls'],
  ['a list', ['ls']],
  ['a list with a command', Object.assign([], { command: 'ls' })],
  ['no command', { description: 'List files' }],
  ['a command that is no text', { command: ['ls'] }],
  ['allowed_domains', { command: 'ls', allowed_domains: ['example.com'] }],
  ['run_in_background', { command: 'ls', run_in_background: true }],
  ['dangerouslyDisableSandbox', { command: 'ls', dangerouslyDisableSandbox: true }],
  ['a description that is no text', { command: 'ls', description: { text: 'List files' } }],
  ['a description of 1,001 characters', { command: 'ls', description: 'a'.repeat(1_001) }],
  ['a description of 100,000 characters', { command: 'ls', description: 'a'.repeat(100_000) }],
  ['a timeout that is no number', { command: 'ls', timeout: '1000' }],
  ['a timeout of null', { command: 'ls', timeout: null }],
  ['a timeout of Infinity', { command: 'ls', timeout: Number.POSITIVE_INFINITY }],
  ['a timeout of NaN', { command: 'ls', timeout: Number.NaN }],
  ['an empty command', { command: '' }],
  ['a blank command', { command: ' \n\t' }],
  ['a command of 10,001 characters', { command: 'a'.repeat(10_001) }],
  ['a NUL', { command: 'ls \u0000' }],
  ['a carriage return', { command: 'touch a\rls' }],
  ['an escape character', { command: 'ls \u001b[8m' }],
  ['U+0085', { command: 'ls \u0085' }],
  ['U+202E', { command: 'ls \u202e' }],
  ['U+200B', { command: 'l\u200bs' }],
  ['U+0600', { command: 'ls \u0600' }],
  ['U+3164', { command: 'ls \u3164' }],
  ['U+00A0', { command: 'echo done\u00a0#; ls' }],
  ['U+3000', { command: 'ls \u3000' }],
  ['U+2800', { command: 'ls \u2800' }],
  ['U+FFFC', { command: 'ls \ufffc' }],
  ['U+1D159', { command: 'ls \u{1d159}' }],
  ['U+202E in the description', { command: 'ls', description: 'List \u202efiles' }],
  ['U+2028', { command: 'ls \u2028' }],
  ['U+2029', { command: 'ls \u2029' }],
  ['U+E000', { command: 'ls \ue000' }],
  ['U+0378', { command: 'ls \u0378' }],
  ['U+FFFF', { command: 'ls \uffff' }],
  ['a lone surrogate', { command: 'ls \ud800' }],
  ['5 marks on a letter', { command: `ls x${'\u0305'.repeat(5)}` }],
  ['5 enclosing marks on a letter', { command: `ls x${'\u20dd'.repeat(5)}` }],
  ['5 marks in the description', { command: 'ls', description: `x${'\u0305'.repeat(5)}` }],
  ['a mark on a quote', { command: "cp 'a'\u0301 b" }],
  ['a mark on a blank', { command: 'ls \u0301a' }],
  ['a mark on a line break', { command: 'ls\n\u0301a' }],
  ['a mark on an operator', { command: 'ls |\u0305 sh' }],
  ['a mark on a tilde', { command: 'ls ~\u0301' }],
  ['a mark at the start', { command: '\u0301ls' }],
  ['17 marks beside a letter', { command: `ls \u1000${'\u102c'.repeat(17)}` }],
  ['17 Hangul letters in one', { command: `ls ${'\u1112'.repeat(17)}` }],
  ['9 Devanagari letters in one', { command: `ls ${'\u0915\u094d'.repeat(8)}\u0915` }],
];

describe('an input the gate cannot show whole', () => {
  // The store would say yes to each, so only the check of the input can refuse it.
  test.each(refusedInputs)('%s is refused before any store call', async (_name, input) => {
    const { gate, store } = open({ isApproved: true, isAlwaysAllowed: true });
    expect(await gate.before({ callId, input })).toStrictEqual({
      verdict: 'refuse',
      message: expect.stringContaining(ACCEPTED_MEMBERS),
    });
    expectNoStoreCall(store);
  });

  test('the refusal of another member names it and says that the network is closed', async () => {
    const input = { command: 'ls', allowed_domains: ['example.com'] };
    expect(await open().gate.before({ callId, input })).toStrictEqual({
      verdict: 'refuse',
      message:
        'The command was not run. The member `allowed_domains` is not accepted, and the network is closed for commands. Make the call again with `command`, `description` and `timeout` only.',
    });
  });

  test.each([
    [
      { command: 'git commit -m "\u2764\ufe0f\u200b"' },
      '`command` holds U+FE0F, which the page does not show clearly. Leave it out, or write a plain space in its place.',
    ],
    [
      { command: 'ls \u0000' },
      '`command` holds U+0000, which the page does not show clearly. Leave it out, or write a plain space in its place.',
    ],
    [
      { command: 'ls', description: 'List \u202efiles' },
      '`description` holds U+202E, which the page does not show clearly. Leave it out, or write a plain space in its place.',
    ],
    [
      { command: 'a'.repeat(10_001) },
      '`command` is longer than 10000 characters. Shorten or split it.',
    ],
    [
      { command: 'ls', description: 'a'.repeat(1_001) },
      '`description` is longer than 1000 characters. Shorten or split it.',
    ],
    [
      { command: `ls x${'\u1ab0'.repeat(40)}` },
      '`command` holds marks or joined letters that the page does not show clearly: a mark that stands on no letter, or too many in one place. Leave them out.',
    ],
  ])('the refusal of a text says what to change: %#', async (input, problem) => {
    expect(await open().gate.before({ callId, input })).toStrictEqual({
      verdict: 'refuse',
      message: `The command was not run. ${problem} A call takes \`command\`, \`description\` and \`timeout\` only.`,
    });
  });

  test('the name of another member is cut and cleaned', async () => {
    const input = { command: 'ls', [`a\`\n\u202e${'b'.repeat(100_000)}`]: true };
    expect(await open().gate.before({ callId, input })).toMatchObject({
      message: expect.stringContaining(`The member \`a???${'b'.repeat(46)}\` is not accepted`),
    });
  });

  test.each([
    ['all three members', { command: 'ls', description: 'List files', timeout: 1000 }],
    ['a newline and a tab', { command: 'ls\n\techo done' }],
    ['a letter outside ASCII', { command: 'echo caf\u00e9 \u{1F96C}' }],
    ['4 marks on a letter', { command: `ls x${'\u0305'.repeat(4)}` }],
    ['16 marks beside a letter', { command: `ls \u1000${'\u102c'.repeat(16)}` }],
    ['a mark on a digit', { command: 'ls 1\u0301' }],
    ['16 Hangul letters in one', { command: `ls ${'\u1112'.repeat(16)}` }],
    ['a Vietnamese name in single marks', { command: `ls ${'Tiếng Việt'.normalize('NFD')}` }],
    ['a Hebrew name with points', { command: 'ls \u05e9\u05c1\u05b8\u05dc\u05d5\u05b9\u05dd' }],
    ['a Thai name', { command: 'ls ที่นี่' }],
    ['a Burmese word with 5 marks, 3 of them beside the letter', { command: 'ls မြွှောက်' }],
    ['a Hindi name', { command: 'ls स्वास्थ्य' }],
    ['a Korean name in single letters', { command: `ls ${'한국어'.normalize('NFD')}` }],
    ['a command of 10,000 characters', { command: 'a'.repeat(10_000) }],
    ['a description of 1,000 characters', { command: 'ls', description: 'a'.repeat(1_000) }],
  ])('%s: accepted', async (_name, input) => {
    expect(await open().gate.before({ callId, input })).toStrictEqual({ verdict: 'check' });
  });
});

describe('before a command', () => {
  test.each(['ls', 'rm notes.md', 'mail ada', 'docker ps'])(
    'an approval lets it run once: %s',
    async (command) => {
      const { gate, store } = open({ isApproved: true });
      const input = { command, description: 'Try it', timeout: 1000 };
      expect(await gate.before({ callId, input })).toStrictEqual({ verdict: 'run' });
      expect(store.useApproval).toHaveBeenCalledExactlyOnceWith({ ...reply, callId, input, now });
      expect(store.useApproval.mock.calls[0]?.[0]).toHaveProperty('input', input);
      expect(store.useAllowedCommand).not.toHaveBeenCalled();
    },
  );

  test.each(['sudo ls', 'docker ps', 'sudo docker ps'])(
    'sudo or a protected service waits, also when always allowed: %s',
    async (command) => {
      const { gate, store } = open({ isAlwaysAllowed: true });
      expect(await gate.before({ callId, input: { command } })).toStrictEqual({ verdict: 'wait' });
      expect(store.useApproval).toHaveBeenCalledOnce();
      expect(store.useAllowedCommand).not.toHaveBeenCalled();
    },
  );

  test.each(['ls', 'rm notes.md', 'mail ada'])('always allowed runs: %s', async (command) => {
    const { gate, store } = open({ isAlwaysAllowed: true });
    const input = { command, description: 'Try it', timeout: 1000 };
    expect(await gate.before({ callId, input })).toStrictEqual({ verdict: 'run' });
    expect(store.useAllowedCommand).toHaveBeenCalledExactlyOnceWith({
      ...reply,
      callId,
      input,
      command,
    });
  });

  test.each([
    ['rm notes.md', 'wait'],
    ['mail ada', 'wait'],
    ['ls', 'check'],
  ])('without an approval or an entry: %s gives %s', async (command, verdict) => {
    const { gate, store } = open();
    expect(await gate.before({ callId, input: { command } })).toStrictEqual({ verdict });
    expect(store.addWaitingCommand).not.toHaveBeenCalled();
  });
});

describe('the mark of other text', () => {
  const answers = [
    { verdict: 'run', settings: { isApproved: true } },
    { verdict: 'run', settings: { isAlwaysAllowed: true } },
    { verdict: 'check', settings: {} },
  ];

  test.each(answers)('is stored before the answer $verdict: $settings', async (row) => {
    const { gate, store } = open(row.settings);
    const storing = Promise.withResolvers<boolean>();
    store.noteOtherText.mockReturnValue(storing.promise);
    const answered = vi.fn();
    const answering = gate.before({ callId, input: { command: 'ls' } }).then(answered);
    await vi.waitFor(() => expect(store.noteOtherText).toHaveBeenCalledExactlyOnceWith(reply));
    await new Promise((resolve) => setImmediate(resolve));
    expect(answered).not.toHaveBeenCalled();
    storing.resolve(true);
    await answering;
    expect(answered).toHaveBeenCalledExactlyOnceWith({ verdict: row.verdict });
  });

  test.each(answers)('refuses in place of $verdict when not stored: $settings', async (row) => {
    const refusal = {
      verdict: 'refuse',
      message:
        'The command was not run, because the server could not check it. Do not try it in another form.',
    };
    const input = { command: 'ls' };
    const ended = open(row.settings);
    ended.store.noteOtherText.mockResolvedValue(false);
    expect(await ended.gate.before({ callId, input })).toStrictEqual(refusal);
    const failed = open(row.settings);
    failed.store.noteOtherText.mockRejectedValue(new TypeError('secret-text'));
    expect(await failed.gate.before({ callId, input })).toStrictEqual(refusal);
    expect(loggedErrors.mock.calls).toEqual([
      ['A command could not be checked (Error)'],
      ['A command could not be checked (TypeError)'],
    ]);
  });

  test.each(['rm notes.md', 'sudo ls', 'docker ps'])(
    'is not stored for a command that waits: %s',
    async (command) => {
      const { gate, store } = open();
      expect(await gate.before({ callId, input: { command } })).toStrictEqual({ verdict: 'wait' });
      await gate.wait({ callId, input: { command } });
      expect(store.noteOtherText).not.toHaveBeenCalled();
    },
  );

  test.each([false, true])(
    'a command waits when a code call begins while it is stored, always allowed: %s',
    async (isAlwaysAllowed) => {
      const { gate, store } = open({ isAlwaysAllowed });
      store.noteOtherText.mockImplementation(async () => {
        await gate.noteCodeRead();
        return true;
      });
      expect(await gate.before({ callId, input: { command: 'ls' } })).toStrictEqual({
        verdict: 'wait',
      });
    },
  );
});

describe('in a chat that read code', () => {
  test.each(['ls', 'rm notes.md', 'mail ada', 'sudo ls', 'docker ps'])(
    'a command waits, also when always allowed: %s',
    async (command) => {
      const { gate, store } = open({ hasReadCode: true, isAlwaysAllowed: true });
      expect(await gate.before({ callId, input: { command } })).toStrictEqual({ verdict: 'wait' });
      expect(store.useApproval).toHaveBeenCalledOnce();
      expect(store.useAllowedCommand).not.toHaveBeenCalled();
    },
  );

  test('the chat of the reply is the one that is asked about', async () => {
    const { gate, store } = open();
    await gate.before({ callId, input: { command: 'ls' } });
    expect(store.hasReadCodeWhileRunning).toHaveBeenCalledExactlyOnceWith(reply);
    await gate.wait({ callId, input: { command: 'ls' } });
    expect(store.hasReadCode).toHaveBeenCalledExactlyOnceWith(reply.chatId);
  });

  test.each(['ls', 'rm notes.md', 'docker ps'])('an approval runs once: %s', async (command) => {
    const { gate } = open({ hasReadCode: true, isApproved: true });
    expect(await gate.before({ callId, input: { command } })).toStrictEqual({ verdict: 'run' });
  });

  test.each([
    ['sudo ls', 'sudo'],
    ['docker ps', 'protected_service'],
    ['rm notes.md', 'code_was_read'],
    ['mail ada', 'code_was_read'],
    ['ls', 'code_was_read'],
  ])(
    'code_was_read comes after sudo and a protected service: %s',
    async (command, waitsBecause) => {
      const { gate, store } = open({ hasReadCode: true });
      const sentence = await gate.wait({ callId, input: { command } });
      expect(sentence).toContain('It waits for a decision in the page.');
      expect(store.addWaitingCommand).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ command, waitsBecause }),
      );
    },
  );
});

describe('once a code call has begun', () => {
  test('the mark is stored for the reply', async () => {
    const { gate, store } = open();
    await gate.noteCodeRead();
    expect(store.noteCodeRead).toHaveBeenCalledExactlyOnceWith(reply);
  });

  test('a command waits without asking the store', async () => {
    const { gate, store } = open({ isAlwaysAllowed: true });
    await gate.noteCodeRead();
    const input = { command: 'ls' };
    expect(await gate.before({ callId, input })).toStrictEqual({ verdict: 'wait' });
    await gate.wait({ callId, input });
    expect(store.addWaitingCommand.mock.calls[0]?.[0]).toHaveProperty(
      'waitsBecause',
      'code_was_read',
    );
    expect(store.hasReadCode).not.toHaveBeenCalled();
    expect(store.hasReadCodeWhileRunning).not.toHaveBeenCalled();
    expect(store.useAllowedCommand).not.toHaveBeenCalled();
  });

  test('a command waits also before the mark is stored', async () => {
    const { gate, store } = open();
    store.noteCodeRead.mockReturnValue(new Promise(() => {}));
    void gate.noteCodeRead();
    expect(await gate.before({ callId, input: { command: 'ls' } })).toStrictEqual({
      verdict: 'wait',
    });
  });

  test.each(['useApproval', 'hasReadCodeWhileRunning', 'useAllowedCommand'] as const)(
    'a command waits when the code call begins during %s',
    async (method) => {
      for (const isAlwaysAllowed of [false, true]) {
        const { gate, store } = open();
        store.useAllowedCommand.mockResolvedValue(isAlwaysAllowed);
        const answer = method === 'useAllowedCommand' && isAlwaysAllowed;
        store[method].mockImplementation(async () => {
          await gate.noteCodeRead();
          return answer;
        });
        expect(await gate.before({ callId, input: { command: 'ls' } })).toStrictEqual({
          verdict: 'wait',
        });
      }
    },
  );

  test('a mark that is not stored rejects, and commands wait all the same', async () => {
    const ended = open();
    ended.store.noteCodeRead.mockResolvedValue(false);
    await expect(ended.gate.noteCodeRead()).rejects.toBeInstanceOf(ReplyEndedError);
    const failed = open();
    failed.store.noteCodeRead.mockRejectedValue(new TypeError('No connection'));
    await expect(failed.gate.noteCodeRead()).rejects.toThrow('No connection');
    for (const { gate } of [ended, failed]) {
      expect(await gate.before({ callId, input: { command: 'ls' } })).toStrictEqual({
        verdict: 'wait',
      });
    }
  });
});

describe('a command that waits', () => {
  test.each([
    ['sudo docker ps', { isSudo: true, protectedService: 'docker', waitsBecause: 'sudo' }],
    ['docker ps', { isSudo: false, protectedService: 'docker', waitsBecause: 'protected_service' }],
    ['rm notes.md', { isSudo: false, protectedService: null, waitsBecause: 'delete' }],
    ['mail ada', { isSudo: false, protectedService: null, waitsBecause: 'send' }],
    ['ls', { isSudo: false, protectedService: null, waitsBecause: 'asked_by_agent' }],
  ])('%s is stored with its kind', async (command, kind) => {
    const { gate, store } = open();
    const input = { command, description: 'Try it', timeout: 1000 };
    const sentence = await gate.wait({ callId, input });
    expect(store.addWaitingCommand).toHaveBeenCalledExactlyOnceWith({
      ...reply,
      callId,
      input,
      command,
      ...kind,
      isCodeNoted: false,
    });
    const whenItCanRun = kind.isSudo
      ? 'It uses sudo, so it cannot run until a sudo helper exists.'
      : 'It can be allowed only after this reply ends, and an approval covers one run.';
    expect(sentence).toBe(
      `The command has not run in this call. It waits for a decision in the page. ${whenItCanRun} Do not make the call again now, and do not try it in another form. Say what waits and end the reply.`,
    );
  });

  test('too many waiting commands: the sentence says that this one is not stored', async () => {
    const { gate, store } = open();
    store.addWaitingCommand.mockResolvedValue({ refused: 'too_many_waiting' });
    expect(await gate.wait({ callId, input: { command: 'sudo ls' } })).toBe(
      'The command has not run in this call and was not stored for a decision, because too many commands wait already. Do not try it in another form.',
    );
  });
});

describe('every doubt is a no', () => {
  // The text of an error can hold the command.
  const failure = new TypeError('secret-text');

  test.each(['useApproval', 'hasReadCodeWhileRunning', 'useAllowedCommand'] as const)(
    'when %s fails, the command is refused',
    async (method) => {
      const { gate, store } = open();
      store[method].mockRejectedValue(failure);
      expect(await gate.before({ callId, input: { command: 'ls' } })).toStrictEqual({
        verdict: 'refuse',
        message:
          'The command was not run, because the server could not check it. Do not try it in another form.',
      });
      expect(loggedErrors.mock.calls).toEqual([['A command could not be checked (TypeError)']]);
    },
  );

  test.each(['addWaitingCommand', 'hasReadCode'] as const)(
    'when %s fails, the sentence says that nothing was stored',
    async (method) => {
      const { gate, store } = open();
      store[method].mockRejectedValue(failure);
      expect(await gate.wait({ callId, input: { command: 'ls' } })).toBe(
        'The command has not run in this call and was not stored for a decision, because the server failed. Do not try it in another form.',
      );
      expect(loggedErrors.mock.calls).toEqual([['A waiting command was not stored (TypeError)']]);
    },
  );

  test.each(refusedInputs)('%s is never stored to wait', async (_name, input) => {
    const { gate, store } = open();
    const sentence = await gate.wait({ callId, input });
    expect(sentence).toContain('The command was not run.');
    expect(sentence).toContain(ACCEPTED_MEMBERS);
    expect(sentence).toContain('Nothing was stored for a decision.');
    expectNoStoreCall(store);
  });
});

databaseTest(
  'with the real store, an allowed command runs once and then waits again',
  { timeout: 20_000 },
  async () => {
    const { pool, drop } = await createTestSchema(url ?? '');
    try {
      await applyMigrations(pool);
      const store = createStore(pool);
      const chatId = await store.createChat();
      const asking = await store.startReply({
        chatId,
        text: 'Delete my notes',
        sendId: randomUUID(),
        model: 'sonnet',
        effort: 'medium',
      });
      const input = { command: 'rm notes.md', description: 'Delete the notes', timeout: 1000 };
      const askingGate = createCommandGate({
        store,
        chatId,
        replyId: asking.replyId,
        now: () => now,
      });
      expect(await askingGate.before({ callId, input })).toStrictEqual({ verdict: 'wait' });
      await askingGate.wait({ callId, input });
      await store.finishReply({ replyId: asking.replyId, status: 'done' });

      const { rows } = await pool.query('select id, waits_because from commands');
      expect(rows).toEqual([{ id: expect.any(String), waits_because: 'delete' }]);
      const commandId = rows[0].id;
      const { replyId } = await store.allowCommand({ commandId, chatId, alwaysAllow: false, now });

      const gate = createCommandGate({ store, chatId, replyId, now: () => now });
      const reworded = { ...input, description: 'Remove the notes' };
      expect(await gate.before({ callId: 'call-2', input: reworded })).toStrictEqual({
        verdict: 'run',
      });
      expect(await gate.before({ callId: 'call-3', input })).toStrictEqual({ verdict: 'wait' });
    } finally {
      await drop();
    }
  },
);
