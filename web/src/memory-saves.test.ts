import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemorySaves, joinSentences, NO_MEMORIES } from './memory-saves.ts';
import { memorySave as save } from './memory-saves-test-answers.ts';
import type { ReadMemories } from './reply-parts.ts';
import type { Answer, Api, MemorySave } from './types.ts';

const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** The reads of one stay at a chat. The test answers each of them when it likes. */
function openSaves(isNewChat = false) {
  const answers: ((answer: Answer<MemorySave[]>) => void)[] = [];
  const ask = vi.fn<(chatId: string) => Promise<Answer<MemorySave[]>>>(
    () => new Promise((resolve) => answers.push(resolve)),
  );
  let shown: ReadMemories = NO_MEMORIES;
  const undoMemorySave = vi.fn<Api['undoMemorySave']>(async () => ({ ok: true, value: undefined }));
  const say = vi.fn<(words: string) => void>();
  const setMemoryPinned = vi.fn<Api['setMemoryPinned']>(async () => ({
    ok: true,
    value: undefined,
  }));
  const page = {
    showMemories(memories: ReadMemories) {
      shown = memories;
    },
    say,
    tellLoginEnded: vi.fn(),
    readChatAgain: vi.fn(),
    tellNews(wordsBefore: string[]) {
      const news = saves.takeNews();
      if (news !== '') say(joinSentences([...wordsBefore, news]));
      return news !== '';
    },
  };
  const saves = createMemorySaves(
    { readMemorySaves: ask, undoMemorySave, setMemoryPinned },
    { undos: new Set(), pins: new Set() },
    page,
    isNewChat,
  );
  return {
    ...saves,
    ask,
    undoMemorySave,
    setMemoryPinned,
    say,
    shownPins: () => [...(shown.pins ?? [])],
    shownSaves: () => shown.saves,
    shownPresses: () => [...(shown.undoPresses ?? [])],
    /** Counted from 1, in the order the reads were sent. */
    async answer(readNumber: number, given: MemorySave[] | Answer<never>) {
      answers[readNumber - 1]?.(Array.isArray(given) ? { ok: true, value: given } : given);
      await Promise.resolve();
    },
  };
}

test('a read that failed goes out once more after 3 seconds, and only once', async () => {
  const saves = openSaves();
  void saves.read('7');
  await saves.answer(1, noConnection);
  vi.advanceTimersByTime(2_999);
  expect(saves.ask).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(saves.ask.mock.calls).toEqual([['7'], ['7']]);
  await saves.answer(2, noConnection);
  expect(vi.getTimerCount()).toBe(0);

  // The next read has a second try of its own.
  void saves.read('7');
  await saves.answer(3, noConnection);
  vi.advanceTimersByTime(3_000);
  await saves.answer(4, [save('31')]);
  void saves.read('7');
  await saves.answer(5, noConnection);
  expect(saves.shownSaves()).toEqual([save('31')]);
});

test.each<[string, (saves: ReturnType<typeof openSaves>) => void, number]>([
  ['a newer read went out', (saves) => void saves.read('7'), 2],
  ['the chat was left', (saves) => saves.leave(), 1],
])('a read that failed is not tried again once %s', async (_, happens, reads) => {
  const saves = openSaves();
  void saves.read('7');
  await saves.answer(1, noConnection);
  happens(saves);
  vi.advanceTimersByTime(3_000);
  expect(saves.ask).toHaveBeenCalledTimes(reads);
});

test('a save that did not change stays the same object', async () => {
  const saves = openSaves();
  void saves.read('7');
  await saves.answer(1, [save('31'), save('32')]);
  const [first, second] = saves.shownSaves();
  void saves.read('7');
  await saves.answer(2, [save('31'), save('32', { state: 'undone' })]);
  expect(saves.shownSaves()[0]).toBe(first);
  expect(saves.shownSaves()[1]).not.toBe(second);
  expect(saves.shownSaves()[1]?.state).toBe('undone');
});

test('what the page has told of itself is no news with the next read, and what comes later is', async () => {
  const saves = openSaves();
  void saves.read('7');
  await saves.answer(1, []);
  saves.noteReplyEnded('2');
  void saves.readToldSaves('7');
  // Another read overtakes it, and that one fails first.
  void saves.read('7');
  await saves.answer(3, noConnection);
  vi.advanceTimersByTime(3_000);
  await saves.answer(4, [save('31')]);
  expect(saves.say).not.toHaveBeenCalled();
  void saves.read('7');
  await saves.answer(5, [save('31'), save('32')]);
  expect(saves.say.mock.calls).toEqual([['Remembered: Speaks Welsh']]);
});

test('a chat that was left before that read tells of its later saves again', async () => {
  const saves = openSaves();
  void saves.read('7');
  await saves.answer(1, []);
  void saves.readToldSaves('7');
  saves.leave();
  saves.noteStepsEnded(['4']);
  saves.noteReplyEnded('2');
  void saves.read('7');
  await saves.answer(3, [save('31')]);
  expect(saves.say.mock.calls).toEqual([['Remembered: Speaks Welsh']]);
});

const old = { id: '7', text: 'Likes tea', wasPinned: false, isCurrent: false };

test.each<[string, Partial<MemorySave>, string]>([
  ['that replaced nothing', {}, 'Undone: Speaks Welsh'],
  [
    'that replaced several',
    { replaced: [old, { ...old, id: '8' }] },
    'Undone: Speaks Welsh. Remembered again: 2 memories',
  ],
  [
    'whose text turns the writing direction',
    { text: 'Tea\u202E', replaced: [{ ...old, text: '\u202EMilk' }] },
    'Undone: Tea[U+202E]. Remembered again: [U+202E]Milk',
  ],
  ['without words', { text: null }, 'Undone: a memory whose words are no longer stored'],
])('the undo of a save %s is said', async (_, changes, words) => {
  const saves = openSaves();
  const given = save('31', changes);
  void saves.read('7');
  await saves.answer(1, [given]);
  saves.undo('7', given);
  await vi.waitFor(() => expect(saves.say.mock.calls).toEqual([[words]]));
});

test('what came of a lost undo is said once, though its own read never answers', async () => {
  const saves = openSaves();
  const given = save('31');
  void saves.read('7');
  await saves.answer(1, [given]);
  saves.undoMemorySave.mockResolvedValueOnce(noConnection);
  saves.undo('7', given);
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(2));
  void saves.read('7');
  await saves.answer(3, [given]);
  const notUndone = 'Not undone. Press Undo to try again.';
  expect(saves.say.mock.calls).toEqual([[notUndone]]);

  saves.undo('7', given);
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(4));
  await saves.answer(2, [given]);
  await saves.answer(4, [save('31', { state: 'undone', canUndo: false })]);
  expect(saves.say.mock.calls).toEqual([[notUndone], ['Undone: Speaks Welsh']]);
});

test('a lost undo of a save that is known to be undone gets no notice', async () => {
  const saves = openSaves();
  const given = save('31');
  void saves.read('7');
  await saves.answer(1, [given]);
  let loseAnswer = () => {};
  saves.undoMemorySave.mockReturnValueOnce(
    new Promise((resolve) => {
      loseAnswer = () => resolve(noConnection);
    }),
  );
  saves.undo('7', given);
  void saves.read('7');
  await saves.answer(2, [save('31', { state: 'undone', canUndo: false })]);
  loseAnswer();
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(3));
  await saves.answer(3, noConnection);
  expect(saves.shownPresses()).toEqual([]);
  expect(saves.say.mock.calls).toEqual([['Undone: Speaks Welsh']]);
});

test('of a lost undo in a chat whose saves could not be read, nothing is claimed', async () => {
  const saves = openSaves();
  saves.undoMemorySave.mockResolvedValueOnce(noConnection);
  saves.undo('7', save('31'));
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(1));
  await saves.answer(1, noConnection);
  expect(saves.say.mock.calls).toEqual([[expect.stringContaining('may already be undone')]]);
});

test('whoever waits for a read hears of it as soon as a newer one has ended', async () => {
  const saves = openSaves();
  const overtaken = saves.read('7');
  const newer = saves.read('7');
  await saves.answer(2, []);
  expect(await Promise.all([overtaken, newer])).toEqual([true, true]);
  const left = saves.read('7');
  saves.leave();
  expect(await left).toBe(false);
});

test('an undo on its way is not sent twice, and is not shown any more once the chat was left', () => {
  const saves = openSaves();
  saves.undo('7', save('31'));
  saves.undo('7', save('31'));
  expect(saves.undoMemorySave.mock.calls).toEqual([['131', '31']]);
  expect(saves.shownPresses()).toEqual([['31', { step: 'sent' }]]);
  saves.leave();
  expect(saves.shownPresses()).toEqual([]);
});

type Saves = ReturnType<typeof openSaves>;
const suggested = { memoryId: '12', isPinSuggested: true };
const offered = save('31', suggested);

/** The saves after a first read that found these. */
async function readSaves(given: MemorySave[], isNewChat = false) {
  const saves = openSaves(isNewChat);
  await readAgain(saves, 1, given);
  return saves;
}

async function readAgain(saves: Saves, readNumber: number, given: MemorySave[]) {
  void saves.read('7');
  await saves.answer(readNumber, given);
}

/** Answers a pin with a failure, and then the read after it. */
async function failPin(
  saves: Saves,
  isPinned: boolean,
  read: MemorySave[] | Answer<never>,
  answer: Answer<undefined> = noConnection,
) {
  saves.setMemoryPinned.mockResolvedValueOnce(answer);
  saves.setPinned('7', offered, isPinned);
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(2));
  await saves.answer(2, read);
}

test.each<[string, MemorySave[], unknown[]]>([
  ['at the last of its lines', [save('31', suggested), save('32', suggested)], [['32', 'offer']]],
  [
    'not at one that was undone',
    [save('31', suggested), save('32', { ...suggested, state: 'undone' })],
    [['31', 'offer']],
  ],
  ['not of a replaced memory', [save('31', { ...suggested, state: 'replaced' })], []],
  ['not of a pinned one', [save('31', { ...suggested, isPinned: true })], [['31', 'pinned']]],
  ['not without a suggestion', [save('31')], []],
  ['with a pin it took over', [save('31', { isPinned: true, tookOverPin: true })], []],
  [
    'with a pin that its earlier line tells of',
    [
      save('31', { memoryId: '12', isPinned: true, tookOverPin: true }),
      save('32', { memoryId: '12', isPinned: true }),
    ],
    [],
  ],
])('the pin of a memory stands %s', async (_, given, pins) => {
  const saves = await readSaves(given);
  expect(saves.shownPins().map(([id, { shows }]) => [id, shows])).toEqual(pins);
});

test('an offer whose answer is on its way is not told', async () => {
  const saves = await readSaves([offered], true);
  saves.setMemoryPinned.mockReturnValueOnce(new Promise(() => {}));
  saves.setPinned('7', offered, true);
  saves.noteReplyEnded('2');
  expect(saves.takeNews()).toBe('Remembered: Speaks Welsh');
});

test('two pins on their way each end with their own answer', async () => {
  const second = save('32', { isPinSuggested: true });
  const saves = await readSaves([offered, second]);
  const answers: ((answer: Answer<undefined>) => void)[] = [];
  saves.setMemoryPinned.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  saves.setPinned('7', offered, true);
  saves.setPinned('7', offered, false);
  saves.setPinned('7', second, false);
  expect(saves.setMemoryPinned.mock.calls).toEqual([
    ['12', true],
    ['132', false],
  ]);
  answers[1]?.({ ok: true, value: undefined });
  await vi.waitFor(() => expect(saves.say.mock.calls).toEqual([['Not pinned']]));
  expect(saves.shownPins()).toEqual([
    ['31', { shows: 'offer', saving: 'pinned' }],
    ['32', { shows: 'answer', notice: undefined }],
  ]);
  expect(saves.shownSaves()).toEqual([offered, save('32')]);
});

test('a notice names the button that is there, though another tab has answered meanwhile', async () => {
  const saves = await readSaves([offered]);
  await failPin(saves, false, [save('31', { ...offered, isPinned: true })]);
  const notice = 'Not saved. Press Remove pin to try again.';
  expect(saves.shownPins()).toEqual([['31', { shows: 'answer', notice }]]);
  expect(saves.say.mock.calls).toEqual([[notice]]);
});

test('a press takes away the notice of the last press on its line', async () => {
  const saves = await readSaves([offered]);
  await failPin(saves, true, noConnection);
  expect(saves.shownPins()[0]?.[1].notice).toContain('did not come. Press Pin to try again.');
  saves.undoMemorySave.mockResolvedValueOnce(noConnection);
  saves.undo('7', offered);
  expect(saves.shownPins()).toEqual([['31', { shows: 'offer', notice: undefined }]]);
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(3));
  await saves.answer(3, noConnection);
  expect(saves.shownPresses()[0]?.[1].step).toBe('lost-unread');
  saves.setPinned('7', offered, true);
  expect(saves.shownPresses()).toEqual([]);
});

const pinnedTea = { ...old, wasPinned: true };

test.each<[string, MemorySave[], string]>([
  ['none', [], ''],
  ['one', [save('31')], 'Remembered: Speaks Welsh'],
  [
    'one in place of a pinned memory',
    [save('31', { replaced: [pinnedTea] })],
    'Remembered: Speaks Welsh. In place of a pinned memory',
  ],
  [
    'two of one memory',
    [
      save('31', { memoryId: '12' }),
      save('32', { memoryId: '12', isRepeat: true, replaced: [old] }),
    ],
    'Remembered: Speaks Welsh',
  ],
  ['a repeat that replaced nothing', [save('31', { isRepeat: true })], ''],
  ['one undone', [save('31', { state: 'undone' })], ''],
  ['one gone', [save('31', { state: 'gone' })], ''],
  ['one replaced', [save('31', { state: 'replaced' })], ''],
  [
    'one with a suggested pin, and a full stop of its own',
    [save('31', { text: 'Likes tea.', isPinSuggested: true })],
    'Remembered: Likes tea. A pin is suggested',
  ],
  [
    'several with suggested pins, one in place of a pinned memory',
    [
      save('31', { isPinSuggested: true, replaced: [pinnedTea] }),
      save('32', { isPinSuggested: true }),
    ],
    'Remembered 2 memories. A pinned memory was replaced. A pin is suggested',
  ],
  ['one of a reply that runs', [save('31', { replyId: '9' })], ''],
  [
    'one that turns the writing direction',
    [save('31', { text: 'Tea\u202E' })],
    'Remembered: Tea[U+202E]',
  ],
])('the saves of an ended reply are told once: %s', async (_, given, words) => {
  const saves = await readSaves([]);
  await readAgain(saves, 2, given);
  expect(saves.takeNews()).toBe('');
  saves.noteReplyEnded('2');
  expect(saves.takeNews()).toBe(words);
  // Nor is one told later that is current again.
  const current = given.map((one) => ({ ...one, state: 'current' as const }));
  await readAgain(saves, 3, current);
  expect(saves.say).not.toHaveBeenCalled();
});

test('of the first read only what was seen to be saved is told, and in a new chat all', async () => {
  const given = [
    save('31', { toolCallId: '3' }),
    save('32', { toolCallId: '4', text: 'Likes tea' }),
  ];
  const opened = openSaves();
  opened.noteStepsEnded(['4']);
  opened.noteReplyEnded('2');
  await readAgain(opened, 1, given);
  expect(opened.say.mock.calls).toEqual([['Remembered: Likes tea']]);
  const made = openSaves(true);
  made.noteReplyEnded('2');
  await readAgain(made, 1, given);
  expect(made.say.mock.calls).toEqual([['Remembered 2 memories']]);
});

test("the server's own words for a memory that is gone tell its 404 from one of a gateway", async () => {
  const file = join(import.meta.dirname, '../../server/src/memory-changes.ts');
  const source = readFileSync(file, 'utf8');
  const sentence =
    /sentence: '(Not changed[^']+)'/.exec(source)?.[1] ?? 'none in memory-changes.ts';
  const saves = await readSaves([offered]);
  const failure = { kind: 'refused' as const, status: 404, sentence };
  await failPin(saves, true, noConnection, { ok: false, failure });
  expect(saves.shownPins()).toEqual([['31', { shows: 'nothing', notice: sentence }]]);
});

test("a gateway's 404 to a pin is a lost answer", async () => {
  const saves = await readSaves([offered]);
  const failure = { kind: 'refused' as const, status: 404, sentence: 'The server answered 404' };
  await failPin(saves, true, noConnection, { ok: false, failure });
  const words = 'The server’s answer did not come. Press Pin to try again.';
  expect(saves.say.mock.calls).toEqual([[words]]);
});

test('of a lost pin without a line in the chat nothing is said', async () => {
  const saves = openSaves();
  saves.setMemoryPinned.mockResolvedValueOnce(noConnection);
  saves.setPinned('7', save('31'), true);
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(1));
  await saves.answer(1, []);
  expect(saves.say).not.toHaveBeenCalled();
});

test('a chat that was left forgets the answers on pins and what could be told', async () => {
  const saves = await readSaves([]);
  await readAgain(saves, 2, [offered]);
  saves.noteReplyEnded('2');
  saves.setPinned('7', offered, true);
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(3));
  expect(saves.shownPins()[0]?.[1].shows).toBe('answer');
  saves.say.mockClear();
  saves.leave();
  await readAgain(saves, 4, [{ ...offered, isPinned: true }]);
  expect(saves.shownPins()).toEqual([['31', { shows: 'pinned' }]]);
  expect(saves.say).not.toHaveBeenCalled();
});

test('a lost pin above an undone repeat keeps its notice, and is told once', async () => {
  const repeat = save('32', { ...suggested, isRepeat: true, state: 'undone' });
  const saves = await readSaves([offered, repeat]);
  await failPin(saves, true, noConnection);
  const words = 'The server’s answer did not come. Press Pin to try again.';
  expect(saves.shownPins()).toEqual([['31', { shows: 'offer', notice: words }]]);
  await readAgain(saves, 3, [offered, repeat]);
  const notice = 'Not saved. Press Pin to try again.';
  expect(saves.shownPins()).toEqual([['31', { shows: 'offer', notice }]]);
  expect(saves.say.mock.calls).toEqual([[words]]);
});

test('a lost pin and a new save are told in one line', async () => {
  const saves = await readSaves([offered]);
  saves.noteReplyEnded('2');
  await failPin(saves, true, [offered, save('32')]);
  const words = 'Not saved. Press Pin to try again. Remembered: Speaks Welsh';
  expect(saves.say.mock.calls).toEqual([[words]]);
});

test('a pin answered after its memory was undone is not said', async () => {
  const repeat = save('32', { ...offered, id: '32', isRepeat: true, canUndo: false });
  const saves = await readSaves([offered, repeat]);
  const answers: ((answer: Answer<undefined>) => void)[] = [];
  saves.setMemoryPinned.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
  saves.setPinned('7', repeat, true);
  saves.undo('7', offered);
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(2));
  await saves.answer(2, [
    { ...offered, state: 'undone', canUndo: false },
    { ...repeat, state: 'gone' },
  ]);
  answers[0]?.({ ok: true, value: undefined });
  await vi.waitFor(() => expect(saves.ask).toHaveBeenCalledTimes(3));
  expect(saves.say.mock.calls).toEqual([['Undone: Speaks Welsh']]);
});
