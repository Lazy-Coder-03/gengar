import { knownChoice, MODELS } from './model-choice.ts';
import type { ChatMessage, Choice, ContextUse, Model } from './types.ts';

export type ChatFigures = {
  lastAsked: Choice | undefined; // of the newest reply, whatever became of it
  heldModel: Model | undefined; // the model that has the chat in its cache
  contextUse: ContextUse | undefined;
  holdsNothing: boolean; // the model holds no message of the chat
  hasEndedReply: boolean;
  hasEndedReplySinceClear: boolean; // and could have told the context use
  costUsd: number | undefined; // of the ended replies since the chat began
  hasUnknownCost: boolean;
  hasEstimatedCost: boolean; // a part of the cost is the server's estimate
  cacheShare: number | undefined; // from 0 to 1
};

/** What the messages of a chat, oldest first, tell about its model, context and cost. */
export function chatFiguresFrom(messages: ChatMessage[]): ChatFigures {
  const lastClear = messages.findLastIndex(({ role }) => role === 'clear');
  const sinceClear = messages.slice(lastClear + 1);
  const endedReplies = messages.filter(isEndedReply);
  const newestReply = messages.findLast(({ role }) => role === 'assistant');
  const newestWithUse = sinceClear.findLast(({ contextUse }) => contextUse);
  return {
    lastAsked: newestReply && knownChoice(newestReply.model, newestReply.effort),
    heldModel: heldModelOf(sinceClear),
    contextUse: newestWithUse?.contextUse ?? undefined,
    holdsNothing: sinceClear.length === 0,
    hasEndedReply: endedReplies.length > 0,
    hasEndedReplySinceClear: sinceClear.some(isEndedReply),
    costUsd: costOf(endedReplies),
    hasUnknownCost: endedReplies.some((reply) => !hasCost(reply)),
    hasEstimatedCost: endedReplies.some((reply) => hasCost(reply) && !reply.usage),
    cacheShare: cacheShareOf(endedReplies),
  };
}

// Only the message that a meeting begins with has no model: no reply made it, and it cost nothing.
function isEndedReply({ role, status, model }: ChatMessage): boolean {
  return role === 'assistant' && status !== 'running' && model !== null;
}

// A reply has a usage once its model has read the chat. One that runs is reading it now. A cost alone
// is an estimate, which a reply also gets when its model never read anything.
function heldModelOf(sinceClear: ChatMessage[]): Model | undefined {
  const running = sinceClear.find(({ status }) => status === 'running');
  const holder = running ?? sinceClear.findLast((reply) => hasCost(reply) && reply.usage);
  const model = holder?.model;
  if (!model || !MODELS.includes(model)) return undefined;
  return model;
}

function hasCost({ costUsd }: ChatMessage): boolean {
  return typeof costUsd === 'number';
}

/** Zero without a reply, and undefined when no reply has a cost. */
function costOf(endedReplies: ChatMessage[]): number | undefined {
  if (endedReplies.length === 0) return 0;
  const known = endedReplies.filter(hasCost);
  if (known.length === 0) return undefined;
  return known.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0);
}

function cacheShareOf(endedReplies: ChatMessage[]): number | undefined {
  let readFromCache = 0;
  let allInput = 0;
  for (const { usage } of endedReplies) {
    if (!usage) continue;
    readFromCache += usage.cacheReadTokens;
    allInput += usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  }
  if (allInput === 0) return undefined;
  return readFromCache / allInput;
}
