import type { Model, ModelCall, ModelEnd } from './model.ts';
import type { Store } from './store.ts';

const MODEL = 'sonnet';
const EFFORT = 'medium';
const SAVE_WAIT_MILLISECONDS = 100;
const NOT_SAVED = 'The reply could not be saved';

/** A call means "read the store again". `lost` is given when the reply's end could not be saved. */
export type ReplyListener = (lost?: { error: string }) => void;

type NewMessage = { chatId: string; text: string; sendId: string };

export type Replies = {
  /** Gives the first reply again, and calls no model, when `sendId` was already used in the chat. */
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
  let isShuttingDown = false;

  async function start({ chatId, text, sendId }: NewMessage): Promise<string> {
    if (isShuttingDown) throw new ShuttingDownError('The server is shutting down');
    const settings = { text, model: MODEL, effort: EFFORT };
    const saving = store.startReply({ chatId, sendId, ...settings });
    starting.add(saving);
    try {
      const { replyId, sessionId, isRepeat } = await saving;
      if (isRepeat) return replyId;
      const stopRequest = new AbortController();
      const listeners = new Set<ReplyListener>();
      const call = { ...settings, sessionId, signal: stopRequest.signal };
      const ended = run(replyId, call, stopRequest, listeners);
      running.set(replyId, { stopRequest, listeners, ended });
      return replyId;
    } finally {
      starting.delete(saving);
    }
  }

  async function run(
    replyId: string,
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

    const notSaved: ModelEnd = { ...modelEnd, status: 'failed', error: NOT_SAVED };
    let isEndSaved = isTextSaved && (await saveEnd(replyId, modelEnd));
    if (!isEndSaved) isEndSaved = await saveEnd(replyId, notSaved);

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
      onText(next.value);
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
