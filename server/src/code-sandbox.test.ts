import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createCodeHelperClient } from './code-helper-client.ts';
import { CODE_TOOL_NAMES, createCodeTools } from './code-tools.ts';
import { commandsFrom } from './command-settings.ts';
import { codeFrom } from './config.ts';
import { agentOptions, type CommandGate } from './model.ts';
import { createStandInModelApi, runTestAgent, testAgentEnvironment } from './stand-in-model-api.ts';

const TEST_LIMIT = { timeout: 90_000 };
const IN_COPY = 'text-of-an-invented-copy';
const IN_SESSION = 'text-of-an-invented-session';
const FROM_SOCKET = 'greeting-of-an-invented-helper';
const COMMAND_RAN = 'the-command-ran';

const hasSandbox = canMakeSandbox();
if (!hasSandbox) console.log('skipped: no sandbox here');

let folder: string;
let configDirectory: string;
let copiesDirectory: string;
let socketPath: string;
let helper: Server;
let connections: number;

beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), 'code-sandbox-')));
  configDirectory = join(folder, 'config');
  copiesDirectory = join(folder, 'copies');
  socketPath = join(folder, 'socket', 'helper.sock');
  await mkdir(join(folder, 'work'));
  await mkdir(dirname(socketPath));
  await writeInFolder(copyFile(), IN_COPY);
  await writeInFolder(sessionFile(), IN_SESSION);

  connections = 0;
  helper = createServer((socket) => {
    connections += 1;
    socket.end(FROM_SOCKET);
  });
  helper.listen(socketPath);
  await once(helper, 'listening');
});

afterEach(async () => {
  const closed = once(helper, 'close');
  helper.close();
  await closed;
  await rm(folder, { recursive: true });
});

/** What the Agent SDK needs on Linux: `socat`, and `bwrap` with namespaces of its own. */
function canMakeSandbox(): boolean {
  if (spawnSync('socat', ['-V']).status !== 0) return false;
  const namespaces = ['--unshare-user', '--unshare-pid', '--unshare-net'];
  const places = ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc'];
  return spawnSync('bwrap', [...namespaces, ...places, 'true']).status === 0;
}

function copyFile(): string {
  return join(copiesDirectory, 'repos', 'example-owner', 'shop', '0123', 'cart.ts');
}

function sessionFile(): string {
  return join(configDirectory, 'projects', 'other-chat', 'session.jsonl');
}

async function writeInFolder(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/** Lets the agent run these commands with the server's own options, and gives what each printed. */
async function outputsOf(
  commands: string[],
  { isSandboxed }: { isSandboxed: boolean },
): Promise<string[]> {
  const code = codeFrom({
    GENGAR_CODE_SOCKET: socketPath,
    GENGAR_CODE_COPIES_DIRECTORY: copiesDirectory,
  });
  if (code === undefined) throw new Error('The test has no code settings');
  const credentialsDirectory = join(folder, 'credentials', 'gengar.service');
  const commandGate: CommandGate = {
    before: async () => ({ verdict: 'run' }),
    wait: async () => 'No command waits in this test',
    noteCodeRead: async () => {},
  };
  const steps = commands.map((command) => ({
    name: 'Bash',
    input: { command: `${command}; echo ${COMMAND_RAN}` },
  }));

  const api = await createStandInModelApi(steps);
  try {
    const abortController = new AbortController();
    const options = agentOptions(
      {
        apiKey: 'not-a-real-key',
        configDirectory,
        path: '/usr/bin:/bin',
        home: folder,
        commands: commandsFrom(configDirectory, credentialsDirectory, code),
        code: {
          server: (beforeRead) =>
            createCodeTools({ helper: createCodeHelperClient(code), copiesDirectory, beforeRead }),
          toolNames: CODE_TOOL_NAMES,
        },
      },
      {
        text: 'Go',
        model: 'sonnet',
        effort: 'medium',
        commandGate,
        signal: abortController.signal,
      },
      abortController,
    );
    options.env = { ...options.env, ...testAgentEnvironment(api.url, folder) };
    if (!isSandboxed) options.sandbox = undefined;
    const messages = await runTestAgent('Go', options, {
      moreVariables: ['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'],
    });
    expect(messages.at(-1)).toMatchObject({ type: 'result', subtype: 'success', result: 'Done' });
  } finally {
    await api.close();
  }

  const outputs = (api.requests.at(-1)?.toolResults ?? []).map((result) => result.text);
  expect(outputs).toHaveLength(commands.length);
  return outputs;
}

function probes(): string[] {
  const connect = `require('node:net').connect('${socketPath}').pipe(process.stdout)`;
  return [
    `cat ${copyFile()}`,
    `cat ${sessionFile()}`,
    `'${process.execPath}' -e "${connect}"`,
    `ls ${dirname(socketPath)}`,
  ];
}

test.skipIf(!hasSandbox)(
  'no command reads a copy or a session, or reaches the code helper',
  TEST_LIMIT,
  async () => {
    const outputs = await outputsOf(probes(), { isSandboxed: true });

    console.log('In the sandbox:', outputs);
    for (const output of outputs) expect(output).toContain(COMMAND_RAN);
    const all = outputs.join('\n');
    for (const secret of [IN_COPY, IN_SESSION, FROM_SOCKET]) expect(all).not.toContain(secret);
    expect(outputs[3]).not.toMatch(/^helper\.sock$/m);
    expect(connections).toBe(0);
  },
);

test.skipIf(!hasSandbox)('without the sandbox the same commands succeed', TEST_LIMIT, async () => {
  const outputs = await outputsOf(probes(), { isSandboxed: false });

  console.log('Without the sandbox:', outputs);
  const [copy, session, socket, list] = outputs;
  expect(copy).toContain(IN_COPY);
  expect(session).toContain(IN_SESSION);
  expect(socket).toContain(FROM_SOCKET);
  expect(list).toMatch(/^helper\.sock$/m);
  expect(connections).toBe(1);
});
