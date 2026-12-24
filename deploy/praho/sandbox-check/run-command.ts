// Runs one command through the Agent SDK, as the agent does, from inside a systemd unit.
// The command comes from stand-in-api.ts, which also stores its result.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type HookCallback, type Options, query } from '@anthropic-ai/claude-agent-sdk';
import { readApiKey } from '../../../server/src/api-key.ts';
import { sandboxSettings } from '../../../server/src/sandbox.ts';

// A sandbox that hangs must not hold the whole check.
const RUN_LIMIT_MILLISECONDS = 60_000;

const [address, mode] = process.argv.slice(2);
const { STATE_DIRECTORY, CREDENTIALS_DIRECTORY, PATH } = process.env;
const apiKey = readApiKey(process.env);
if (address === undefined || (mode !== 'sandboxed' && mode !== 'unsandboxed')) {
  throw new Error('Usage: node run-command.ts <address of the stand-in> sandboxed|unsandboxed');
}
if (!STATE_DIRECTORY || !CREDENTIALS_DIRECTORY || !apiKey) {
  throw new Error('Run this from a systemd unit with StateDirectory and the credential api-key');
}

const folder = join(STATE_DIRECTORY, 'sandbox-check');
const workDirectory = join(folder, 'work');
const configDirectory = join(folder, 'config');
mkdirSync(workDirectory, { recursive: true });
mkdirSync(configDirectory, { recursive: true });

const allowEveryCommand: HookCallback = async () => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
});

const options: Options = {
  tools: ['Bash'],
  permissionMode: 'auto',
  hooks: { PreToolUse: [{ hooks: [allowEveryCommand] }] },
  settingSources: [],
  strictMcpConfig: true,
  systemPrompt: 'Run the command.',
  title: 'Sandbox check',
  persistSession: false,
  model: 'sonnet',
  cwd: workDirectory,
  abortController: new AbortController(),
  stderr: (text) => process.stderr.write(text),
  env: {
    PATH,
    HOME: folder,
    CLAUDE_CONFIG_DIR: configDirectory,
    ANTHROPIC_API_KEY: apiKey,
    ANTHROPIC_BASE_URL: address,
  },
};
if (mode === 'sandboxed') {
  // The credentials of every unit are in one folder, and the units share a Linux user.
  const secretDirectories = [dirname(CREDENTIALS_DIRECTORY), '/etc/gengar'];
  options.sandbox = sandboxSettings({ secretDirectories, configDirectory });
}

const timer = setTimeout(() => options.abortController?.abort(), RUN_LIMIT_MILLISECONDS);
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
