import type { Model, ModelCall, ModelEnd } from './model.ts';
import { ChatBusyError, type EarlierMessage, type Store } from './store.ts';

const MODEL = 'sonnet';
const EFFORT = 'medium';
const SAVE_WAIT_MILLISECONDS = 100;
const NOT_SAVED = 'The reply could not be saved';

/** A call means "read the store again". `lost` is given when the reply's end could not be saved. */
export type ReplyListener = (lost?: { error: string }) => void;

type NewMessage = { chatId: string; text: string; sendId: string };

export type Replies = {
  /** A message sent again with its `sendId` gives the first reply again and calls no model. */
  start(message: NewMessage): Promise<string>;
  /** False when the reply is not running here, or when its end could not be saved. */
  stop(replyId: string): Promise<boolean>;
  subscribe(replyId: string, listener: ReplyListener): () => void;
  /** Stops every reply and refuses new ones. */
  stopAll(): Promise<void>;
};

type RunningReply = {
  stopRequest: AbortController;
  listeners: Set<ReplyListener>;
  /** Whether the end was saved. */
  ended: Promise<boolean>;
};

/** The end of a reply that is still stored as running, because no save of it worked. */
type LostEnd = { replyId: string; end: ModelEnd; isTextSaved: boolean };

export class ShuttingDownError extends Error {}

export function createReplies({
  store,
  model,
}: {
  store: Pick<Store, 'startReply' | 'appendReplyText' | 'finishReply'>;
  model: Model;
}): Replies {
  const running = new Map<string, RunningReply>();
  const starting = new Set<Promise<unknown>>();
  /** By chat, which has at most one reply stored as running. */
  const lostEnds = new Map<string, LostEnd>();
  let isShuttingDown = false;

  async function start({ chatId, text, sendId }: NewMessage): Promise<string> {
    if (isShuttingDown) throw new ShuttingDownError('The server is shutting down');
    const settings = { model: MODEL, effort: EFFORT };
    const saving = startInStore({ chatId, text, sendId, ...settings });
    starting.add(saving);
    try {
      const { replyId, sessionId, earlier, isRepeat } = await saving;
      if (isRepeat) return replyId;
      // The chat was free, so an end kept from before was saved after all.
      lostEnds.delete(chatId);
      const stopRequest = new AbortController();
      const listeners = new Set<ReplyListener>();
      const callText = withEarlierMessages(earlier, text);
      const call = { ...settings, text: callText, sessionId, signal: stopRequest.signal };
      const ended = run({ chatId, replyId }, call, stopRequest, listeners);
      running.set(replyId, { stopRequest, listeners, ended });
      return replyId;
    } finally {
      starting.delete(saving);
    }
  }

  /** A chat that is busy only because the end of its reply was lost gets that end saved first. */
  async function startInStore(message: Parameters<Store['startReply']>[0]) {
    const { chatId } = message;
    try {
      return await store.startReply(message);
    } catch (error) {
      const lostEnd = lostEnds.get(chatId);
      if (!(error instanceof ChatBusyError) || !lostEnd) throw error;
      const { replyId, end, isTextSaved } = lostEnd;
      // A whole reply is not made a failure here: the send after this one can try again.
      await saveEnd(replyId, isTextSaved ? end : notSaved(end));
      return store.startReply(message);
    }
  }

  async function run(
    { chatId, replyId }: { chatId: string; replyId: string },
    call: ModelCall,
    stopRequest: AbortController,
    listeners: Set<ReplyListener>,
  ): Promise<boolean> {
    const textSaver = createTextSaver({
      save: async (text) => {
        await store.appendReplyText(replyId, text);
        for (const listener of listeners) listener();
      },
      onFailure: () => stopRequest.abort(),
    });
    const modelEnd = await readModel(model, call, textSaver.add);
    const isTextSaved = await textSaver.finish();

    let isEndSaved = isTextSaved && (await saveEnd(replyId, modelEnd));
    if (!isEndSaved) isEndSaved = await saveEnd(replyId, notSaved(modelEnd));
    if (!isEndSaved) lostEnds.set(chatId, { replyId, end: modelEnd, isTextSaved });

    running.delete(replyId);
    for (const listener of listeners) listener(isEndSaved ? undefined : { error: NOT_SAVED });
    return isEndSaved;
  }

  async function saveEnd(replyId: string, end: ModelEnd): Promise<boolean> {
    const { status, error, sessionId, totals } = end;
    const session = sessionId !== undefined && totals ? { sessionId, totals } : undefined;
    try {
      await store.finishReply({ replyId, status, error, session });
      return true;
    } catch (failure) {
      console.error(`The end of a reply could not be saved (${errorKind(failure)})`);
      return false;
    }
  }

  async function stop(replyId: string): Promise<boolean> {
    const reply = running.get(replyId);
    if (!reply) return false;
    reply.stopRequest.abort();
    return reply.ended;
  }

  return {
    start,
    stop,

    subscribe(replyId, listener) {
      const reply = running.get(replyId);
      if (!reply) {
        // Its end is stored, or was lost. Waiting for a call that never comes would hide that.
        listener({ error: NOT_SAVED });
        return () => {};
      }
      reply.listeners.add(listener);
      return () => reply.listeners.delete(listener);
    },

    async stopAll() {
      isShuttingDown = true;
      await Promise.allSettled(starting);
      await Promise.all([...running.keys()].map(stop));
    },
  };
}

function notSaved(end: ModelEnd): ModelEnd {
  return { ...end, status: 'failed', error: NOT_SAVED };
}

// A new session knows nothing of the chat, whose earlier replies ended before a session was saved.
function withEarlierMessages(earlier: EarlierMessage[], text: string): string {
  if (earlier.length === 0) return text;
  const messages = earlier.map(({ role, text }) => `${role === 'user' ? 'User' : 'You'}: ${text}`);
  return [
    'This chat goes on from these earlier messages:',
    ...messages,
    "The user's new message:",
    text,
  ].join('\n\n');
}

/** Names an error for the log. Its text stays out, because it can hold the API key. */
export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  return 'code' in error ? String(error.code) : error.name;
}

async function readModel(
  model: Model,
  call: ModelCall,
  onText: (text: string) => void,
): Promise<ModelEnd> {
  try {
    const pieces = model.reply(call);
    while (true) {
      const next = await pieces.next();
      if (next.done) return next.value;
      if (typeof next.value === 'string') onText(next.value);
    }
  } catch (error) {
    console.error(`The model threw an error (${errorKind(error)})`);
    return { status: 'failed', error: 'The model could not reply' };
  }
}

/** Saves text in batches, one save at a time. After a failed save it saves nothing more. */
function createTextSaver(input: { save: (text: string) => Promise<void>; onFailure: () => void }): {
  add: (text: string) => void;
  finish: () => Promise<boolean>;
} {
  let unsaved = '';
  let hasFailed = false;
  let timer: NodeJS.Timeout | undefined;
  let saving: Promise<void> | undefined;

  function saveSoon() {
    timer ??= setTimeout(() => {
      timer = undefined;
      saving = saveBatch();
    }, SAVE_WAIT_MILLISECONDS);
  }

  async function saveBatch() {
    // Half a character waits for its other half, because Postgres refuses it alone.
    const halfCharacter = /[\uD800-\uDBFF]$/.exec(unsaved)?.[0] ?? '';
    const batch = unsaved.slice(0, unsaved.length - halfCharacter.length);
    unsaved = halfCharacter;
    await saveText(batch);
    saving = undefined;
    if (unsaved !== '') saveSoon();
  }

  async function saveText(text: string) {
    if (text === '' || hasFailed) return;
    try {
      await input.save(text.toWellFormed());
    } catch (error) {
      console.error(`The text of a reply could not be saved (${errorKind(error)})`);
      hasFailed = true;
      input.onFailure();
    }
  }

  return {
    add(text) {
      // Postgres refuses NUL characters in text.
      unsaved += text.replaceAll('\0', '');
      if (unsaved !== '' && !saving) saveSoon();
    },

    async finish() {
      await saving;
      clearTimeout(timer);
      await saveText(unsaved);
      return !hasFailed;
    },
  };
}
