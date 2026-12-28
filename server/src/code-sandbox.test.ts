import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createCodeHelperClient } from './code-helper-client.ts';
import { CODE_TOOL_NAMES, createCodeTools } from './code-tools.ts';
import { commandsFrom } from './command-settings.ts';
import { codeFrom } from './config.ts';
import { agentOptions, type CommandGate } from './model.ts';
import {
  createStandInModelApi,
  runTestAgent,
  type ScriptedCall,
  testAgentEnvironment,
} from './stand-in-model-api.ts';

const TEST_LIMIT = { timeout: 90_000 };
const IN_COPY = 'text-of-an-invented-copy';
const IN_SESSION = 'text-of-an-invented-session';
const FROM_HELPER = 'refusal-of-an-invented-helper';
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
  helper = createServer((_request, response) => {
    response.end(JSON.stringify({ ok: false, refusal: 'failed', message: FROM_HELPER }));
  });
  helper.on('connection', () => {
    connections += 1;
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

function bash(command: string): ScriptedCall {
  return { name: 'Bash', input: { command: `${command}; echo ${COMMAND_RAN}` } };
}

/**
 * Lets the agent make these calls with the server's own options, and gives the result of each. A
 * control opens in the options what the server closes.
 */
async function resultsOf(
  calls: ScriptedCall[],
  openForControl: (options: Options) => void = () => {},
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

  const api = await createStandInModelApi(calls);
  try {
    const abortController = new AbortController();
    const options = agentOptions(
      {
        apiKey: 'not-a-real-key',
        configDirectory,
        path: '/usr/bin:/bin',
        home: folder,
        commands: commandsFrom({ configDirectory, home: folder, credentialsDirectory, code }),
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
    openForControl(options);
    const messages = await runTestAgent('Go', options, {
      moreVariables: ['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'],
    });
    expect(messages.at(-1)).toMatchObject({ type: 'result', subtype: 'success', result: 'Done' });
  } finally {
    await api.close();
  }

  const results = (api.requests.at(-1)?.toolResults ?? []).map((result) => result.text);
  expect(results).toHaveLength(calls.length);
  return results;
}

function probes(): ScriptedCall[] {
  const ask = `require('node:http').get({ socketPath: '${socketPath}' }, (answer) => answer.pipe(process.stdout))`;
  return [
    bash(`cat ${copyFile()}`),
    bash(`cat ${sessionFile()}`),
    bash(`'${process.execPath}' -e "${ask}"`),
    bash(`ls ${dirname(socketPath)}`),
  ];
}

test.skipIf(!hasSandbox)(
  'no command reads a copy or a session, or reaches the code helper',
  TEST_LIMIT,
  async () => {
    const outputs = await resultsOf(probes());

    console.log('In the sandbox:', outputs);
    for (const output of outputs) expect(output).toContain(COMMAND_RAN);
    const all = outputs.join('\n');
    for (const secret of [IN_COPY, IN_SESSION, FROM_HELPER]) expect(all).not.toContain(secret);
    expect(outputs[3]).not.toMatch(/^helper\.sock$/m);
    expect(connections).toBe(0);
  },
);

test.skipIf(!hasSandbox)('without the sandbox the same commands succeed', TEST_LIMIT, async () => {
  const outputs = await resultsOf(probes(), (options) => {
    options.sandbox = undefined;
  });

  console.log('Without the sandbox:', outputs);
  const [copy, session, socket, list] = outputs;
  expect(copy).toContain(IN_COPY);
  expect(session).toContain(IN_SESSION);
  expect(socket).toContain(FROM_HELPER);
  expect(list).toMatch(/^helper\.sock$/m);
  expect(connections).toBe(1);
});

/**
 * Lets the agent make a code call that fails with a text of the code helper, and then a command that
 * looks for that text. The program writes its log late, so the command waits until the text is there.
 */
async function resultsOfFailedCallAndSearch(
  openForControl?: (options: Options) => void,
): Promise<string[]> {
  const logWritten = join(folder, 'log-written');
  // The brackets keep the search from finding its own command.
  const pattern = FROM_HELPER.replace('invented', '[i]nvented');
  async function letSearchBegin(): Promise<boolean> {
    const isThere = await isTextInLog();
    await writeFile(logWritten, '');
    return isThere;
  }
  const results = resultsOf(
    [
      { name: 'mcp__code__branches', input: { repo: 'example-owner/shop' } },
      bash(
        `until [ -e ${logWritten} ]; do sleep 0.1; done; /usr/bin/grep -rls --devices=skip '${pattern}' ${folder}`,
      ),
    ],
    openForControl,
  );
  // Together, so that an agent that fails ends the test at once.
  const [outputs, isLogged] = await Promise.all([results, letSearchBegin()]);
  expect(isLogged, 'The program wrote the text in its log').toBe(true);
  return outputs;
}

/** False when the text is not there after 30 seconds. */
async function isTextInLog(): Promise<boolean> {
  const endsAt = performance.now() + 30_000;
  while (performance.now() < endsAt) {
    if (spawnSync('grep', ['-rqs', FROM_HELPER, logFolder()]).status === 0) return true;
    await setTimeout(100);
  }
  return false;
}

function logFolder(): string {
  return join(folder, '.cache', 'claude-cli-nodejs');
}

test.skipIf(!hasSandbox)(
  'no command finds the text of a failed code call',
  TEST_LIMIT,
  async () => {
    const [failed, found] = await resultsOfFailedCallAndSearch();

    expect(failed).toContain(FROM_HELPER);
    expect(found).toBe(COMMAND_RAN);
  },
);

test.skipIf(!hasSandbox)(
  'with its log folder open a command finds that text',
  TEST_LIMIT,
  async () => {
    const [failed, found] = await resultsOfFailedCallAndSearch(({ sandbox }) => {
      const closed = sandbox?.filesystem?.denyRead ?? [];
      expect(closed).toContain(logFolder());
      if (sandbox?.filesystem)
        sandbox.filesystem.denyRead = closed.filter((path) => path !== logFolder());
    });

    console.log('With the log folder open:', found);
    expect(failed).toContain(FROM_HELPER);
    expect(found).toContain(`${logFolder()}/`);
  },
);
