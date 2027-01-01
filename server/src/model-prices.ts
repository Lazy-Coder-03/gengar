import type { ModelTotals } from './model.ts';

/** The tokens of one response of a model. The prompt is the sum of the three that are not output. */
export type ResponseUsage = Omit<ModelTotals, 'costUsd'>;

/** Dollars for a million tokens. */
type Prices = {
  input: number;
  output: number;
  cacheRead: number;
  /** That of the 1-hour cache, which every chat uses. */
  cacheWrite: number;
};

const TOKENS_OF_A_PRICE = 1_000_000;

// The list prices of https://platform.claude.com/docs/en/about-claude/pricing, read on 2027-01-01.
const HAIKU: Prices = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.2 };
const HAIKU_LONG_PROMPT: Prices = { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 1 };
const SONNET: Prices = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 4 };
const OPUS: Prices = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 8 };
const FABLE: Prices = { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 16 };

const HAIKU_SHORT_PROMPT_TOKENS = 100_000;

/** What one response cost in dollars, at the list prices. `model` is the full id the API gives. */
export function costOfResponse(model: string, usage: ResponseUsage): number {
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = usage;
  const prices = pricesOf(model, inputTokens + cacheReadTokens + cacheWriteTokens);
  const cost =
    inputTokens * prices.input +
    outputTokens * prices.output +
    cacheReadTokens * prices.cacheRead +
    cacheWriteTokens * prices.cacheWrite;
  return cost / TOKENS_OF_A_PRICE;
}

function pricesOf(model: string, promptTokens: number): Prices {
  if (isModel(model, 'claude-haiku-5-5')) {
    return promptTokens > HAIKU_SHORT_PROMPT_TOKENS ? HAIKU_LONG_PROMPT : HAIKU;
  }
  if (isModel(model, 'claude-sonnet-5-6')) return SONNET;
  if (isModel(model, 'claude-opus-5-6')) return OPUS;
  // A model that is not known here counts as the dearest, so the credit never looks too large.
  return FABLE;
}

/** The API can give an id with the day of the model at its end. */
function isModel(model: string, id: string): boolean {
  return model === id || model.startsWith(`${id}-`);
}
