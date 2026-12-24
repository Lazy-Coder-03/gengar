import { statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readApiKey, whyAgentCannotSend, whyAgentCannotStart } from './api-key.ts';
import { buildApp } from './app.ts';
import { createCommandGate } from './command-gate.ts';
import {
  configDirectoryFrom,
  creditSettingsFrom,
  databaseUrlFrom,
  portFrom,
  replyPauseMillisecondsFrom,
  replyStepsFrom,
} from './config.ts';
import { createCredit } from './credit.ts';
import { createDatabasePool } from './database.ts';
import { loginSettingsFrom } from './login-settings.ts';
import { applyMigrations } from './migrate.ts';
import {
  createAgentModel,
  createScriptedModel,
  type Model,
  SCRIPTED_PIECES_WITH_STEPS,
  SCRIPTED_USAGE,
} from './model.ts';
import { addPage } from './page.ts';
import { createReplies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStore } from './store.ts';
import { createTitles } from './titles.ts';

type Agent = { model: Model; whyAgentCannotSend: () => string | undefined };

/** What the agent needs to run commands. Without it the agent has no tool. */
function commandsFrom(configDirectory: string, credentialsDirectory: string | undefined) {
  if (!credentialsDirectory) return undefined;
  const workDirectory = join(dirname(configDirectory), 'work');
  if (!statSync(workDirectory, { throwIfNoEntry: false })?.isDirectory()) {
    console.warn(`The folder ${workDirectory} does not exist, so the agent has no commands.`);
    return undefined;
  }
  // The folder above holds the credentials of every service of this Linux user.
  const secretDirectories = [resolve(credentialsDirectory, '..'), '/etc/gengar'];
  return { workDirectory, secretDirectories };
}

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
    model: createAgentModel({
      query,
      apiKey: apiKey ?? '',
      configDirectory,
      path,
      home,
      commands: commandsFrom(configDirectory, environment.CREDENTIALS_DIRECTORY),
    }),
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
        model: createScriptedModel({
          pieces,
          pauseMilliseconds,
          usage: SCRIPTED_USAGE,
        }),
        whyAgentCannotSend: () => undefined,
      }
    : await agentFrom(process.env);

const databaseUrl = databaseUrlFrom(process.env.GENGAR_DATABASE_URL);
const pool = createDatabasePool(databaseUrl);

const store = createStore(pool);
const app = buildApp(login);
const credit = createCredit(store, creditSettingsFrom(process.env));
const titles = createTitles({ store, ...agent, credit });
const replies = createReplies({
  store,
  model: agent.model,
  commandGateFor: ({ chatId, replyId }) =>
    createCommandGate({ store, chatId, replyId, now: () => new Date() }),
  onReplyDone: titles.add,
});
addChatRoutes(app, { store, replies, credit, whyAgentCannotSend: agent.whyAgentCannotSend });
addPage(app, join(import.meta.dirname, '../../web/dist'));

// Below the check for a built page, so that a start it refuses changes no data.
// A migration may take long, or wait for another server's.
const migrationPool = createDatabasePool(databaseUrl, { queryMilliseconds: 0 });
await applyMigrations(migrationPool);
await migrationPool.end();
// No reply survives a restart, so one still marked running was cut off.
await store.markRunningRepliesInterrupted();

app.addHook('onClose', async () => {
  // By now every reply has ended, so no chat is added any more.
  await titles.stopAll();
  await pool.end();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => app.close());
}

// The tunnel runs on this machine, so nothing else needs to reach the server.
const address = await app.listen({ host: '127.0.0.1', port: portFrom(process.env.GENGAR_PORT) });
console.log(`Listening on ${address}`);
