import { join } from 'node:path';
import { readApiKey, whyAgentCannotSend, whyAgentCannotStart } from './api-key.ts';
import { buildApp } from './app.ts';
import { createCodeHelperClient } from './code-helper-client.ts';
import { createCommandGate } from './command-gate.ts';
import { commandsFrom } from './command-settings.ts';
import {
  type CodeHelperSettings,
  codeFrom,
  configDirectoryFrom,
  creditSettingsFrom,
  databaseUrlFrom,
  portFrom,
  replyPauseMillisecondsFrom,
  replyStepsFrom,
} from './config.ts';
import { createCredit } from './credit.ts';
import { createDatabasePool } from './database.ts';
import { createExplanations } from './explanations.ts';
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
import { createSessionFiles } from './session-files.ts';
import { createStore } from './store.ts';
import { createTitles } from './titles.ts';

type Agent = {
  model: Model;
  /** Where the agent keeps its sessions. The scripted model keeps none. */
  configDirectory?: string;
  whyAgentCannotSend: () => string | undefined;
};

async function agentFrom(environment: Record<string, string | undefined>): Promise<Agent> {
  const refusal = whyAgentCannotStart(environment);
  if (refusal) throw new Error(refusal);

  const configDirectory = configDirectoryFrom(environment.GENGAR_CONFIG_DIRECTORY);
  const { PATH: path, HOME: home } = environment;
  if (!path || !home) throw new Error('PATH and HOME must be set for the agent');
  const apiKey = readApiKey(environment);
  const codeSettings = codeFrom(environment);
  const commands = commandsFrom({
    configDirectory,
    home,
    credentialsDirectory: environment.CREDENTIALS_DIRECTORY,
    code: codeSettings,
  });
  if (codeSettings !== undefined && commands === undefined) {
    console.warn('GENGAR_CODE_SOCKET is set, but the agent has no commands, so it reads no code.');
  }
  // Imported here and in `codeToolsFrom`, so development mode never loads the Agent SDK.
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const { ABOUT_TOOL_NAMES, createAboutTools, readRelease } = await import('./about-tools.ts');
  const release = readRelease(join(import.meta.dirname, '../..'));
  const abilities = {
    commands: commands !== undefined,
    code: commands !== undefined && codeSettings !== undefined,
  };
  return {
    // Without a key every message is refused before the model is called.
    model: createAgentModel({
      query,
      apiKey: apiKey ?? '',
      configDirectory,
      path,
      home,
      commands,
      code: codeSettings && (await codeToolsFrom(codeSettings)),
      about: {
        server: () => createAboutTools({ release, abilities }),
        toolNames: ABOUT_TOOL_NAMES,
      },
    }),
    configDirectory,
    whyAgentCannotSend: () => whyAgentCannotSend({ apiKey, configDirectory }),
  };
}

async function codeToolsFrom(settings: CodeHelperSettings) {
  const { CODE_TOOL_NAMES, createCodeTools } = await import('./code-tools.ts');
  const helper = createCodeHelperClient(settings);
  const { copiesDirectory } = settings;
  return {
    server: (beforeRead: () => Promise<void>) =>
      createCodeTools({ helper, copiesDirectory, beforeRead }),
    toolNames: CODE_TOOL_NAMES,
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
const explanations = createExplanations({ store, ...agent, credit });
const sessionFiles = createSessionFiles({ store, configDirectory: agent.configDirectory });
addChatRoutes(app, {
  store,
  replies,
  credit,
  explanations,
  sessionFiles,
  whyAgentCannotSend: agent.whyAgentCannotSend,
});
addPage(app, join(import.meta.dirname, '../../web/dist'));

// Below the check for a built page, so that a start it refuses changes no data.
// A migration may take long, or wait for another server's.
const migrationPool = createDatabasePool(databaseUrl, { queryMilliseconds: 0 });
await applyMigrations(migrationPool);
await migrationPool.end();
// No reply survives a restart, so one still marked running was cut off.
await store.markRunningRepliesInterrupted();
// No agent of an earlier run is left either, so none writes a deleted chat's file again.
await sessionFiles.removeLeft({ isAgentGone: true });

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
