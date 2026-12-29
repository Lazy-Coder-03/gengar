import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSdkMcpServer, type Options, tool } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { agentOptions } from './model.ts';
import { createStandInModelApi, runTestAgent, testAgentEnvironment } from './stand-in-model-api.ts';

const TEST_LIMIT = { timeout: 90_000 };
const NOTE = 'The parrot is called Pistachio';

let folder: string;
let configDirectory: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'program-memory-'));
  configDirectory = join(folder, 'config');
  // The program names the folder of a project by its path.
  const project = configDirectory.replace(/[^a-zA-Z0-9]/g, '-');
  const memory = join(configDirectory, 'projects', project, 'memory');
  await mkdir(memory, { recursive: true });
  await writeFile(join(memory, 'MEMORY.md'), `- ${NOTE}\n`);
});

afterEach(async () => {
  await rm(folder, { recursive: true });
});

// The stand-in answers only an agent that has a tool.
const about = {
  server: () => {
    const nothing = tool('about', 'Says nothing', {}, async () => ({ content: [] }));
    return createSdkMcpServer({ name: 'gengar', tools: [nothing] });
  },
  toolNames: ['mcp__gengar__about'],
};

/** All that the model gets in a new session. */
async function requestsOf(changeSettings: (options: Options) => void = () => {}): Promise<string> {
  const api = await createStandInModelApi([]);
  try {
    const abortController = new AbortController();
    const options = agentOptions(
      { apiKey: 'not-a-real-key', configDirectory, path: '/usr/bin:/bin', home: folder, about },
      { text: 'Go', model: 'sonnet', effort: 'medium', signal: abortController.signal },
      abortController,
    );
    options.env = { ...options.env, ...testAgentEnvironment(api.url, folder) };
    changeSettings(options);
    const messages = await runTestAgent('Go', options);
    expect(messages.at(-1)).toMatchObject({ type: 'result', subtype: 'success', result: 'Done' });
  } finally {
    await api.close();
  }
  expect(api.requests.length).toBeGreaterThan(0);
  return api.requests.map(({ body }) => body).join('\n');
}

test("the model gets nothing from the program's own memory file", TEST_LIMIT, async () => {
  expect(await requestsOf()).not.toContain(NOTE);
  // The same file with the memory on, or the test could look at the wrong place.
  const withMemory = await requestsOf((options) => {
    if (typeof options.settings === 'object') options.settings.autoMemoryEnabled = true;
  });
  expect(withMemory).toContain(NOTE);
});
