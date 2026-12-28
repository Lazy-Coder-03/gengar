import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { idleSecondsFrom, listenTargetFrom, MODEL_FILES, modelDirectoryFrom } from './settings.ts';

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'meaning-settings-'));
  await mkdir(join(folder, 'onnx'));
  for (const file of MODEL_FILES) await writeFile(join(folder, file), '');
});

afterEach(() => rm(folder, { recursive: true }));

test('takes a folder that holds every file of the model', () => {
  expect(modelDirectoryFrom(folder)).toBe(folder);
});

test.each([undefined, '', 'models'])('refuses %j as the folder of the model', (value) => {
  expect(() => modelDirectoryFrom(value)).toThrow(
    'GENGAR_MEANING_MODEL_DIRECTORY must be set to an absolute folder path',
  );
});

test.each(MODEL_FILES)('names %s when it is the file that lacks', async (file) => {
  await rm(join(folder, file));
  expect(() => modelDirectoryFrom(folder)).toThrow(
    `GENGAR_MEANING_MODEL_DIRECTORY lacks the file ${file}`,
  );
});

test('a folder with the name of a file is not that file', async () => {
  await rm(join(folder, 'config.json'));
  await mkdir(join(folder, 'config.json'));
  expect(() => modelDirectoryFrom(folder)).toThrow('lacks the file config.json');
});

test('waits 600 seconds for a request unless another whole number is set', () => {
  expect(idleSecondsFrom(undefined)).toBe(600);
  expect(idleSecondsFrom('1')).toBe(1);
  expect(idleSecondsFrom('86400')).toBe(86_400);
});

test.each(['', '0', '-1', '1.5', '1e3', ' 5', '86401'])('refuses %j idle seconds', (value) => {
  expect(() => idleSecondsFrom(value)).toThrow(
    'GENGAR_MEANING_IDLE_SECONDS must be a whole number from 1 to 86400',
  );
});

test('the socket that systemd hands to this process goes before the path', () => {
  const environment = { LISTEN_FDS: '1', LISTEN_PID: '42', GENGAR_MEANING_SOCKET: '/run/a' };
  expect(listenTargetFrom(environment, 42)).toEqual({ fd: 3 });
});

test('a socket handed to another process is not taken', () => {
  const environment = { LISTEN_FDS: '1', LISTEN_PID: '41', GENGAR_MEANING_SOCKET: '/run/a' };
  expect(listenTargetFrom(environment, 42)).toEqual({ path: '/run/a' });
});

test('refuses more than one handed socket', () => {
  expect(() => listenTargetFrom({ LISTEN_FDS: '2', LISTEN_PID: '42' }, 42)).toThrow(
    'LISTEN_FDS must be 1',
  );
});

test.each([undefined, 'run/a', `/${'a'.repeat(100)}`])('refuses the socket path %j', (path) => {
  expect(() => listenTargetFrom({ GENGAR_MEANING_SOCKET: path }, 42)).toThrow(
    'GENGAR_MEANING_SOCKET must be set to an absolute path of at most 100 bytes',
  );
});
