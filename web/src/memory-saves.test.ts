import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createMemorySaves, NO_MEMORIES } from './memory-saves.ts';
import { memorySave as save } from './memory-saves-test-answers.ts';
import type { ReadMemories } from './reply-parts.ts';
import type { Answer, MemorySave } from './types.ts';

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
  const saves = createMemorySaves(ask, (memories) => {
    shown = memories;
  });
  return {
    ...saves,
    ask,
    shownSaves: () => shown.saves,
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
