import { expect, test } from 'vitest';
import { costOfResponse } from './model-prices.ts';

const MILLION = 1_000_000;
const nothing = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-6';
const OPUS = 'claude-opus-5-6';
const FABLE = 'claude-fable-5-2';

test.each([
  { model: SONNET, input: 2, output: 10 },
  { model: OPUS, input: 4, output: 20 },
  { model: FABLE, input: 8, output: 40 },
])('a million tokens of $model', ({ model, input, output }) => {
  expect(costOfResponse(model, { ...nothing, inputTokens: MILLION })).toBeCloseTo(input, 10);
  expect(costOfResponse(model, { ...nothing, outputTokens: MILLION })).toBeCloseTo(output, 10);
});

test.each([
  { inputTokens: 100_000, input: 0.1, output: 0.5 },
  { inputTokens: 100_001, input: 0.5, output: 2.5 },
])('Haiku with a prompt of $inputTokens tokens', ({ inputTokens, input, output }) => {
  const cost = costOfResponse(HAIKU, { ...nothing, inputTokens, outputTokens: MILLION });
  expect(cost).toBeCloseTo((inputTokens / MILLION) * input + output, 10);
});

test.each([
  { model: HAIKU, tokens: 100_000, price: 0.01 },
  { model: HAIKU, tokens: 100_001, price: 0.05 },
  { model: SONNET, tokens: 100_001, price: 0.1 },
  { model: OPUS, tokens: 100_001, price: 0.2 },
  { model: FABLE, tokens: 100_001, price: 0.2 },
])('a cache read of $tokens tokens with $model', ({ model, tokens, price }) => {
  const cost = costOfResponse(model, { ...nothing, cacheReadTokens: tokens });
  expect(cost).toBeCloseTo((tokens / MILLION) * price, 10);
});

test.each([
  { model: HAIKU, tokens: 100_000, price: 0.2 },
  { model: HAIKU, tokens: 100_001, price: 1 },
  { model: SONNET, tokens: 100_001, price: 4 },
  { model: OPUS, tokens: 100_001, price: 8 },
  { model: FABLE, tokens: 100_001, price: 16 },
])('a cache write of $tokens tokens with $model', ({ model, tokens, price }) => {
  const cost = costOfResponse(model, { ...nothing, cacheWriteTokens: tokens });
  expect(cost).toBeCloseTo((tokens / MILLION) * price, 10);
});

test('a Haiku prompt passes 100,000 only with its cached tokens', () => {
  const usage = {
    inputTokens: 1_000,
    outputTokens: 1_000,
    cacheReadTokens: 90_000,
    cacheWriteTokens: 9_000,
  };
  expect(costOfResponse(HAIKU, usage)).toBeCloseTo(0.0001 + 0.0005 + 0.0009 + 0.0018, 10);
  const longer = { ...usage, cacheWriteTokens: 9_001 };
  expect(costOfResponse(HAIKU, longer)).toBeCloseTo(0.0005 + 0.0025 + 0.0045 + 0.009001, 10);
});

test('the day at the end of a model id changes no price', () => {
  const usage = { ...nothing, outputTokens: MILLION };
  expect(costOfResponse(`${OPUS}-20261201`, usage)).toBeCloseTo(20, 10);
});

test.each(['claude-haiku-4-5', 'claude-opus-5-60', 'opus', ''])(
  'the unknown model "%s" counts as Fable',
  (model) => {
    expect(costOfResponse(model, { ...nothing, inputTokens: MILLION })).toBeCloseTo(8, 10);
    expect(costOfResponse(model, { ...nothing, cacheReadTokens: MILLION })).toBeCloseTo(0.2, 10);
  },
);
