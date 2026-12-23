import type {
  Options,
  query as queryAgent,
  SDKAssistantMessageError,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';

const STOP_LIMIT_MILLISECONDS = 5000;

const SYSTEM_PROMPT =
  'You are Gengar, a personal assistant. Answer directly, in plain words, and say so when you do not know something.';

/** Running totals of the session, never one reply's own. */
export type ModelTotals = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
};

/** Aborting `signal` is the request to stop. */
export type ModelCall = {
  sessionId?: string;
  text: string;
  model: string;
  effort: string;
  signal: AbortSignal;
};

/** `error` is set exactly when `status` is `failed`. */
export type ModelEnd = {
  status: 'done' | 'stopped' | 'failed';
  error?: string;
  sessionId?: string;
  totals?: ModelTotals;
};

/** Yields the reply's text in pieces and returns how it ended. A failure is an end, not a throw. */
export type Model = {
  reply(call: ModelCall): AsyncGenerator<string, ModelEnd, void>;
};

export function createAgentModel(input: {
  query: typeof queryAgent;
  apiKey: string;
  configDirectory: string;
  path: string;
  home: string;
}): Model {
  return {
    async *reply(call) {
      if (call.signal.aborted) return { status: 'stopped' };

      const abortController = new AbortController();
      const resultArrived = Promise.withResolvers<void>();
      const stopTimedOut = Promise.withResolvers<undefined>();
      let stopTimer: NodeJS.Timeout | undefined;
      let requestStop: (() => void) | undefined;
      let usesApiKey = false;
      let hasResult = false;
      let modelError: SDKAssistantMessageError | undefined;

      try {
        const messages = input.query({
          prompt: singleMessage(call.text, resultArrived.promise),
          options: agentOptions(input, call, abortController),
        });
        requestStop = () => {
          stopTimer = setTimeout(() => {
            abortController.abort();
            stopTimedOut.resolve(undefined);
          }, STOP_LIMIT_MILLISECONDS);
          // The error itself stays out of the log, because its text can hold the API key.
          messages.interrupt().catch(() => {
            console.error('The agent did not take the stop request');
          });
        };
        call.signal.addEventListener('abort', requestStop, { once: true });

        while (true) {
          const nextMessage = messages.next();
          let next = await Promise.race([nextMessage, stopTimedOut.promise]);
          // While the reader paused, the result may have arrived in time and still be queued.
          // A queued message comes before the next turn of the event loop.
          if (next === undefined) next = await Promise.race([nextMessage, nextEventLoopTurn()]);
          if (next === undefined) return { status: 'stopped' };
          if (next.done) {
            if (call.signal.aborted) return { status: 'stopped' };
            return failedEnd(modelError ?? 'no result');
          }

          const message = next.value;
          if (message.type === 'system' && message.subtype === 'init') {
            if (message.apiKeySource !== 'ANTHROPIC_API_KEY') return apiKeyUnusedEnd();
            usesApiKey = true;
          }
          if (message.type === 'assistant') modelError ??= message.error;
          if (message.type === 'result') {
            const end = endFromResult(message, modelError, call.signal.aborted);
            if (end.status === 'done' && !usesApiKey) return apiKeyUnusedEnd();
            hasResult = true;
            return end;
          }
          const text = topLevelText(message);
          if (text === undefined) continue;
          if (usesApiKey) {
            yield text;
          } else if (!call.signal.aborted) {
            return apiKeyUnusedEnd();
          }
        }
      } catch {
        if (call.signal.aborted) return { status: 'stopped' };
        // The error itself stays out of the log, because its text can hold the API key.
        return failedEnd(modelError ?? 'the agent threw an error');
      } finally {
        clearTimeout(stopTimer);
        if (requestStop) call.signal.removeEventListener('abort', requestStop);
        resultArrived.resolve();
        // After a result the agent exits by itself once its input closes, with the session saved.
        if (!hasResult) abortController.abort();
      }
    },
  };
}

function agentOptions(
  input: { apiKey: string; configDirectory: string; path: string; home: string },
  call: ModelCall,
  abortController: AbortController,
): Options {
  const options: Options = {
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    settings: { promptCacheTtl: '1h' },
    systemPrompt: { type: 'custom', prompt: SYSTEM_PROMPT, snapshot: true },
    // A chat message is sent as written: `@path` reads no file and `/name` runs no command.
    verbatimPrompts: true,
    includePartialMessages: true,
    // Without a title a new session names itself, with one more paid model call.
    title: 'Gengar chat',
    cwd: input.configDirectory,
    model: call.model,
    effort: call.effort as Options['effort'],
    abortController,
    // This is the agent's whole environment. The server's own keys and tokens never reach it.
    env: {
      PATH: input.path,
      HOME: input.home,
      CLAUDE_CONFIG_DIR: input.configDirectory,
      ANTHROPIC_API_KEY: input.apiKey,
    },
  };
  if (call.sessionId !== undefined) options.resume = call.sessionId;
  return options;
}

// The agent can only be interrupted while its input is open, so it stays open until the result.
async function* singleMessage(
  text: string,
  resultArrived: Promise<void>,
): AsyncGenerator<SDKUserMessage, void> {
  yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
  await resultArrived;
}

function nextEventLoopTurn(): Promise<undefined> {
  return new Promise((resolve) => setImmediate(resolve, undefined));
}

// Also the end when the agent never says which credential it uses.
function apiKeyUnusedEnd(): ModelEnd {
  console.error('The agent did not use the API key, so its call was ended');
  return {
    status: 'failed',
    error: 'The agent would not use the API key, so it did not reply',
  };
}

function topLevelText(message: SDKMessage): string | undefined {
  if (message.type !== 'stream_event' || message.parent_tool_use_id !== null) return undefined;
  const { event } = message;
  if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta') return undefined;
  return event.delta.text;
}

function endFromResult(
  result: SDKResultMessage,
  modelError: SDKAssistantMessageError | undefined,
  stopped: boolean,
): ModelEnd {
  const sessionId = result.session_id;
  const totals = totalsFrom(result);
  if (stopped) return withKnownTotals({ status: 'stopped', sessionId }, totals);
  if (modelError !== undefined) {
    return withKnownTotals({ ...failedEnd(modelError), sessionId }, totals);
  }
  if (result.is_error || result.subtype !== 'success') {
    return withKnownTotals({ ...failedEnd(`result ${result.subtype}`), sessionId }, totals);
  }
  return { status: 'done', sessionId, totals };
}

function failedEnd(kind: string): ModelEnd {
  console.error(`The model call failed: ${kind}`);
  if (kind === 'billing_error') {
    return { status: 'failed', error: 'The API key has no credit left' };
  }
  if (kind === 'authentication_failed') {
    return { status: 'failed', error: 'The API key was refused' };
  }
  return { status: 'failed', error: 'The model could not reply' };
}

function totalsFrom(result: SDKResultMessage): ModelTotals {
  const totals: ModelTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: result.total_cost_usd,
  };
  for (const usage of Object.values(result.modelUsage)) {
    totals.inputTokens += usage.inputTokens;
    totals.outputTokens += usage.outputTokens;
    totals.cacheReadTokens += usage.cacheReadInputTokens;
    totals.cacheWriteTokens += usage.cacheCreationInputTokens;
  }
  return totals;
}

// A call that broke off can report zeros instead of the session's totals. They are not totals.
function withKnownTotals(end: ModelEnd, totals: ModelTotals): ModelEnd {
  const allZero = Object.values(totals).every((total) => total === 0);
  return allZero ? end : { ...end, totals };
}

/** A model for tests: it sends fixed pieces and keeps every call it received. */
export function createScriptedModel(
  options: { pieces?: string[]; pauseMilliseconds?: number; end?: Partial<ModelEnd> } = {},
): Model & { calls: ModelCall[] } {
  const {
    pieces = ['This ', 'is ', 'a ', 'scripted ', 'reply.'],
    pauseMilliseconds = 0,
    end,
  } = options;
  const calls: ModelCall[] = [];
  return {
    calls,
    async *reply(call) {
      calls.push(call);
      for (const piece of pieces) {
        await pauseUnlessStopped(pauseMilliseconds, call.signal);
        if (call.signal.aborted) return { status: 'stopped' };
        yield piece;
      }
      if (call.signal.aborted) return { status: 'stopped' };
      return { status: 'done', sessionId: call.sessionId ?? 'scripted-session', ...end };
    },
  };
}

function pauseUnlessStopped(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener('abort', finish);
  });
}
