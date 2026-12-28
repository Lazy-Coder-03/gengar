import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

const REPO = join(import.meta.dirname, '../..');
const SCRIPT = join(REPO, 'scripts/fetch-meaning-model.sh');

let folder: string;
let target: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'fetch-meaning-'));
  target = join(folder, 'model');
  await mkdir(join(folder, 'bin'));
});

afterEach(() => rm(folder, { recursive: true }));

/** Runs the script with a stand-in for `curl`, so nothing is downloaded. */
async function fetchInto(path: string, curl: string) {
  await writeFile(join(folder, 'bin/curl'), `#!/usr/bin/env bash\n${curl}\n`, { mode: 0o755 });
  const env = { PATH: `${join(folder, 'bin')}:${process.env.PATH}` };
  const { status, stderr } = spawnSync(SCRIPT, [path], { env, encoding: 'utf8' });
  return { status, stderr };
}

const WRITE_THE_FILE = 'while [[ $1 != --output ]]; do shift; done; echo "$3" >"$2"';

test.each([
  ['exit 22', 'could not be downloaded'],
  ['exit 0', 'is missing after its download'],
  [WRITE_THE_FILE, 'has the wrong hash'],
])('with a download that does `%s` it names the file and leaves none', async (curl, problem) => {
  expect(await fetchInto(target, curl)).toEqual({
    status: 1,
    stderr: `Stopped: onnx/model_quantized.onnx ${problem}\n`,
  });
  expect(readdirSync(target)).toEqual([]);
});

test('refuses a folder in the repo and makes nothing there', async () => {
  const inRepo = join(REPO, 'meaning/model-files');
  expect(await fetchInto(inRepo, 'exit 0')).toEqual({
    status: 1,
    stderr: `Stopped: ${inRepo} lies in the repo\n`,
  });
  expect(existsSync(inRepo)).toBe(false);
});

test('refuses a folder that holds something and leaves it as it is', async () => {
  await mkdir(target);
  await writeFile(join(target, 'config.json'), 'kept');
  expect(await fetchInto(target, 'exit 0')).toEqual({
    status: 1,
    stderr: `Stopped: ${target} is not empty\n`,
  });
  expect(readdirSync(target)).toEqual(['config.json']);
});

// Root owns every folder, so no folder of another user is refused to it.
test.skipIf(process.getuid?.() === 0)('refuses a folder of another user', async () => {
  expect(await fetchInto('/usr', 'exit 0')).toEqual({
    status: 1,
    stderr: 'Stopped: /usr belongs to another user\n',
  });
});

test('lets no download grow over 150 MB', async () => {
  const given = join(folder, 'given');
  await fetchInto(target, `printf '%s\\n' "$@" >"${given}"; exit 22`);
  expect(readFileSync(given, 'utf8')).toContain('--max-filesize\n150000000\n');
});
