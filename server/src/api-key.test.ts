import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { readApiKey, whyAgentCannotSend, whyAgentCannotStart } from './api-key.ts';

const apiKey = 'dummy-value-for-tests';
const loginFound = "The agent's config folder holds a subscription login, so it will not reply";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'api-key-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true });
});

test('the key is read without the space around it', async () => {
  await writeFile(join(directory, 'api-key'), `  ${apiKey}\n`);
  const before = { ...process.env };
  expect(readApiKey({ CREDENTIALS_DIRECTORY: directory })).toBe(apiKey);
  expect({ ...process.env }).toEqual(before);
});

test('there is no key without a folder, a file or its content', async () => {
  expect(readApiKey({})).toBeUndefined();
  expect(readApiKey({ CREDENTIALS_DIRECTORY: '' })).toBeUndefined();
  expect(readApiKey({ CREDENTIALS_DIRECTORY: directory })).toBeUndefined();
  await writeFile(join(directory, 'api-key'), ' \n\t');
  expect(readApiKey({ CREDENTIALS_DIRECTORY: directory })).toBeUndefined();
});

test('an empty folder variable does not read a key from the current folder', async () => {
  await writeFile(join(directory, 'api-key'), apiKey);
  const startFolder = process.cwd();
  process.chdir(directory);
  try {
    expect(readApiKey({ CREDENTIALS_DIRECTORY: '' })).toBeUndefined();
  } finally {
    process.chdir(startFolder);
  }
});

test('a key file that cannot be read is an error', async () => {
  await mkdir(join(directory, 'api-key'));
  await writeFile(join(directory, 'api-key', 'inner'), apiKey);
  const read = () => readApiKey({ CREDENTIALS_DIRECTORY: directory });
  expect(read).toThrow('The API key file could not be read (EISDIR)');
  expect(read).not.toThrow(apiKey);
});

test('the agent can send with a key and a config folder without a login', () => {
  expect(whyAgentCannotSend({ apiKey, configDirectory: directory })).toBeUndefined();
  const missing = join(directory, 'not-made-yet');
  expect(whyAgentCannotSend({ apiKey, configDirectory: missing })).toBeUndefined();
});

test('the agent cannot send without a key', () => {
  expect(whyAgentCannotSend({ apiKey: undefined, configDirectory: directory })).toBe(
    'The agent has no API key, so it cannot reply',
  );
});

test('refuses when a login file exists, without reading it', async () => {
  const loginFile = join(directory, '.credentials.json');
  const refusal = () => whyAgentCannotSend({ apiKey, configDirectory: directory });

  await writeFile(loginFile, '');
  expect(refusal()).toBe(loginFound);
  await chmod(loginFile, 0o000);
  expect(refusal()).toBe(loginFound);
  await rm(loginFile);
  expect(refusal()).toBeUndefined();

  // Neither of these can be opened as a file, whoever runs the test.
  await mkdir(loginFile);
  expect(refusal()).toBe(loginFound);
  await rm(loginFile, { recursive: true });
  await symlink(join(directory, 'nowhere'), loginFile);
  expect(refusal()).toBe(loginFound);
});

test.each(['DEBUG_CLAUDE_AGENT_SDK', 'DEBUG', 'DEBUG_SDK'])(
  'the agent cannot start while %s switches on a debug log',
  (name) => {
    const reason = `${name} must not be set, because the Agent SDK would write a debug log`;
    expect(whyAgentCannotStart({ [name]: '1' })).toBe(reason);
    expect(whyAgentCannotStart({ [name]: '' })).toBeUndefined();
    expect(whyAgentCannotStart({})).toBeUndefined();
  },
);
