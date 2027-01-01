import type { ChatFigures } from './chat-figures.ts';
import { creditSize, dayInUtc, dollars, percent, tokensShort } from './figure-words.ts';
import type { ContextUse, Credit, Failure } from './types.ts';
import type { useCredit } from './use-credit.ts';

export type ContextPart = {
  heading: string;
  rows: { name: string; value: string }[];
  sentences: string[];
};

type CreditState = ReturnType<typeof useCredit>;

type ContextRowsInput = { figures: ChatFigures; credit: CreditState };

// An unknown value says so: as zero it would read as a figure.
const NOT_KNOWN = 'Not known';

/** The words of the sheet of context and cost. */
export function contextRows({ figures, credit }: ContextRowsInput) {
  return {
    parts: [contextPart(figures), chatPart(figures), creditPart(credit)],
    // The failure stays while the credit is read again, and so does the button that asked.
    canTryAgain: credit.failure !== undefined,
  };
}

function contextPart({ hasEndedReplySinceClear, contextUse }: ChatFigures): ContextPart {
  const heading = 'Context';
  const name = 'Held by the model';
  if (!contextUse) {
    // Before a reply has ended no use is due, so none is missing.
    const value = hasEndedReplySinceClear ? NOT_KNOWN : 'Nothing yet';
    return { heading, rows: [{ name, value }], sentences: [] };
  }

  const rows = [{ name, value: heldWords(contextUse) }];
  for (const part of contextUse.parts) {
    if (part.tokens > 0) rows.push({ name: part.name, value: tokensShort(part.tokens) });
  }
  const sentences: string[] = [];
  if (contextUse.compactsAtTokens !== undefined) {
    const limit = tokensShort(contextUse.compactsAtTokens);
    sentences.push(`Compacts by itself at ${limit} tokens.`);
  }
  return { heading, rows, sentences };
}

function heldWords({ tokens, limitTokens }: ContextUse): string {
  const held = `${tokensShort(tokens)} of ${tokensShort(limitTokens)} tokens`;
  return `${held}, ${percent(tokens, limitTokens)}`;
}

function chatPart(figures: ChatFigures): ContextPart {
  const rows = [{ name: 'Cost of its replies', value: costWords(figures) }];
  // Without an ended reply nothing was read, from the cache or otherwise.
  if (figures.hasEndedReply) {
    rows.push({ name: 'Read from cache, all replies', value: cacheWords(figures) });
  }
  return { heading: 'This chat', rows, sentences: [] };
}

function costWords({ costUsd, hasUnknownCost, hasEstimatedCost }: ChatFigures): string {
  if (costUsd === undefined) return NOT_KNOWN;
  const cost = hasEstimatedCost ? `about ${dollars(costUsd)}` : dollars(costUsd);
  if (hasUnknownCost) return `${cost} and an unknown part`;
  return cost;
}

// Neither a reply with an estimated cost nor one without a cost has a usage.
function cacheWords({ cacheShare, hasUnknownCost, hasEstimatedCost }: ChatFigures): string {
  if (cacheShare === undefined) return NOT_KNOWN;
  const share = percent(cacheShare, 1);
  if (hasUnknownCost || hasEstimatedCost) return `${share} of what is known`;
  return share;
}

function creditPart({ state, credit, failure }: CreditState): ContextPart {
  const sentences = ['Gengar’s own count, not the bill.'];
  if (failure) sentences.push(failureSentence(failure, credit));
  return { heading: 'Credit', rows: creditRows(state, credit, failure), sentences };
}

function creditRows(
  state: CreditState['state'],
  credit: Credit | undefined,
  failure: Failure | undefined,
) {
  let used = NOT_KNOWN;
  let nextCycle = NOT_KNOWN;
  if (credit) {
    const share = percent(credit.usedUsd, credit.sizeUsd);
    used = `${dollars(credit.usedUsd)} of ${creditSize(credit.sizeUsd)}, ${share}`;
    nextCycle = dayInUtc(credit.cycleEnd);
  } else if (state === 'loading' && !failure) {
    used = 'Loading';
    nextCycle = 'Loading';
  }
  return [
    { name: 'Used this cycle', value: used },
    { name: 'Next cycle starts', value: nextCycle },
  ];
}

// The login's own notice tells of an ended login, so `useCredit` gives no failure for it.
function failureSentence(failure: Failure, olderCredit: Credit | undefined): string {
  if (failure.kind === 'refused') {
    const sentence = `${failure.sentence}.`;
    return olderCredit ? `Not read again. ${sentence}` : sentence;
  }
  if (olderCredit) return 'Not read again: no connection to the server.';
  return 'No connection to the server.';
}
