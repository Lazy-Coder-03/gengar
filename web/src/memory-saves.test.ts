import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemorySaves, NO_MEMORIES } from './memory-saves.ts';
import { memorySave as save } from './memory-saves-test-answers.ts';
import type { ReadMemories } from './reply-parts.ts';
import type { Answer, Api, MemorySave } from './types.ts';

const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** The reads of one stay at a chat. The test answers each of them when it likes. */
function openSaves() {
  const answers: ((answer: Answer<MemorySave[]>) => void)[] = [];
  const ask = vi.fn<(chatId: string) => Promise<Answer<MemorySave[]>>>(
    () => new Promise((resolve) => answers.push(resolve)),
  );
  let shown: ReadMemories = NO_MEMORIES;
  const undoMemorySave = vi.fn<Api['undoMemorySave']>(async () => ({ ok: true, value: undefined }));
  const say = vi.fn<(words: string) => void>();
  const saves = createMemorySaves({ readMemorySaves: ask, undoMemorySave }, new Map(), {
    showMemories(memories) {
      shown = memories;
    },
    say,
    tellLoginEnded: vi.fn(),
    readChatAgain: vi.fn(),
  });
  return {
    ...saves,
    ask,
    undoMemorySave,
    say,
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
