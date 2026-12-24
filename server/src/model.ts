import type {
  Options,
  query as queryAgent,
  SDKAssistantMessage,
  SDKAssistantMessageError,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
  SDKUserMessageReplay,
} from '@anthropic-ai/claude-agent-sdk';

const STOP_LIMIT_MILLISECONDS = 5000;

const SYSTEM_PROMPT =
  'You are Gengar, a personal assistant. Answer directly, in plain words, and say so when you do not know something.';

type UserContentBlock = Exclude<SDKUserMessage['message']['content'], string>[number];
type ToolResultContent = Extract<UserContentBlock, { type: 'tool_result' }>['content'];

/** Running totals of the session, never one reply's own. */
export type ModelTotals = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
};

/** The Agent SDK's short names. Each stands for the newest model of its line. */
export const MODEL_NAMES = ['sonnet', 'opus', 'haiku', 'fable'] as const;
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export type ModelChoice = {
  model: (typeof MODEL_NAMES)[number];
  effort: (typeof EFFORTS)[number];
};

/** Aborting `signal` is the request to stop. */
export type ModelCall = ModelChoice & {
  sessionId?: string;
  text: string;
  signal: AbortSignal;
};

/** `error` is set exactly when `status` is `failed`. */
export type ModelEnd = {
  status: 'done' | 'stopped' | 'failed';
  error?: string;
  sessionId?: string;
  totals?: ModelTotals;
};

/** `callId` is the model's own id of the call, never the store's. */
export type ToolCallStarted = {
  kind: 'tool_call_started';
  callId: string;
  /** Set when another tool call made this one. */
  parentCallId?: string;
  name: string;
  input: unknown;
};

export type ToolCallFinished = {
  kind: 'tool_call_finished';
  callId: string;
  status: 'done' | 'failed';
  result: string;
};

/** A string is the next part of the reply's text. */
export type ModelPiece = string | ToolCallStarted | ToolCallFinished;

/**
 * Yields the reply's text and tool calls in pieces and returns how it ended. A failure is an end,
 * not a throw. A tool call can start or finish twice, or finish without a start.
 */
export type Model = {
  reply(call: ModelCall): AsyncGenerator<ModelPiece, ModelEnd, void>;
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
          const pieces = piecesFrom(message);
          if (pieces.length === 0) continue;
          if (usesApiKey) {
            yield* pieces;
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
    effort: call.effort,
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

function piecesFrom(message: SDKMessage): ModelPiece[] {
  if (message.type === 'assistant') return startedToolCalls(message);
  if (message.type === 'user') return finishedToolCalls(message);
  const text = topLevelText(message);
  return text === undefined ? [] : [text];
}

function topLevelText(message: SDKMessage): string | undefined {
  if (message.type !== 'stream_event' || message.parent_tool_use_id !== null) return undefined;
  const { event } = message;
  if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta') return undefined;
  return event.delta.text;
}

// The message's text is left out, because it came before in partial frames.
function startedToolCalls(message: SDKAssistantMessage): ToolCallStarted[] {
  const started: ToolCallStarted[] = [];
  for (const block of message.message.content) {
    if (block.type !== 'tool_use') continue;
    const call: ToolCallStarted = {
      kind: 'tool_call_started',
      callId: block.id,
      name: block.name,
      input: block.input,
    };
    if (message.parent_tool_use_id !== null) call.parentCallId = message.parent_tool_use_id;
    started.push(call);
  }
  return started;
}

function finishedToolCalls(message: SDKUserMessage | SDKUserMessageReplay): ToolCallFinished[] {
  // A replayed message belongs to an earlier reply.
  if ('isReplay' in message && message.isReplay) return [];
  const { content } = message.message;
  if (typeof content === 'string') return [];
  const finished: ToolCallFinished[] = [];
  for (const block of content) {
    if (block.type !== 'tool_result') continue;
    finished.push({
      kind: 'tool_call_finished',
      callId: block.tool_use_id,
      status: block.is_error ? 'failed' : 'done',
      result: resultText(block.content),
    });
  }
  return finished;
}

function resultText(content: ToolResultContent): string {
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  const parts = content.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`));
  return parts.join('\n');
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

/** Pieces for the scripted model with every kind of tool call, one of which never finishes. */
export const SCRIPTED_PIECES_WITH_STEPS: ModelPiece[] = [
  'This ',
  {
    kind: 'tool_call_started',
    callId: 'scripted-read',
    name: 'Read',
    input: { file_path: '/srv/notes/groceries.md' },
  },
  {
    kind: 'tool_call_finished',
    callId: 'scripted-read',
    status: 'done',
    result: 'Bread, apples and tea',
  },
  'is ',
  {
    kind: 'tool_call_started',
    callId: 'scripted-agent',
    name: 'Agent',
    input: { description: 'Look for recipes', prompt: 'Find a recipe with apples' },
  },
  {
    kind: 'tool_call_started',
    callId: 'scripted-search',
    parentCallId: 'scripted-agent',
    name: 'Grep',
    input: { pattern: 'apples', path: '/srv/notes' },
  },
  {
    kind: 'tool_call_finished',
    callId: 'scripted-search',
    status: 'done',
    result: 'recipes.md: Peel the apples and cut them.\n'.repeat(100),
  },
  {
    kind: 'tool_call_finished',
    callId: 'scripted-agent',
    status: 'done',
    result: 'Apple cake is in recipes.md',
  },
  'a ',
  {
    kind: 'tool_call_started',
    callId: 'scripted-missing',
    name: 'Read',
    input: { file_path: '/srv/notes/missing.md' },
  },
  {
    kind: 'tool_call_finished',
    callId: 'scripted-missing',
    status: 'failed',
    result: 'The file does not exist',
  },
  'scripted ',
  {
    kind: 'tool_call_started',
    callId: 'scripted-unfinished',
    name: 'Bash',
    input: { command: 'sleep 600' },
  },
  'reply.',
];

/** A model for tests: it sends fixed pieces and keeps every call it received. */
export function createScriptedModel(
  options: { pieces?: ModelPiece[]; pauseMilliseconds?: number; end?: Partial<ModelEnd> } = {},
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
