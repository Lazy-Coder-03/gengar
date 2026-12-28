import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, renameSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MODEL_FILES } from '../src/settings.ts';
import { connectTo } from './line-client.ts';

const MAIN = join(import.meta.dirname, '../src/main.ts');
const STAND_IN = join(import.meta.dirname, 'stand-in-process.ts');
const FAILING_MODEL = join(import.meta.dirname, 'failing-model-process.ts');
const FILE_LIST = join(import.meta.dirname, '../../deploy/praho/meaning-model-files.txt');
const realModelDirectory = process.env.GENGAR_MEANING_MODEL_DIRECTORY;
// Long, because it only ends a wait that would never end. What a test waits for is a state.
const WAIT = { timeout: 30_000, interval: 10 };
// Each test starts real processes, which takes longer beside other work.
vi.setConfig({ testTimeout: 60_000 });

if (!realModelDirectory) {
  console.warn(
    'GENGAR_MEANING_MODEL_DIRECTORY is not set, so the tests with the real model are skipped',
  );
}

type Started = {
  child: ChildProcess;
  /** All that it printed so far, apart from its errors. */
  printed(): string;
  /** Ends when the process has, with its errors. */
  ended: Promise<{ code: number | null; signal: NodeJS.Signals | null; errors: string }>;
};

let folder: string;
let models: string;
let socketPath: string;
let started: Started[];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'meaning-'));
  models = join(folder, 'models');
  socketPath = join(folder, 'socket');
  await mkdir(join(models, 'onnx'), { recursive: true });
  for (const file of MODEL_FILES) await writeFile(join(models, file), '');
  started = [];
});

afterEach(async () => {
  for (const { child, ended } of started) {
    child.kill('SIGKILL');
    await ended;
  }
  await rm(folder, { recursive: true });
});

function start(
  command: string[],
  settings: Record<string, string>,
  handedSocket?: number,
): Started {
  const [program = '', ...values] = command;
  const child = spawn(program, values, {
    // Nothing else of this environment, so no setting of the machine changes a test.
    env: { PATH: process.env.PATH, ...settings },
    stdio: ['ignore', 'pipe', 'pipe', handedSocket ?? 'ignore'],
  });
  let printed = '';
  child.stdout?.on('data', (piece) => {
    printed += piece;
  });
  let errors = '';
  child.stderr?.on('data', (piece) => {
    errors += piece;
  });
  const ended = once(child, 'close').then(([code, signal]) => ({ code, signal, errors }));
  const startedProcess = { child, printed: () => printed, ended };
  started.push(startedProcess);
  return startedProcess;
}

const listening = () => vi.waitFor(() => connectTo(socketPath), WAIT);

test('serves at the path of its setting, for its owner only, and ends with status 0', async () => {
  const { ended } = start([process.execPath, STAND_IN], {
    GENGAR_MEANING_MODEL_DIRECTORY: models,
    GENGAR_MEANING_SOCKET: socketPath,
    GENGAR_MEANING_IDLE_SECONDS: '1',
  });
  const client = await listening();
  expect(statSync(socketPath).mode & 0o777).toBe(0o700);
  client.send({ id: 1, as: 'passage', texts: ['tea'] });
  expect(await client.nextAnswer()).toEqual({ id: 1, vectors: [[12, 112]] });

  expect(await client.nextLine()).toBeUndefined();
  expect(await ended).toEqual({ code: 0, signal: null, errors: '' });
  expect(existsSync(socketPath)).toBe(false);
});

test('serves on the socket it is handed, with a request that came before its start', async () => {
  // A stand-in for systemd, which makes the socket and hands it to the process it starts.
  const standIn = createServer();
  const madePath = join(folder, 'made');
  standIn.listen(madePath);
  await once(standIn, 'listening');
  // Closing the stand-in below removes the path it knows, and systemd keeps its own.
  renameSync(madePath, socketPath);
  const { fd } = (standIn as unknown as { _handle: { fd: number } })._handle;
  // The shell has the process id that the process keeps after `exec`.
  const command = 'LISTEN_PID=$$ LISTEN_FDS=1 exec "$0" "$1"';
  const { ended } = start(
    ['/bin/sh', '-c', command, process.execPath, STAND_IN],
    { GENGAR_MEANING_MODEL_DIRECTORY: models, GENGAR_MEANING_IDLE_SECONDS: '1' },
    fd,
  );
  standIn.close();

  const client = await connectTo(socketPath);
  client.send({ id: 1, as: 'query', texts: ['tea'] });
  expect(await client.nextAnswer()).toEqual({ id: 1, vectors: [[10, 113]] });
  expect(await ended).toEqual({ code: 0, signal: null, errors: '' });
  expect(existsSync(socketPath)).toBe(true);
});

test('a stop signal ends it with status 0 and takes its socket away', async () => {
  const { child, ended } = start([process.execPath, STAND_IN], {
    GENGAR_MEANING_MODEL_DIRECTORY: models,
    GENGAR_MEANING_SOCKET: socketPath,
  });
  const client = await listening();
  // The answer shows that the start is done.
  client.send({ id: 1, as: 'query', texts: [] });
  await client.nextAnswer();
  child.kill('SIGTERM');
  expect(await ended).toEqual({ code: 0, signal: null, errors: '' });
  expect(existsSync(socketPath)).toBe(false);
});

test('fails its start with one sentence when a setting is wrong', async () => {
  const noFolder = start([process.execPath, MAIN], { GENGAR_MEANING_SOCKET: socketPath });
  expect(await noFolder.ended).toEqual({
    code: 1,
    signal: null,
    errors: 'GENGAR_MEANING_MODEL_DIRECTORY must be set to an absolute folder path\n',
  });

  await rm(join(models, 'tokenizer.json'));
  const noFile = start([process.execPath, MAIN], {
    GENGAR_MEANING_MODEL_DIRECTORY: models,
    GENGAR_MEANING_SOCKET: socketPath,
  });
  expect(await noFile.ended).toEqual({
    code: 1,
    signal: null,
    errors: 'GENGAR_MEANING_MODEL_DIRECTORY lacks the file tokenizer.json\n',
  });
});

test('fails its start with one sentence when the files are no model', async () => {
  const { ended } = start([process.execPath, MAIN], {
    GENGAR_MEANING_MODEL_DIRECTORY: models,
    GENGAR_MEANING_SOCKET: socketPath,
  });
  expect(await ended).toEqual({
    code: 1,
    signal: null,
    errors: 'The meaning model could not be loaded (SyntaxError)\n',
  });
});

test('prints nothing of a text whose run fails, neither its words nor its token numbers', async () => {
  const tokenizer = {
    version: '1.0',
    added_tokens: [],
    normalizer: null,
    pre_tokenizer: { type: 'WhitespaceSplit' },
    post_processor: null,
    decoder: null,
    model: {
      type: 'WordLevel',
      vocab: { 'query:': 71_000, bicycle: 71_001 },
      unk_token: 'unknown',
    },
  };
  await writeFile(join(models, 'tokenizer.json'), JSON.stringify(tokenizer));
  await writeFile(
    join(models, 'tokenizer_config.json'),
    '{"tokenizer_class":"PreTrainedTokenizer"}',
  );
  await writeFile(join(models, 'config.json'), '{"model_type":"bert"}');
  const { child, printed, ended } = start([process.execPath, FAILING_MODEL], {
    GENGAR_MEANING_MODEL_DIRECTORY: models,
    GENGAR_MEANING_SOCKET: socketPath,
  });
  const client = await listening();
  client.send({ id: 1, as: 'query', texts: ['bicycle'] });
  expect(await client.nextAnswer()).toEqual({ id: 1, error: 'The model failed' });
  child.kill('SIGTERM');

  // Compared whole, so that no other form of the text can hide in it.
  expect(await ended).toEqual({
    code: 0,
    signal: null,
    errors: 'The model failed (Error)\n',
  });
  expect(printed()).toBe('meaning model listening\nmeaning model ended: SIGTERM\n');
});

test('fails its start with one sentence when something is at the path of its socket', async () => {
  await writeFile(socketPath, '');
  const { ended } = start([process.execPath, STAND_IN], {
    GENGAR_MEANING_MODEL_DIRECTORY: models,
    GENGAR_MEANING_SOCKET: socketPath,
  });
  expect(await ended).toEqual({
    code: 1,
    signal: null,
    errors: 'The process could not listen on its socket (EADDRINUSE)\n',
  });
});

test('looks for the files of the list that setup and the download use', () => {
  const lines = readFileSync(FILE_LIST, 'utf8').trimEnd().split('\n');
  expect(lines[0]).toMatch(/^revision [0-9a-f]{40}$/);
  for (const line of lines.slice(1)) expect(line).toMatch(/^[0-9a-f]{64} {2}\S+$/);
  expect(lines.slice(1).map((line) => line.slice(66))).toEqual(MODEL_FILES);
});

test.skipIf(!realModelDirectory)('real model', async () => {
  const startedAt = performance.now();
  const { child, ended } = start([process.execPath, MAIN], {
    GENGAR_MEANING_MODEL_DIRECTORY: realModelDirectory ?? '',
    GENGAR_MEANING_SOCKET: socketPath,
    GENGAR_MEANING_IDLE_SECONDS: '1',
  });
  const client = await listening();
  const texts = [
    'My green bicycle stands in the shed.',
    'আমার সবুজ সাইকেলটা চালাঘরে আছে।',
    'Meri hari cycle shed mein khadi hai.',
  ];
  client.send({ id: 1, as: 'passage', texts });
  const { vectors } = (await client.nextAnswer()) as { vectors: number[][] };
  const milliseconds = Math.round(performance.now() - startedAt);
  const memory = readFileSync(`/proc/${child.pid}/status`, 'utf8').match(/VmHWM:\s+(\d+) kB/)?.[1];
  console.log(
    `real model: ${milliseconds} ms from start to first answer, at most ${Math.round(Number(memory) / 1_024)} MiB`,
  );

  expect(vectors).toHaveLength(texts.length);
  for (const vector of vectors) {
    expect(vector).toHaveLength(384);
    expect(Math.hypot(...vector)).toBeCloseTo(1, 5);
  }
  expect(await ended).toEqual({ code: 0, signal: null, errors: '' });
});
