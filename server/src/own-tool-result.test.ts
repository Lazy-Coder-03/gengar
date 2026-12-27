import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSdkMcpServer, type Options, tool } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { z } from 'zod';
import { CODE_RESULT_CHARACTERS } from './code-result-limit.ts';
import {
  createStandInModelApi,
  type ModelRequest,
  runTestAgent,
  type ScriptedStep,
  testAgentEnvironment,
} from './stand-in-model-api.ts';

const TEST_LIMIT = { timeout: 90_000 };
const ECHO = 'mcp__code__echo';
// The most that the agent's program passes on. One character more goes to a file.
const PROGRAM_RESULT_CHARACTERS = 50_000;

const SAMPLES = {
  ascii: 'if (count > 1) {\n\treturn "a\\b";\n}\n',
  cjk: '漢字仮名交文検索結果한국어',
  digits: '0,1;2.3:4-5/6(7)8[9]!',
};
type Kind = keyof typeof SAMPLES;
type EchoInput = { kind: Kind; characters: number };
const KINDS = Object.keys(SAMPLES) as Kind[];

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'own-tool-result-'));
});

afterEach(async () => {
  await rm(folder, { recursive: true });
});

function textOfSize(kind: Kind, characters: number): string {
  return SAMPLES[kind].repeat(characters).slice(0, characters);
}

function agentOptionsFor(apiUrl: string, events: string[]): Options {
  const echo = tool(
    'echo',
    'Gives a text of a kind and a size',
    { kind: z.enum(KINDS), characters: z.number() },
    async ({ kind, characters }) => {
      events.push('handler');
      return { content: [{ type: 'text', text: textOfSize(kind, characters) }] };
    },
  );
  return {
    tools: [],
    settingSources: [],
    strictMcpConfig: true,
    title: 'Test chat',
    model: 'sonnet',
    cwd: folder,
    env: testAgentEnvironment(apiUrl, folder),
    mcpServers: { code: createSdkMcpServer({ name: 'code', alwaysLoad: true, tools: [echo] }) },
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async (input) => {
              if (input.hook_event_name === 'PreToolUse') events.push(`hook ${input.tool_name}`);
              return {
                hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
              };
            },
          ],
        },
      ],
    },
  };
}

/** Lets the model ask for these results, and gives the requests it got and what ran, in order. */
async function askForResults(
  inputs: EchoInput[],
): Promise<{ requests: ModelRequest[]; events: string[] }> {
  return runScript(inputs.map((input) => ({ name: ECHO, input })));
}

async function runScript(
  steps: ScriptedStep[],
): Promise<{ requests: ModelRequest[]; events: string[] }> {
  const events: string[] = [];
  const api = await createStandInModelApi(steps);
  try {
    const messages = await runTestAgent('Go', agentOptionsFor(api.url, events));
    expect(messages.at(-1)).toMatchObject({ type: 'result', subtype: 'success', result: 'Done' });
  } finally {
    await api.close();
  }
  return { requests: api.requests, events };
}

test('the first request lists the own tool', TEST_LIMIT, async () => {
  const { requests } = await askForResults([{ kind: 'ascii', characters: 10 }]);

  console.log('Tools:', new Set(requests.flatMap((request) => request.toolNames)));
  console.log(
    'Paths:',
    requests.map((request) => request.path),
  );
  expect(requests[0]?.toolNames).toContain(ECHO);
  expect(requests.map((request) => request.path)).toStrictEqual(['/v1/messages', '/v1/messages']);
  expect(new Set(requests.map((request) => request.key))).toStrictEqual(
    new Set(['not-a-real-key']),
  );
});

test('a result of the largest size arrives whole', TEST_LIMIT, async () => {
  const inputs = KINDS.map((kind) => ({ kind, characters: CODE_RESULT_CHARACTERS }));
  const oneLarger = { kind: 'ascii' as const, characters: CODE_RESULT_CHARACTERS + 1 };
  const { requests } = await askForResults([...inputs, oneLarger]);

  for (const [index, { kind, characters }] of inputs.entries()) {
    // The request right after the call, which is the first one that holds its result.
    expect(requests[index + 1]?.toolResults[index]?.text).toBe(textOfSize(kind, characters));
  }
  const larger = requests.at(-1)?.toolResults.at(-1)?.text;
  const isWhole = larger === textOfSize(oneLarger.kind, oneLarger.characters);
  console.log(
    `Of ${oneLarger.characters} characters the model gets`,
    isWhole ? 'the whole text' : larger?.slice(0, 300),
  );
});

test('a result over the limit of the program becomes a file path', TEST_LIMIT, async () => {
  const { requests } = await askForResults([
    { kind: 'ascii', characters: PROGRAM_RESULT_CHARACTERS },
    { kind: 'ascii', characters: PROGRAM_RESULT_CHARACTERS + 1 },
  ]);

  const [largest, tooLarge] = requests.at(-1)?.toolResults ?? [];
  console.log(
    `Of ${PROGRAM_RESULT_CHARACTERS + 1} characters the model gets`,
    tooLarge?.text.slice(0, 300),
  );
  expect(largest?.text).toBe(textOfSize('ascii', PROGRAM_RESULT_CHARACTERS));
  expect(tooLarge?.text).toContain('Full output saved to: ');
  expect(tooLarge?.text.length).toBeLessThan(3_000);
});

test('the hook comes first', TEST_LIMIT, async () => {
  const { events } = await askForResults([{ kind: 'ascii', characters: 10 }]);

  expect(events).toStrictEqual([`hook ${ECHO}`, 'handler']);
});

test('one message can hold several calls', TEST_LIMIT, async () => {
  const echo = (kind: Kind) => ({ name: ECHO, input: { kind, characters: 10 } });
  const { requests } = await runScript([[echo('ascii'), echo('cjk')], echo('digits')]);

  const both = [
    { callId: 'toolu_1', text: textOfSize('ascii', 10) },
    { callId: 'toolu_2', text: textOfSize('cjk', 10) },
  ];
  expect(requests.map((request) => request.toolResults)).toStrictEqual([
    [],
    both,
    [...both, { callId: 'toolu_3', text: textOfSize('digits', 10) }],
  ]);
});

test('settings that name another address lead no request there', TEST_LIMIT, async () => {
  const api = await createStandInModelApi([]);
  const other = await createStandInModelApi([]);
  const options = agentOptionsFor(api.url, []);
  options.settings = {
    env: { ANTHROPIC_BASE_URL: other.url, ANTHROPIC_AUTH_TOKEN: 'not-a-real-login-1' },
  };
  try {
    await runTestAgent('Go', options);
  } finally {
    await api.close();
    await other.close();
  }

  expect(api.requests.map((request) => request.key)).toStrictEqual(['not-a-real-key']);
  expect(other.requests).toStrictEqual([]);
});

test('a request that is cut off is left out', async () => {
  const api = await createStandInModelApi([]);
  try {
    const socket = connect(Number(new URL(api.url).port), '127.0.0.1');
    await once(socket, 'connect');
    socket.write('POST /v1/messages HTTP/1.1\r\nhost: 127.0.0.1\r\ncontent-length: 100\r\n');
    // The server answers this line once it reads the body, so the cut comes in the middle of it.
    socket.write('expect: 100-continue\r\n\r\n{"model":');
    await once(socket, 'data');
    socket.destroy();

    expect((await fetch(api.url)).status).toBe(404);
  } finally {
    await api.close();
  }
  // Vitest fails the run when the cut request leaves a rejection that nothing handles.
  expect(api.requests.map((request) => request.path)).toStrictEqual(['/']);
});

test('an agent that hangs is ended at the time limit', TEST_LIMIT, async () => {
  const api = await createStandInModelApi([]);
  const options = agentOptionsFor(api.url, []);
  let programs: number[] = [];
  const hang = async () => {
    programs = await childProcesses();
    return new Promise<never>(() => {});
  };
  options.hooks = { UserPromptSubmit: [{ hooks: [hang] }] };
  try {
    await expect(runTestAgent('Go', options, { limitMilliseconds: 2_000 })).rejects.toThrow(
      'The agent did not end within 2000 milliseconds',
    );
  } finally {
    await api.close();
  }

  expect(programs).toHaveLength(1);
  expect(await childProcesses()).toStrictEqual([]);
});

/** The ids of the processes that this test process started and that still run. */
async function childProcesses(): Promise<number[]> {
  const children = await readFile(`/proc/${process.pid}/task/${process.pid}/children`, 'utf8');
  return children.split(' ').filter(Boolean).map(Number);
}

test('a test can allow one more variable', TEST_LIMIT, async () => {
  const api = await createStandInModelApi([]);
  const options = agentOptionsFor(api.url, []);
  options.env = { ...options.env, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' };
  const moreVariables = ['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'];
  try {
    const messages = await runTestAgent('Go', options, { moreVariables });
    expect(messages.at(-1)).toMatchObject({ type: 'result', subtype: 'success' });
  } finally {
    await api.close();
  }
});

test.each([
  ['another address', { ANTHROPIC_BASE_URL: 'http://127.0.0.1.example' }, 'on 127.0.0.1'],
  [
    'an address behind a user name',
    { ANTHROPIC_BASE_URL: 'http://127.0.0.1:x@api.example' },
    'on 127.0.0.1',
  ],
  [
    'a user name in the address',
    { ANTHROPIC_BASE_URL: 'http://someone@127.0.0.1:9' },
    'on 127.0.0.1',
  ],
  ['a password in the address', { ANTHROPIC_BASE_URL: 'http://:x@127.0.0.1:9' }, 'on 127.0.0.1'],
  ['no address', { ANTHROPIC_BASE_URL: undefined }, 'on 127.0.0.1'],
  ['another key', { ANTHROPIC_API_KEY: 'not-a-real-key-2' }, 'invented key'],
  [
    'a login beside the key',
    { ANTHROPIC_AUTH_TOKEN: 'not-a-real-login-1' },
    'variables ANTHROPIC_AUTH_TOKEN',
  ],
  ['another provider', { CLAUDE_CODE_USE_BEDROCK: '1' }, 'variables CLAUDE_CODE_USE_BEDROCK'],
  ['another home', { HOME: '/nonexistent' }, 'temporary folder'],
  ['a home above the folder', { HOME: `${tmpdir()}/../nonexistent` }, 'temporary folder'],
  [
    'a config above the folder',
    { CLAUDE_CONFIG_DIR: `${tmpdir()}/../nonexistent` },
    'temporary folder',
  ],
  ['more traffic', { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '' }, 'nothing but its requests'],
  ['a login from settings', { CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '' }, 'login from settings'],
])('no agent starts with %s', async (_what, wrong, reason) => {
  const options = agentOptionsFor('http://127.0.0.1:9', []);
  options.env = { ...options.env, ...wrong };

  await expect(runTestAgent('Go', options)).rejects.toThrow(reason);
});
