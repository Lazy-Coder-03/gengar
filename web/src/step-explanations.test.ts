import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createStepExplanations } from './step-explanations.ts';
import type { Answer, Api } from './types.ts';

const notExplained: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 502, sentence: 'This command was not explained' },
};
const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const text: Answer<string> = { ok: true, value: 'Deletes old.txt.' };

const onItsWay = { text: null, state: { kind: 'on-its-way' } };
const none = { text: null, state: { kind: 'none' } };
const explained = { text: 'Deletes old.txt.', state: undefined };

let answers: ((answer: Answer<string>) => void)[] = [];
let explainToolCall = vi.fn<Api['explainToolCall']>();
let steps: ReturnType<typeof createStepExplanations>;

beforeEach(() => {
  vi.useFakeTimers();
  answers = [];
  explainToolCall = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
  steps = createStepExplanations(explainToolCall);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Answers the one request that is out. */
async function answer(given: Answer<string>) {
  const [resolve, ...others] = answers;
  if (!resolve || others.length > 0) throw new Error(`${answers.length} requests are out`);
  answers = [];
  resolve(given);
  await vi.advanceTimersByTimeAsync(0);
}

function asked() {
  return explainToolCall.mock.calls.map(([stepId]) => stepId);
}

test('a step is asked for once', async () => {
  steps.open('7', '4');
  steps.open('7', '4');
  expect(steps.read()).toEqual({ 4: onItsWay });
  await answer(text);
  steps.open('7', '4');
  steps.askAgain('7', '4');
  expect(steps.read()).toEqual({ 4: explained });
  expect(asked()).toEqual(['4']);
});

test('a step that failed is asked for again only by Ask again', async () => {
  steps.askAgain('7', '4');
  expect(asked()).toEqual([]);
  steps.open('7', '4');
  steps.askAgain('7', '4');
  await answer(notExplained);
  steps.open('7', '4');
  expect(steps.read()).toEqual({ 4: none });
  expect(asked()).toEqual(['4']);
  steps.askAgain('7', '4');
  steps.askAgain('7', '4');
  expect(steps.read()).toEqual({ 4: onItsWay });
  await answer(text);
  expect(steps.read()).toEqual({ 4: explained });
  expect(explainToolCall.mock.calls).toEqual([
    ['4', false],
    ['4', true],
  ]);
});

test('one step at a time', async () => {
  for (const id of ['6', '4', '5']) steps.open('7', id);
  expect(asked()).toEqual(['6']);
  expect(steps.read()).toEqual({ 4: onItsWay, 5: onItsWay, 6: onItsWay });
  await answer(notExplained);
  expect(asked()).toEqual(['6', '4']);
  // Behind the one that was opened before.
  steps.askAgain('7', '6');
  steps.askAgain('7', '6');
  await answer(text);
  await answer(text);
  expect(asked()).toEqual(['6', '4', '5', '6']);
  await answer(text);
  expect(asked()).toHaveLength(4);
});

test('a step left in line is asked for after coming back', async () => {
  steps.open('7', '4');
  steps.open('7', '5');
  steps.leave();
  expect(steps.read()).toEqual({ 4: onItsWay });
  await answer(text);
  expect(asked()).toEqual(['4']);
  steps.open('7', '4');
  steps.open('7', '5');
  expect(asked()).toEqual(['4', '5']);
  expect(steps.read()).toEqual({ 4: explained, 5: onItsWay });
});

test('a step asked for again and left in line has failed as before', async () => {
  steps.open('7', '4');
  steps.open('7', '5');
  await answer(notExplained);
  steps.askAgain('7', '4');
  steps.leave();
  await answer(text);
  steps.open('7', '4');
  expect(steps.read()).toEqual({ 4: none, 5: explained });
  expect(asked()).toEqual(['4', '5']);
});

test('a text without words counts as none', async () => {
  steps.open('7', '4');
  await answer({ ok: true, value: ' \n' });
  expect(steps.read()).toEqual({ 4: none });
});

test('a chat that is gone leaves nothing behind, and other chats keep theirs', async () => {
  const heard = vi.fn();
  steps.follow(heard);
  steps.open('8', '9');
  await answer(text);
  steps.open('7', '4');
  await answer(text);
  steps.open('7', '5');
  steps.open('7', '6');
  steps.open('8', '10');
  heard.mockClear();
  steps.dropChat('7');
  expect(steps.read()).toEqual({ 9: explained, 10: onItsWay });
  await answer(text);
  expect(heard).not.toHaveBeenCalled();
  expect(asked()).toEqual(['9', '4', '5', '10']);
  expect(steps.read()).toEqual({ 9: explained, 10: onItsWay });
});

type End = 'a 502' | 'no answer' | 'a text';
type Try = { end: End; isLeft: boolean };

const tries: Try[] = [
  { end: 'a 502', isLeft: false },
  { end: 'a 502', isLeft: true },
  { end: 'no answer', isLeft: false },
  { end: 'no answer', isLeft: true },
  { end: 'a text', isLeft: false },
  { end: 'a text', isLeft: true },
];
const ends: Record<End, { after: number; answer: Answer<string> }> = {
  'a 502': { after: 5_000, answer: notExplained },
  'no answer': { after: 60_000, answer: noConnection },
  'a text': { after: 5_000, answer: text },
};

test.each(tries.flatMap((first) => tries.map((second) => ({ first, second }))))(
  "a step's explanation is never paid for twice by itself: $first, $second",
  async ({ first, second }) => {
    const ids = ['4', '5', '6'];
    const pressesOfAskAgain: Record<string, number> = { 4: 0, 5: 0, 6: 0 };
    let requestsOut = 0;
    let end: End = first.end;
    explainToolCall.mockImplementation(async () => {
      requestsOut += 1;
      const { after, answer: given } = ends[end];
      await new Promise((done) => setTimeout(done, after));
      requestsOut -= 1;
      return given;
    });

    function check() {
      expect(requestsOut).toBeLessThanOrEqual(1);
      for (const id of ids) {
        const requests = asked().filter((askedId) => askedId === id).length;
        expect(requests, id).toBeLessThanOrEqual(1 + (pressesOfAskAgain[id] ?? 0));
      }
    }

    async function happen(step: () => unknown) {
      await step();
      check();
    }

    async function openAll() {
      for (const id of [...ids, ...ids]) await happen(() => steps.open('7', id));
    }

    async function playOut(played: Try) {
      end = played.end;
      await openAll();
      if (played.isLeft) await happen(() => steps.leave());
      // Second by second, so that the steps are opened in each state.
      for (let seconds = 0; seconds < 200; seconds += 1) {
        await happen(() => vi.advanceTimersByTimeAsync(1_000));
        if (!played.isLeft || seconds > 100) await openAll();
      }
    }

    await playOut(first);
    await playOut(second);
    await happen(() => vi.advanceTimersByTimeAsync(200_000));
    expect(asked().toSorted()).toEqual(ids);

    for (const id of [...ids, '4', '4']) {
      pressesOfAskAgain[id] = (pressesOfAskAgain[id] ?? 0) + 1;
      await happen(() => steps.askAgain('7', id));
    }
    await playOut(first);
    await happen(() => vi.advanceTimersByTimeAsync(200_000));
    // Leaving takes those still in line out of it, and opening them does not ask again.
    const askedAgain = first.isLeft ? ['4'] : ids;
    const askedLater = asked().slice(ids.length);
    expect(askedLater).toEqual(first.end === 'a text' ? [] : askedAgain);
    check();
  },
);
