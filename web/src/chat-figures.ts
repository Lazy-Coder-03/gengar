import type { ChatMessage, Choice, ContextUse, Effort, Model } from './types.ts';

// The server's names may change before the page does, so a name outside these counts as not known.
const KNOWN_MODELS: Model[] = ['sonnet', 'opus', 'haiku', 'fable'];
const KNOWN_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export type ChatFigures = {
  lastAsked: Choice | undefined; // of the newest reply, whatever became of it
  heldModel: Model | undefined; // the model that has the chat in its cache
  contextUse: ContextUse | undefined;
  holdsNothing: boolean; // the model holds no message of the chat
  hasEndedReply: boolean;
  costUsd: number | undefined; // of the ended replies since the chat began
  hasUnknownCost: boolean;
  cacheShare: number | undefined; // from 0 to 1
};

/** What the messages of a chat, oldest first, tell about its model, context and cost. */
export function chatFiguresFrom(messages: ChatMessage[]): ChatFigures {
  const lastClear = messages.findLastIndex(({ role }) => role === 'clear');
  const sinceClear = messages.slice(lastClear + 1);
  const replies = messages.filter(({ role }) => role === 'assistant');
  const endedReplies = replies.filter(({ status }) => status !== 'running');
  const newestReply = replies.at(-1);
  const newestWithUse = sinceClear.findLast(({ contextUse }) => contextUse);
  return {
    lastAsked: newestReply && choiceOf(newestReply),
    heldModel: heldModelOf(sinceClear),
    contextUse: newestWithUse?.contextUse ?? undefined,
    holdsNothing: sinceClear.length === 0,
    hasEndedReply: endedReplies.length > 0,
    costUsd: costOf(endedReplies),
    hasUnknownCost: endedReplies.some((reply) => !hasCost(reply)),
    cacheShare: cacheShareOf(endedReplies),
  };
}

function choiceOf({ model, effort }: ChatMessage): Choice | undefined {
  if (!model || !KNOWN_MODELS.includes(model)) return undefined;
  if (!effort || !KNOWN_EFFORTS.includes(effort)) return undefined;
  return { model, effort };
}

// A reply has a cost once its model has read the chat. One that runs is reading it now.
function heldModelOf(sinceClear: ChatMessage[]): Model | undefined {
  const running = sinceClear.find(({ status }) => status === 'running');
  const holder = running ?? sinceClear.findLast(hasCost);
  const model = holder?.model;
  if (!model || !KNOWN_MODELS.includes(model)) return undefined;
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
