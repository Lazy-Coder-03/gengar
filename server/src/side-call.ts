import type { Model, ModelCall, ModelEnd } from './model.ts';

// The dearest Haiku, Claude Haiku 4.5, in dollars for a token.
const INPUT_PRICE = 1 / 1_000_000;
const OUTPUT_PRICE = 5 / 1_000_000;
// Gengar's instructions and what the Agent SDK adds, and far more than a call writes in its minute.
const INSTRUCTION_TOKENS = 2_000;
const LONGEST_OUTPUT_TOKENS = 10_000;

/** The whole answer to a call beside the replies, such as a title. */
export async function readAnswer(
  model: Model,
  call: ModelCall,
): Promise<{ text: string; end: ModelEnd }> {
  const pieces = model.reply(call);
  let text = '';
  while (true) {
    const next = await pieces.next();
    if (next.done) return { text, end: next.value };
    if (typeof next.value === 'string') text += next.value;
  }
}

/**
 * What a call cost. One that was cut off can end without totals though it was paid for, and then counts
 * with the most it can have cost, so that the credit never looks larger than it is.
 */
export function costOf({ text, signal }: ModelCall, { totals }: ModelEnd): number | undefined {
  if (totals) return totals.costUsd;
  if (!signal.aborted) return undefined;
  // A token is at least one byte.
  const inputTokens = INSTRUCTION_TOKENS + Buffer.byteLength(text);
  return inputTokens * INPUT_PRICE + LONGEST_OUTPUT_TOKENS * OUTPUT_PRICE;
}
