// Runs one command through the Agent SDK, as the agent does, from inside a systemd unit.
// The command comes from stand-in-api.ts, which also stores its result.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Options, query } from '@anthropic-ai/claude-agent-sdk';
import { readApiKey } from '../../../server/src/api-key.ts';
import { agentOptions, type CommandGate, type CommandVerdict } from '../../../server/src/model.ts';

// A sandbox that hangs must not hold the whole check.
const RUN_LIMIT_MILLISECONDS = 60_000;
const MODES = ['sandboxed', 'unsandboxed', 'wait', 'refuse', 'throw'];

const [address, mode = ''] = process.argv.slice(2);
const { STATE_DIRECTORY, CREDENTIALS_DIRECTORY, PATH } = process.env;
const apiKey = readApiKey(process.env);
if (address === undefined || !MODES.includes(mode)) {
  throw new Error(`Usage: node run-command.ts <address of the stand-in> ${MODES.join('|')}`);
}
if (!STATE_DIRECTORY || !CREDENTIALS_DIRECTORY || !apiKey || !PATH) {
  throw new Error('Run this from a systemd unit with StateDirectory and the credential api-key');
}

const folder = join(STATE_DIRECTORY, 'sandbox-check');
const workDirectory = join(folder, 'work');
const configDirectory = join(folder, 'config');
mkdirSync(workDirectory, { recursive: true });
mkdirSync(configDirectory, { recursive: true });

async function verdictOfMode(): Promise<CommandVerdict> {
  if (mode === 'wait') return { verdict: 'wait' };
  if (mode === 'refuse') return { verdict: 'refuse', message: 'The check refuses this command' };
  if (mode === 'throw') throw new Error('The gate of the check fails');
  return { verdict: 'run' };
}

const commandGate: CommandGate = {
  before: verdictOfMode,
  wait: async () => 'The check makes this command wait',
};

const abortController = new AbortController();
const releaseOptions = agentOptions(
  {
    apiKey,
    configDirectory,
    path: PATH,
    home: folder,
    // As in main.ts: the credentials of every unit are in one folder.
    commands: {
      workDirectory,
      secretDirectories: [resolve(CREDENTIALS_DIRECTORY, '..'), '/etc/gengar'],
    },
  },
  {
    text: 'Run it',
    model: 'sonnet',
    effort: 'medium',
    commandGate,
    signal: abortController.signal,
  },
  abortController,
);
const options: Options = {
  ...releaseOptions,
  stderr: (text) => process.stderr.write(text),
  env: { ...releaseOptions.env, ANTHROPIC_BASE_URL: address },
};
// The control, which shows that a probe finds what the sandbox hides.
if (mode === 'unsandboxed') options.sandbox = undefined;

const timer = setTimeout(() => abortController.abort(), RUN_LIMIT_MILLISECONDS);
try {
  for await (const message of query({ prompt: 'Run it', options })) {
    if (message.type === 'system' && message.subtype === 'init') {
      console.log(`permission mode: ${message.permissionMode}`);
    }
    if (message.type === 'result') console.log(`result: ${message.subtype}`);
  }
} catch (error) {
  // Uncaught, Node would print the SDK's packed source with it, which hides the reason.
  console.error(String(error));
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
}
