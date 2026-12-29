import { expect, test } from 'vitest';
import type { ModelCall } from './model.ts';
import { costOf } from './side-call.ts';

const totals = {
  inputTokens: 10,
  outputTokens: 5,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0.002,
};

function callWith(text: string, isCutOff: boolean): ModelCall {
  const signal = isCutOff ? AbortSignal.abort() : new AbortController().signal;
  return { model: 'haiku', effort: 'low', text, sideCallInstructions: 'Name it.', signal };
}

test('a call costs what its totals say, cut off or not', () => {
  expect(costOf(callWith('ls', false), { status: 'done', totals })).toBe(0.002);
  expect(costOf(callWith('ls', true), { status: 'stopped', totals })).toBe(0.002);
});

test('a call that was cut off without totals counts with the most it can have cost', () => {
  // 2,000 tokens of instructions and one for each byte at 1 dollar a million, 10,000 written at 5.
  expect(costOf(callWith('', true), { status: 'stopped' })).toBeCloseTo(0.052, 10);
  expect(costOf(callWith('é'.repeat(500), true), { status: 'stopped' })).toBeCloseTo(0.053, 10);
});

test('a call that failed by itself without totals has no known cost', () => {
  expect(costOf(callWith('ls', false), { status: 'failed', error: 'No login' })).toBeUndefined();
});
