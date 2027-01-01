import { expect, test } from 'vitest';
import { chatFiguresFrom } from './chat-figures.ts';
import type { ChatMessage, ContextUse, Usage } from './types.ts';

const usage: Usage = {
  inputTokens: 1_000,
  outputTokens: 500,
  cacheReadTokens: 7_000,
  cacheWriteTokens: 2_000,
};

function contextUse(tokens: number): ContextUse {
  return { tokens, limitTokens: 200_000, parts: [{ name: 'Messages', tokens }] };
}

function asked(id: string): ChatMessage {
  return {
    id,
    role: 'user',
    text: 'Leeks?',
    status: null,
    error: null,
    lastEventNumber: null,
    sendId: null,
    createdAt: '2026-01-05T09:30:00.000Z',
    files: [],
    toolCalls: [],
    commands: [],
    model: null,
    effort: null,
    costUsd: null,
    usage: null,
    contextUse: null,
  };
}

/** A reply that ended well, of Sonnet at medium, with a cost. */
function reply(id: string, changes: Partial<ChatMessage> = {}): ChatMessage {
  return {
    ...asked(id),
    role: 'assistant',
    status: 'done',
    model: 'sonnet',
    effort: 'medium',
    costUsd: 0.25,
    usage,
    contextUse: contextUse(11_000),
    ...changes,
  };
}

function running(id: string, changes: Partial<ChatMessage> = {}): ChatMessage {
  const none = { costUsd: null, usage: null, contextUse: null };
  return reply(id, { status: 'running', ...none, ...changes });
}

function cleared(id: string): ChatMessage {
  return { ...asked(id), role: 'clear', text: '' };
}

test('the figures of no messages', () => {
  expect(chatFiguresFrom([])).toEqual({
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
  });
});

test('the last asked choice is of the newest reply, whatever became of it', () => {
  const failed = reply('4', { status: 'failed', model: 'opus', effort: 'max', costUsd: null });
  const figures = chatFiguresFrom([asked('1'), reply('2'), asked('3'), failed]);
  expect(figures.lastAsked).toEqual({ model: 'opus', effort: 'max' });
});

test('the last asked choice is kept over a clear', () => {
  const figures = chatFiguresFrom([asked('1'), reply('2'), cleared('3')]);
  expect(figures.lastAsked).toEqual({ model: 'sonnet', effort: 'medium' });
});

test('the held model is of the newest reply after the last clear whose cost is known', () => {
  const stopped = reply('3', { status: 'stopped', model: 'opus', costUsd: null });
  const figures = chatFiguresFrom([reply('1'), reply('2', { model: 'haiku' }), stopped]);
  expect(figures.heldModel).toBe('haiku');
});

test('the held model is of the reply that runs', () => {
  const figures = chatFiguresFrom([reply('1'), running('2', { model: 'fable' })]);
  expect(figures.heldModel).toBe('fable');
});

test('the held model of before a clear does not count', () => {
  const figures = chatFiguresFrom([reply('1'), cleared('2'), asked('3')]);
  expect(figures.heldModel).toBeUndefined();
});

test('a stopped reply with a model and no cost holds nothing', () => {
  const stopped = reply('2', { status: 'stopped', costUsd: null, usage: null });
  expect(chatFiguresFrom([asked('1'), stopped]).heldModel).toBeUndefined();
});

test('a cut off reply with an estimated cost does not hold the chat', () => {
  const cutOff = reply('3', { status: 'stopped', model: 'opus', costUsd: 0.01, usage: null });
  const messages = [asked('1'), reply('2', { model: 'haiku' }), cutOff];
  expect(chatFiguresFrom(messages).heldModel).toBe('haiku');
  expect(chatFiguresFrom([cutOff]).heldModel).toBeUndefined();
});

test('the context use is the newest known one', () => {
  const stopped = reply('3', { status: 'stopped', contextUse: null });
  const figures = chatFiguresFrom([
    reply('1'),
    reply('2', { contextUse: contextUse(12_000) }),
    stopped,
    running('4'),
  ]);
  expect(figures.contextUse).toEqual(contextUse(12_000));
});

test('the context use of before a clear does not count', () => {
  expect(chatFiguresFrom([reply('1'), cleared('2')]).contextUse).toBeUndefined();
  const figures = chatFiguresFrom([reply('1'), cleared('2'), asked('3'), running('4')]);
  expect(figures.contextUse).toBeUndefined();
});

test('the first reply after a clear tells the context use', () => {
  const figures = chatFiguresFrom([reply('1'), cleared('2'), reply('3')]);
  expect(figures.contextUse).toEqual(contextUse(11_000));
});

test('a chat holds nothing without a message after the last clear', () => {
  expect(chatFiguresFrom([asked('1'), reply('2'), cleared('3')]).holdsNothing).toBe(true);
  expect(chatFiguresFrom([cleared('1'), asked('2')]).holdsNothing).toBe(false);
  expect(chatFiguresFrom([asked('1')]).holdsNothing).toBe(false);
});

test('an ended reply is one that does not run', () => {
  expect(chatFiguresFrom([asked('1'), running('2')]).hasEndedReply).toBe(false);
  const failed = reply('2', { status: 'failed' });
  expect(chatFiguresFrom([asked('1'), failed, cleared('3')]).hasEndedReply).toBe(true);
});

test('a reply has ended since the last clear', () => {
  const hasEnded = (...messages: ChatMessage[]) =>
    chatFiguresFrom(messages).hasEndedReplySinceClear;
  expect(hasEnded(asked('1'), running('2'))).toBe(false);
  expect(hasEnded(asked('1'), reply('2'))).toBe(true);
  expect(hasEnded(asked('1'), reply('2', { status: 'failed', contextUse: null }))).toBe(true);
  expect(hasEnded(reply('1'), cleared('2'))).toBe(false);
  expect(hasEnded(reply('1'), cleared('2'), asked('3'), running('4'))).toBe(false);
  expect(hasEnded(reply('1'), cleared('2'), reply('3'), running('4'))).toBe(true);
});

test('the cost is the sum over all ended replies, also those before a clear', () => {
  const figures = chatFiguresFrom([
    reply('1', { costUsd: 1 }),
    cleared('2'),
    reply('3'),
    running('4', { costUsd: 5 }),
  ]);
  expect(figures.costUsd).toBe(1.25);
  expect(figures.hasUnknownCost).toBe(false);
});

test('a reply that runs leaves the cost at nothing', () => {
  const figures = chatFiguresFrom([asked('1'), running('2')]);
  expect(figures.costUsd).toBe(0);
  expect(figures.hasUnknownCost).toBe(false);
});

test('an ended reply without a cost leaves a part of the cost unknown', () => {
  const figures = chatFiguresFrom([reply('1'), reply('2', { costUsd: null })]);
  expect(figures.costUsd).toBe(0.25);
  expect(figures.hasUnknownCost).toBe(true);
});

test('the cost is unknown when no ended reply has one', () => {
  const figures = chatFiguresFrom([reply('1', { costUsd: null })]);
  expect(figures.costUsd).toBeUndefined();
  expect(figures.hasUnknownCost).toBe(true);
});

test('a cost without a usage is an estimate and counts in the sum', () => {
  const cutOff = reply('2', { status: 'interrupted', costUsd: 0.5, usage: null });
  expect(chatFiguresFrom([reply('1'), cutOff])).toMatchObject({
    costUsd: 0.75,
    hasUnknownCost: false,
    hasEstimatedCost: true,
    cacheShare: 0.7,
  });
  expect(chatFiguresFrom([reply('1'), running('2')]).hasEstimatedCost).toBe(false);
  const unknown = reply('2', { costUsd: null, usage: null });
  expect(chatFiguresFrom([reply('1'), unknown]).hasEstimatedCost).toBe(false);
});

test('the cache share is what was read from the cache of all the input', () => {
  const allFresh = { ...usage, inputTokens: 10_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const figures = chatFiguresFrom([
    reply('1'),
    cleared('2'),
    reply('3', { usage: allFresh }),
    running('4', { usage }),
  ]);
  expect(figures.cacheShare).toBe(0.35);
});

test('the cache share is unknown without any input', () => {
  const none = { inputTokens: 0, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
  expect(chatFiguresFrom([reply('1', { usage: none })]).cacheShare).toBeUndefined();
});

test('a message without figures', () => {
  const { model, effort, costUsd, usage, contextUse, ...bare } = reply('2');
  const figures = chatFiguresFrom([asked('1'), bare as ChatMessage]);
  expect(figures).toEqual({
    lastAsked: undefined,
    heldModel: undefined,
    contextUse: undefined,
    holdsNothing: false,
    hasEndedReply: true,
    hasEndedReplySinceClear: true,
    costUsd: undefined,
    hasUnknownCost: true,
    hasEstimatedCost: false,
    cacheShare: undefined,
  });
});

test('a model or effort the page does not know counts as not known', () => {
  const strange = reply('1', { model: 'quartet' as ChatMessage['model'] });
  expect(chatFiguresFrom([strange]).lastAsked).toBeUndefined();
  expect(chatFiguresFrom([strange]).heldModel).toBeUndefined();
  const tireless = reply('1', { effort: 'endless' as ChatMessage['effort'] });
  expect(chatFiguresFrom([tireless]).lastAsked).toBeUndefined();
  expect(chatFiguresFrom([tireless]).heldModel).toBe('sonnet');
});

/** What a meeting begins with, which no model wrote. */
const greeting = reply('1', {
  model: null,
  effort: null,
  costUsd: null,
  usage: null,
  contextUse: null,
});

test("a meeting's first message is no ended reply and costs nothing", () => {
  expect(chatFiguresFrom([greeting])).toEqual({
    lastAsked: undefined,
    heldModel: undefined,
    contextUse: undefined,
    holdsNothing: false,
    hasEndedReply: false,
    hasEndedReplySinceClear: false,
    costUsd: 0,
    hasUnknownCost: false,
    hasEstimatedCost: false,
    cacheShare: undefined,
  });
  const figures = chatFiguresFrom([greeting, asked('2'), reply('3', { costUsd: 0.02 })]);
  expect(figures).toMatchObject({ hasEndedReply: true, costUsd: 0.02, hasUnknownCost: false });
});

test.each(['failed', 'stopped'] as const)(
  'a %s reply of a meeting without a cost leaves a part unknown',
  (status) => {
    const cutOff = reply('3', { status, costUsd: null, usage: null, contextUse: null });
    const figures = chatFiguresFrom([greeting, asked('2'), cutOff]);
    expect(figures).toMatchObject({ hasEndedReplySinceClear: true, hasUnknownCost: true });
  },
);
