import { join } from 'node:path';
import { Pool } from 'pg';
import { readApiKey, whyAgentCannotSend, whyAgentCannotStart } from './api-key.ts';
import { buildApp } from './app.ts';
import {
  configDirectoryFrom,
  databaseUrlFrom,
  portFrom,
  replyPauseMillisecondsFrom,
  replyStepsFrom,
} from './config.ts';
import { loginSettingsFrom } from './login-settings.ts';
import { applyMigrations } from './migrate.ts';
import {
  createAgentModel,
  createScriptedModel,
  type Model,
  SCRIPTED_PIECES_WITH_STEPS,
} from './model.ts';
import { addPage } from './page.ts';
import { createReplies, errorKind } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStore } from './store.ts';

type Agent = { model: Model; whyAgentCannotSend: () => string | undefined };

async function agentFrom(environment: Record<string, string | undefined>): Promise<Agent> {
  const refusal = whyAgentCannotStart(environment);
  if (refusal) throw new Error(refusal);

  const configDirectory = configDirectoryFrom(environment.GENGAR_CONFIG_DIRECTORY);
  const { PATH: path, HOME: home } = environment;
  if (!path || !home) throw new Error('PATH and HOME must be set for the agent');
  const apiKey = readApiKey(environment);
  // Imported here, so development mode never loads the Agent SDK.
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  return {
    // Without a key every message is refused before the model is called.
    model: createAgentModel({ query, apiKey: apiKey ?? '', configDirectory, path, home }),
    whyAgentCannotSend: () => whyAgentCannotSend({ apiKey, configDirectory }),
  };
}

const login = loginSettingsFrom(process.env);
if (login.mode === 'development') {
  console.warn('Development mode: there is no login. Only local requests are answered.');
}
// Read in every mode, so that one set outside development mode stops the start.
const hasReplySteps = replyStepsFrom(process.env.GENGAR_DEV_REPLY_STEPS, login.mode);
const pauseMilliseconds = replyPauseMillisecondsFrom(
  process.env.GENGAR_DEV_REPLY_PAUSE_MILLISECONDS,
  login.mode,
);

// Without pieces of its own the scripted model sends its plain reply.
const pieces = hasReplySteps ? SCRIPTED_PIECES_WITH_STEPS : undefined;

const agent: Agent =
  login.mode === 'development'
    ? {
        model: createScriptedModel({ pieces, pauseMilliseconds }),
        whyAgentCannotSend: () => undefined,
      }
    : await agentFrom(process.env);

const pool = new Pool({ connectionString: databaseUrlFrom(process.env.GENGAR_DATABASE_URL) });
// Without a listener a lost idle connection ends the process. The pool opens a new one when needed.
pool.on('error', (error) => console.error(`Lost a database connection (${errorKind(error)})`));

const store = createStore(pool);
const app = buildApp(login);
const replies = createReplies({ store, model: agent.model });
addChatRoutes(app, { store, replies, whyAgentCannotSend: agent.whyAgentCannotSend });
addPage(app, join(import.meta.dirname, '../../web/dist'));

// Below the check for a built page, so that a start it refuses changes no data.
await applyMigrations(pool);
// No reply survives a restart, so one still marked running was cut off.
await store.markRunningRepliesInterrupted();

app.addHook('onClose', () => pool.end());

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => app.close());
}

// The tunnel runs on this machine, so nothing else needs to reach the server.
const address = await app.listen({ host: '127.0.0.1', port: portFrom(process.env.GENGAR_PORT) });
console.log(`Listening on ${address}`);
