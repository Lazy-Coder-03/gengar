/** The most a memory's text may estimate at, so that each one fits a block of notes alone. */
export const MEMORY_TEXT_TOKENS = 480;

// No tokenizer of the current models runs offline. That a token covers two letters of an ordinary
// word is an assumption, which `scripts/check-memory-tokens.ts` compares with the real counts.
const LETTERS_A_TOKEN = 2;
// A run of 1 to 15 letters, of which only the first may be a capital. Beside a digit or one of
// these signs it is likely a piece of an id or of base64.
const LIKELY_WORD = /(?<![A-Za-z\p{Nd}_+/=])[A-Za-z][a-z]{0,14}(?![A-Za-z\p{Nd}_+/=])/gu;
const FOUR_WITHOUT_VOWEL = /[^aeiouy]{4}/i;

/**
 * An estimate meant never to be lower than the real count. A token covers at least one byte, so
 * every byte counts as one, except in what looks like an ordinary word.
 */
export function estimatedTokens(text: string): number {
  let tokens = Buffer.byteLength(text);
  for (const [word] of text.matchAll(LIKELY_WORD)) {
    if (FOUR_WITHOUT_VOWEL.test(word)) continue;
    tokens -= word.length - Math.ceil(word.length / LETTERS_A_TOKEN);
  }
  return tokens;
}

/**
 * The lines that fit, whole and in their order. One that does not fit is passed over, and a shorter
 * one after it can still fit. The `frame` is the text around them, and each line ends with a break.
 */
export function withinTokens(lines: string[], limit: number, frame: string): string[] {
  let tokensLeft = limit - estimatedTokens(frame);
  const fitting: string[] = [];
  for (const line of lines) {
    const tokens = estimatedTokens(`${line}\n`);
    if (tokens > tokensLeft) continue;
    tokensLeft -= tokens;
    fitting.push(line);
  }
  return fitting;
}
