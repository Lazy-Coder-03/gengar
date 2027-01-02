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
  lastBackupPathFrom,
  meaningSocketFrom,
  portFrom,
  pushModeFrom,
  replyPauseMillisecondsFrom,
  replyStepsFrom,
} from './config.ts';
import { createCredit } from './credit.ts';
import { createDatabasePool } from './database.ts';
import { createExplanations } from './explanations.ts';
import { loginSettingsFrom } from './login-settings.ts';
import { createLoopMoney } from './loop-money.ts';
import { LOOP_RUN_INSTRUCTIONS, LOOP_RUN_TOOL_NAMES } from './loop-run-instructions.ts';
import { createLoopRuns } from './loop-runs.ts';
import { createLoopSchedule } from './loop-schedule.ts';
import { createLoopViews } from './loop-views.ts';
import { createLoops } from './loops.ts';
import { createMeetingLists } from './meeting-lists.ts';
import { createMeetingSaving } from './meeting-saving.ts';
import { createMeetings } from './meetings.ts';
import type { Origin } from './memory.ts';
import { createMemoryExport } from './memory-export.ts';
import { createMemoryParts, type MemoryParts } from './memory-parts.ts';
import { applyMigrations } from './migrate.ts';
import {
  createAgentModel,
  createScriptedModel,
  type LoopRunSettings,
  type Model,
  SCRIPTED_PIECES_WITH_STEPS,
  SCRIPTED_USAGE,
} from './model.ts';
import { addPage } from './page.ts';
import { createPushDevices, type PushDevices } from './push-devices.ts';
import { createPushKey } from './push-key.ts';
import { createPushSender } from './push-sender.ts';
import { REMINDER_INSTRUCTIONS } from './reminder-instructions.ts';
import { createReminderSchedule } from './reminder-schedule.ts';
import { createReminders, type Reminders } from './reminders.ts';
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

/** Throws when the agent cannot start with these settings. */
function agentSettingsFrom(environment: Record<string, string | undefined>) {
  const refusal = whyAgentCannotStart(environment);
  if (refusal) throw new Error(refusal);

  const configDirectory = configDirectoryFrom(environment.GENGAR_CONFIG_DIRECTORY);
  const { PATH: path, HOME: home } = environment;
  if (!path || !home) throw new Error('PATH and HOME must be set for the agent');
  const apiKey = readApiKey(environment);
  const code = codeFrom(environment);
  const commands = commandsFrom({
    configDirectory,
    home,
    credentialsDirectory: environment.CREDENTIALS_DIRECTORY,
    code,
  });
  if (code !== undefined && commands === undefined) {
    console.warn('GENGAR_CODE_SOCKET is set, but the agent has no commands, so it reads no code.');
  }
  return { configDirectory, path, home, apiKey, code, commands };
}

async function createAgent(
  settings: ReturnType<typeof agentSettingsFrom>,
  {
    memory,
    reminders,
    pushDevices,
  }: { memory: MemoryParts; reminders: Reminders; pushDevices: PushDevices },
): Promise<Agent> {
  const { configDirectory, path, home, apiKey, code, commands } = settings;
  // Imported here, in `codeToolsFrom`, `reminderToolsFrom`, `loopRunToolsFrom` and `loadAgentTools`,
  // so development mode never loads the Agent SDK.
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const { ABOUT_TOOL_NAMES, createAboutTools, readRelease } = await import('./about-tools.ts');
  const release = readRelease(join(import.meta.dirname, '../..'));
  const abilities = {
    commands: commands !== undefined,
    code: commands !== undefined && code !== undefined,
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
      code: code && (await codeToolsFrom(code)),
      about: {
        server: () => createAboutTools({ release, abilities }),
        toolNames: ABOUT_TOOL_NAMES,
      },
      memory: await memory.loadAgentTools(),
      reminders: await reminderToolsFrom(reminders, pushDevices),
      loopRuns: await loopRunToolsFrom(memory),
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

async function reminderToolsFrom(reminders: Reminders, devices: PushDevices) {
  const { createReminderTools, REMINDER_TOOL_NAMES } = await import('./reminder-tools.ts');
  return {
    server: (origin: Origin) =>
      createReminderTools({ reminders, devices, origin, now: () => new Date() }),
    toolNames: REMINDER_TOOL_NAMES,
    instructions: REMINDER_INSTRUCTIONS,
  };
}

async function loopRunToolsFrom({ search, notes }: MemoryParts): Promise<LoopRunSettings> {
  const { createLoopRunTools } = await import('./loop-run-tools.ts');
  const { createMemorySearchServer, SEARCH_TOOL_NAMES } = await import('./memory-tools.ts');
  return {
    finish: { server: createLoopRunTools, toolNames: LOOP_RUN_TOOL_NAMES },
    memory: {
      server: (origin: Origin) => createMemorySearchServer({ search, notes, origin }),
      toolNames: SEARCH_TOOL_NAMES,
    },
    instructions: LOOP_RUN_INSTRUCTIONS,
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
const pushMode = pushModeFrom(process.env.GENGAR_DEV_PUSH_SERVICE, login.mode);
const meaningSocket = meaningSocketFrom(process.env.GENGAR_MEANING_SOCKET);
const lastBackupPath = lastBackupPathFrom(process.env.GENGAR_LAST_BACKUP_FILE);

// Without pieces of its own the scripted model sends its plain reply.
const pieces = hasReplySteps ? SCRIPTED_PIECES_WITH_STEPS : undefined;

const agentSettings = login.mode === 'development' ? undefined : agentSettingsFrom(process.env);

const databaseUrl = databaseUrlFrom(process.env.GENGAR_DATABASE_URL);
const pool = createDatabasePool(databaseUrl);
const memory = createMemoryParts(pool, meaningSocket);
const reminders = createReminders({ pool, now: () => new Date() });
const pushDevices = createPushDevices({ pool, mode: pushMode, now: () => new Date() });
const port = portFrom(process.env.GENGAR_PORT);
// Development mode has no public address, and the page is opened on this machine.
const origin = login.mode === 'development' ? `http://127.0.0.1:${port}` : login.publicOrigin;

const agent: Agent =
  agentSettings === undefined
    ? {
        model: createScriptedModel({
          pieces,
          pauseMilliseconds,
          usage: SCRIPTED_USAGE,
        }),
        whyAgentCannotSend: () => undefined,
      }
    : await createAgent(agentSettings, { memory, reminders, pushDevices });

const store = createStore(pool);
const meetings = createMeetings({ pool });
const app = buildApp(login);
const creditSettings = creditSettingsFrom(process.env);
const credit = createCredit(store, creditSettings);
const titles = createTitles({ store, ...agent, credit });
const loopMoney = createLoopMoney({ pool, credit: creditSettings, now: () => new Date() });
const loopRuns = createLoopRuns({
  pool,
  money: loopMoney,
  store,
  credit: creditSettings,
  // Read at the call, since the replies are made with the runs.
  stopReply: (replyId) => replies.stop(replyId),
  now: () => new Date(),
});
const replies = createReplies({
  store,
  model: agent.model,
  commandGateFor: ({ chatId, replyId }) =>
    createCommandGate({ store, chatId, replyId, now: () => new Date() }),
  memoryNotes: memory.notes,
  meetings,
  loopRuns,
  onReplyDone: titles.add,
});
const loopViews = createLoopViews({ pool, credit: creditSettings, now: () => new Date() });
const explanations = createExplanations({ store, ...agent, credit });
const sessionFiles = createSessionFiles({ store, configDirectory: agent.configDirectory });
addChatRoutes(app, {
  store,
  replies,
  credit,
  explanations,
  sessionFiles,
  whyAgentCannotSend: agent.whyAgentCannotSend,
  memories: memory.memories,
  memoryReads: memory.memoryReads,
  ownerChanges: memory.ownerChanges,
  memoryExport: createMemoryExport({ pool, origin }),
  meetings,
  meetingLists: createMeetingLists({ pool }),
  meetingSaving: createMeetingSaving({ pool, fillMissingVectors: memory.fillMissingVectors }),
  reminders,
  pushDevices,
  loopRuns,
  loops: {
    loops: createLoops({ pool, now: () => new Date(), creditSizeUsd: creditSettings.sizeUsd }),
    views: loopViews,
    money: loopMoney,
    runs: loopRuns,
  },
  isDevelopmentMode: agentSettings === undefined,
  wakeMeaningModel: memory.wakeMeaningModel,
  lastBackupPath,
});
addPage(app, join(import.meta.dirname, '../../web/dist'));

// Below the check for a built page, so that a start it refuses changes no data.
// A migration may take long, or wait for another server's.
const migrationPool = createDatabasePool(databaseUrl, { queryMilliseconds: 0 });
await applyMigrations(migrationPool);
await migrationPool.end();
// Makes the pair on the first start, since a browser asks for its public key to become a device.
const pushKey = await createPushKey({ pool }).read();
const pushSender = createPushSender({
  key: pushKey,
  publicAddress: origin,
  mode: pushMode,
  now: () => new Date(),
});
const reminderSchedule = createReminderSchedule({
  pool,
  now: () => new Date(),
  devices: pushDevices,
  sender: pushSender,
  publicAddress: origin,
});
const loopSchedule = createLoopSchedule({
  pool,
  loopRuns,
  replies,
  // Without a key, or beside another login, a run fails before the model is called.
  startReply: (message) => replies.start({ ...message, refusal: agent.whyAgentCannotSend() }),
  sessionFiles,
  now: () => new Date(),
  telling: {
    devices: pushDevices,
    sender: pushSender,
    views: loopViews,
    publicAddress: origin,
  },
});
// No reply survives a restart, so one still marked running was cut off.
await store.markRunningRepliesInterrupted();
// After it, since a run ends by how its reply ended.
await loopRuns.markCutOff();
// No agent of an earlier run is left either, so none writes a deleted chat's file again.
await sessionFiles.removeLeft({ isAgentGone: true });

app.addHook('onClose', async () => {
  // By now every reply has ended, so no chat is added any more.
  await titles.stopAll();
  await Promise.all([reminderSchedule.stop(), loopSchedule.stop()]);
  await pool.end();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => app.close());
}

// The tunnel runs on this machine, so nothing else needs to reach the server.
const address = await app.listen({ host: '127.0.0.1', port });
console.log(`Listening on ${address}`);

reminderSchedule.start();
loopSchedule.start();

// After the start, because many memories take the model minutes. No page waits for them.
memory.fillMissingVectors();
