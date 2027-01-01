import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  ABOUT_RESULT_CHARACTERS,
  ABOUT_TOOL_NAMES,
  createAboutTools,
  describeGengar,
  readRelease,
} from './about-tools.ts';
import { agentOptions } from './model.ts';
import {
  createStandInModelApi,
  runTestAgent,
  type ScriptedStep,
  testAgentEnvironment,
} from './stand-in-model-api.ts';

const CHANGELOG = `# Changelog

What is new.

## Unreleased

- Sings in the shower.

## 0.3.0 (2030-03-01)

- Waters the leeks (#12).

## 0.2.0 (2030-02-01)

- Counts the apples.

## 0.1.0 (2030-01-01)

- Says hello.

## (Older notes)

- Hums.
`;
const ON = { commands: true, code: true };

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'about-tools-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(folder, { recursive: true });
});

async function writeRelease({
  version = '0.3.0',
  changelog = CHANGELOG,
}: {
  version?: string;
  changelog?: string;
} = {}) {
  await writeFile(join(folder, 'package.json'), JSON.stringify({ name: 'gengar', version }));
  await writeFile(join(folder, 'CHANGELOG.md'), changelog);
}

test('without a version: the running one and the newest releases, never Unreleased', async () => {
  await writeRelease();
  const text = describeGengar({ release: readRelease(folder), abilities: ON });
  expect(text).toContain('Running version: 0.3.0');
  expect(text.indexOf('Waters the leeks (#12).')).toBeLessThan(text.indexOf('Says hello.'));
  expect(text).toContain('## 0.2.0 (2030-02-01)');
  expect(text).not.toContain('Sings');
  expect(text).not.toContain('Unreleased');
  expect(text).not.toContain('Hums');
});

test('releases are ordered by number, so 0.9.0 is not later than 0.10.0', async () => {
  const changelog = '## 0.10.0\n\n- Ten.\n\n## 0.9.0\n\n- Nine.\n';
  await writeRelease({ version: '0.10.0', changelog });
  expect(describeGengar({ release: readRelease(folder), abilities: ON })).toContain('- Nine.');
  await writeRelease({ version: '0.9.0', changelog });
  expect(describeGengar({ release: readRelease(folder), abilities: ON })).not.toContain('- Ten.');
});

test('with a version: that release alone, and a sentence for one that is not there', async () => {
  await writeRelease();
  const release = readRelease(folder);
  const text = describeGengar({ release, abilities: ON, version: 'v0.2.0' });
  expect(text).toContain('Counts the apples.');
  expect(text).not.toContain('Waters');
  expect(text).not.toContain('Says hello.');
  for (const version of ['9.9.9', 'Unreleased']) {
    const missing = describeGengar({ release, abilities: ON, version });
    expect(missing).toContain('The changelog has no such release. It has: 0.3.0, 0.2.0, 0.1.0.');
    expect(missing).not.toContain('Sings');
  }
});

test('a release later than the running one is left out', async () => {
  await writeRelease({ version: '0.2.0' });
  const release = readRelease(folder);
  expect(describeGengar({ release, abilities: ON })).not.toContain('Waters');
  expect(describeGengar({ release, abilities: ON, version: '0.3.0' })).not.toContain('Waters');
});

test.each([
  { abilities: { commands: true, code: true }, commands: 'on', code: 'on' },
  { abilities: { commands: true, code: false }, commands: 'on', code: 'off' },
  { abilities: { commands: false, code: false }, commands: 'off', code: 'off' },
])('says what is turned on here: %j', async ({ abilities, commands, code }) => {
  await writeRelease();
  const text = describeGengar({ release: readRelease(folder), abilities });
  expect(text).toContain(`Running commands: ${commands}`);
  expect(text).toContain(`Reading code: ${code}`);
  expect(text).toContain('Remembering across chats: on');
  expect(text).toContain('Reminders: on');
});

test('a long changelog stays within the limit and names the releases left out', async () => {
  const releases = Array.from(
    { length: 40 },
    (_, index) => `## 0.${40 - index}.0\n\n- ${'Leeks and apples. '.repeat(60)}\n`,
  );
  await writeRelease({ version: '0.40.0', changelog: releases.join('\n') });
  const text = describeGengar({ release: readRelease(folder), abilities: ON });
  expect(text.length).toBeLessThanOrEqual(ABOUT_RESULT_CHARACTERS);
  expect(text).toContain('## 0.40.0');
  expect(text).toMatch(
    /Older releases left out, each to be read by its version: 0\.\d+\.0, .*0\.1\.0/,
  );
});

test('one release over the limit is cut at the end of a line, and says so', async () => {
  const lines = Array.from({ length: 2000 }, (_, index) => `- Entry ${index} of the leeks.`);
  await writeRelease({ changelog: `## 0.3.0\n\n${lines.join('\n')}\n` });
  for (const version of [undefined, '0.3.0']) {
    const text = describeGengar({ release: readRelease(folder), abilities: ON, version });
    expect(text.length).toBeLessThanOrEqual(ABOUT_RESULT_CHARACTERS);
    expect(text).toMatch(
      /- Entry \d+ of the leeks\.\n\n\d+ more lines of this release are left out\./,
    );
  }
});

test.each([
  { name: 'no files', prepare: async () => {} },
  {
    name: 'a package.json that is no JSON',
    prepare: async () => {
      await writeRelease();
      await writeFile(join(folder, 'package.json'), '{');
    },
  },
  { name: 'a version that is none', prepare: () => writeRelease({ version: 'leek' }) },
  { name: 'a changelog without a release', prepare: () => writeRelease({ changelog: '# Leeks' }) },
  {
    name: 'a folder in the place of the changelog',
    prepare: async () => {
      await writeRelease();
      await rm(join(folder, 'CHANGELOG.md'));
      await mkdir(join(folder, 'CHANGELOG.md'));
    },
  },
])('$name: a plain sentence and no error', async ({ prepare }) => {
  await prepare();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const text = describeGengar({ release: readRelease(folder), abilities: ON });
  expect(text).toContain('could not be read');
  expect(text).toContain('Running commands: on');
  expect(console.warn).toHaveBeenCalledTimes(1);
});

test('the release of this checkout can be read', () => {
  const release = readRelease(join(import.meta.dirname, '../..'));
  const text = describeGengar({ release, abilities: ON });
  const [, running] = text.match(/Running version: (\d+\.\d+\.\d+)/) ?? [];
  expect(text).toContain(`## ${running} (`);
  // Asked for by its version, because a long changelog leaves the oldest releases out.
  const oldest = describeGengar({ release, abilities: ON, version: '0.1.0' });
  expect(oldest).toContain('## 0.1.0 (');
});

test("the agent's own program calls the tool, with commands off", { timeout: 90_000 }, async () => {
  await writeRelease();
  const [name] = ABOUT_TOOL_NAMES;
  const steps: ScriptedStep[] = [{ name: String(name), input: { version: null } }];
  const api = await createStandInModelApi(steps);
  try {
    const about = {
      server: () => createAboutTools({ release: readRelease(folder), abilities: ON }),
      toolNames: ABOUT_TOOL_NAMES,
    };
    const options: Options = {
      ...agentOptions(
        { apiKey: 'dummy', configDirectory: folder, path: '', home: folder, about },
        {
          text: 'What is new?',
          model: 'sonnet',
          effort: 'low',
          signal: new AbortController().signal,
        },
        new AbortController(),
      ),
      env: testAgentEnvironment(api.url, folder),
    };
    await runTestAgent('What is new?', options);
    const last = api.requests.at(-1);
    expect(last?.toolNames).toEqual(expect.arrayContaining(ABOUT_TOOL_NAMES));
    expect(last?.toolNames).not.toContain('Bash');
    expect(last?.toolResults).toEqual([
      { callId: 'toolu_1', text: expect.stringContaining('Waters the leeks (#12).') },
    ]);
  } finally {
    await api.close();
  }
});
