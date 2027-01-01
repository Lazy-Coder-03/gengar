import { expect, test, vi } from 'vitest';
import type { ChatFigures } from './chat-figures.ts';
import { contextRows } from './context-rows.ts';
import type { Credit, Failure } from './types.ts';

const everyFigureKnown: ChatFigures = {
  lastAsked: { model: 'sonnet', effort: 'medium' },
  heldModel: 'sonnet',
  contextUse: {
    tokens: 84_000,
    limitTokens: 200_000,
    compactsAtTokens: 167_000,
    parts: [
      { name: 'System prompt', tokens: 3100 },
      { name: 'MCP tools', tokens: 0 },
      { name: 'System tools', tokens: 12_000 },
      { name: 'Messages', tokens: 69_000 },
    ],
  },
  holdsNothing: false,
  hasEndedReply: true,
  hasEndedReplySinceClear: true,
  costUsd: 1.27,
  hasUnknownCost: false,
  hasEstimatedCost: false,
  cacheShare: 0.88,
};

const newChat: ChatFigures = {
  lastAsked: undefined,
  heldModel: undefined,
  contextUse: undefined,
  holdsNothing: true,
  hasEndedReply: false,
  hasEndedReplySinceClear: false,
  costUsd: 0,
  hasUnknownCost: false,
  hasEstimatedCost: false,
  cacheShare: undefined,
};

const read: Credit = {
  usedUsd: 41.2,
  sizeUsd: 200,
  cycleStart: '2026-12-01T00:00:00.000Z',
  cycleEnd: '2027-01-01T00:00:00.000Z',
};

type CreditState = Parameters<typeof contextRows>[0]['credit'];

function creditState(state: Partial<CreditState> = {}): CreditState {
  return { state: 'known', credit: read, failure: undefined, read: vi.fn(), ...state };
}

function rows(figures: Partial<ChatFigures> = {}, credit = creditState()) {
  return contextRows({ figures: { ...everyFigureKnown, ...figures }, credit });
}

function part(heading: string, from: ReturnType<typeof contextRows>) {
  const found = from.parts.find((candidate) => candidate.heading === heading);
  if (!found) throw new Error(`No part ${heading}`);
  return found;
}

function values(heading: string, from: ReturnType<typeof contextRows>) {
  return part(heading, from).rows.map((row) => `${row.name}: ${row.value}`);
}

const january = expect.stringMatching(/^(1 January|January 1)$/);

test('a chat with every figure known', () => {
  expect(rows()).toEqual({
    parts: [
      {
        heading: 'Context',
        rows: [
          { name: 'Held by the model', value: '84k of 200k tokens, 42%' },
          { name: 'System prompt', value: '3.1k' },
          { name: 'System tools', value: '12k' },
          { name: 'Messages', value: '69k' },
        ],
        sentences: ['Compacts by itself at 167k tokens.'],
      },
      {
        heading: 'This chat',
        rows: [
          { name: 'Cost of its replies', value: '$1.27' },
          { name: 'Read from cache, all replies', value: '88%' },
        ],
        sentences: [],
      },
      {
        heading: 'Credit',
        rows: [
          { name: 'Used this cycle', value: '$41.20 of $200, 21%' },
          { name: 'Next cycle starts', value: january },
        ],
        sentences: ['Gengar’s own count, not the bill.'],
      },
    ],
    canTryAgain: false,
  });
});

test('no sentence about compacting where the server names no limit', () => {
  const contextUse = { tokens: 500, limitTokens: 200_000, parts: [] };
  expect(part('Context', rows({ contextUse })).sentences).toEqual([]);
});

const noReplySinceClear = { hasEndedReplySinceClear: false, contextUse: undefined };

test.each([
  ['a new chat', newChat],
  ['a chat that was just cleared', { ...noReplySinceClear, holdsNothing: true }],
  ['a chat whose first reply runs', { ...newChat, holdsNothing: false }],
  ['a chat whose first reply after a clear runs', noReplySinceClear],
])('%s holds nothing yet', (_, figures) => {
  const context = part('Context', rows(figures));
  expect(context.rows).toEqual([{ name: 'Held by the model', value: 'Nothing yet' }]);
  expect(context.sentences).toEqual([]);
});

test('a use that is not known says so', () => {
  const context = part('Context', rows({ contextUse: undefined }));
  expect(context.rows).toEqual([{ name: 'Held by the model', value: 'Not known' }]);
  expect(context.sentences).toEqual([]);
});

test('a new chat has cost nothing and has no cache row', () => {
  expect(values('This chat', rows(newChat))).toEqual(['Cost of its replies: $0.00']);
});

test('a cost that is not known in part says so', () => {
  expect(values('This chat', rows({ hasUnknownCost: true }))[0]).toBe(
    'Cost of its replies: $1.27 and an unknown part',
  );
});

test('a cache share of replies with an unknown one is of what is known', () => {
  expect(values('This chat', rows({ hasUnknownCost: true }))[1]).toBe(
    'Read from cache, all replies: 88% of what is known',
  );
});

test('a cost that holds an estimate says about, and the cache share is of what is known', () => {
  expect(values('This chat', rows({ hasEstimatedCost: true }))).toEqual([
    'Cost of its replies: about $1.27',
    'Read from cache, all replies: 88% of what is known',
  ]);
  expect(values('This chat', rows({ hasEstimatedCost: true, hasUnknownCost: true }))).toEqual([
    'Cost of its replies: about $1.27 and an unknown part',
    'Read from cache, all replies: 88% of what is known',
  ]);
});

test('a cost and a cache share that are not known say so', () => {
  const figures = { costUsd: undefined, cacheShare: undefined, hasUnknownCost: true };
  expect(values('This chat', rows(figures))).toEqual([
    'Cost of its replies: Not known',
    'Read from cache, all replies: Not known',
  ]);
});

test('a credit read for the first time is loading', () => {
  const shown = rows({}, creditState({ state: 'loading', credit: undefined }));
  expect(values('Credit', shown)).toEqual([
    'Used this cycle: Loading',
    'Next cycle starts: Loading',
  ]);
  expect(shown.canTryAgain).toBe(false);
});

test('a known credit stays while it is read again', () => {
  const shown = rows({}, creditState({ state: 'loading' }));
  expect(values('Credit', shown)[0]).toBe('Used this cycle: $41.20 of $200, 21%');
  expect(shown.canTryAgain).toBe(false);
});

test('a credit that nothing reads and none is known is not known', () => {
  const shown = rows({}, creditState({ state: 'unread', credit: undefined }));
  expect(values('Credit', shown)[0]).toBe('Used this cycle: Not known');
  expect(shown.canTryAgain).toBe(false);
});

const noConnection: Failure = { kind: 'no-connection' };
const refused: Failure = { kind: 'refused', status: 503, sentence: 'The server is shutting down' };

test.each([
  [noConnection, 'No connection to the server.'],
  [refused, 'The server is shutting down.'],
])('a failed read with no credit known says why and can be tried again', (failure, sentence) => {
  const shown = rows({}, creditState({ state: 'failed', credit: undefined, failure }));
  expect(values('Credit', shown)).toEqual([
    'Used this cycle: Not known',
    'Next cycle starts: Not known',
  ]);
  expect(part('Credit', shown).sentences).toEqual(['Gengar’s own count, not the bill.', sentence]);
  expect(shown.canTryAgain).toBe(true);
});

test.each([
  [noConnection, 'Not read again: no connection to the server.'],
  [refused, 'Not read again. The server is shutting down.'],
])('a failed read with an older credit keeps it and can be tried again', (failure, sentence) => {
  const shown = rows({}, creditState({ state: 'failed', failure }));
  expect(values('Credit', shown)[0]).toBe('Used this cycle: $41.20 of $200, 21%');
  expect(part('Credit', shown).sentences).toEqual(['Gengar’s own count, not the bill.', sentence]);
  expect(shown.canTryAgain).toBe(true);
});

// The button that asked stays, with the focus on it, until the answer is there.
test('a failed read stays told while it is tried again', () => {
  const asking = creditState({ state: 'loading', credit: undefined, failure: noConnection });
  const shown = rows({}, asking);
  expect(values('Credit', shown)[0]).toBe('Used this cycle: Not known');
  expect(shown.canTryAgain).toBe(true);
});

test('a credit that is used up shows in its figures alone', () => {
  const shown = rows({}, creditState({ credit: { ...read, usedUsd: 200.31 } }));
  expect(values('Credit', shown)[0]).toBe('Used this cycle: $200.31 of $200, 100%');
  expect(part('Credit', shown).sentences).toEqual(['Gengar’s own count, not the bill.']);
});
