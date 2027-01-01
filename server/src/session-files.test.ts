import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createSessionFiles } from './session-files.ts';

vi.mock('node:fs/promises', { spy: true });

let root: string;
let configDirectory: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'gengar-session-files-'));
  configDirectory = join(root, 'config');
  await mkdir(join(configDirectory, 'projects/-work'), { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true });
});

function storeWith(...sessionIds: string[]) {
  const left = new Set(sessionIds);
  return {
    left,
    listLeftSessions: async () => [...left],
    forgetSession: async (sessionId: string) => {
      left.delete(sessionId);
    },
  };
}

test('removes all files and folders of a deleted session and no others', async () => {
  const gone = randomUUID();
  const kept = randomUUID();
  const project = join(configDirectory, 'projects/-work');
  for (const id of [gone, kept]) {
    await writeFile(join(project, `${id}.jsonl`), 'words');
    await mkdir(join(project, id, 'subagents'), { recursive: true });
    await writeFile(join(project, id, 'subagents/a.jsonl'), 'words');
    await mkdir(join(configDirectory, 'file-history', id), { recursive: true });
  }
  await writeFile(join(configDirectory, '.claude.json'), '{}');

  const store = storeWith(gone);
  await createSessionFiles({ store, configDirectory }).removeLeft();
  expect(existsSync(join(project, `${gone}.jsonl`))).toBe(false);
  expect(existsSync(join(project, gone))).toBe(false);
  expect(existsSync(join(configDirectory, 'file-history', gone))).toBe(false);
  expect(existsSync(join(project, `${kept}.jsonl`))).toBe(true);
  expect(existsSync(join(project, kept, 'subagents/a.jsonl'))).toBe(true);
  expect(existsSync(join(configDirectory, 'file-history', kept))).toBe(true);
  expect(existsSync(join(configDirectory, '.claude.json'))).toBe(true);
});

test('looks for the files of a session again until no agent can be left', async () => {
  const id = randomUUID();
  const project = join(configDirectory, 'projects/-work');
  const store = storeWith(id);
  const files = createSessionFiles({ store, configDirectory });
  // Nothing is there at the first call. The agent then writes twice, under two names.
  await files.removeLeft();
  for (const name of [`${id}.jsonl`, `events.${id}.json`]) {
    await writeFile(join(project, name), 'words');
    await files.removeLeft();
    expect(existsSync(join(project, name))).toBe(false);
    expect(store.left.size).toBe(1);
  }
  await files.removeLeft({ isAgentGone: true });
  expect(store.left.size).toBe(0);
});

test('reads each folder once for any number of sessions', async () => {
  const gone = Array.from({ length: 20 }, () => randomUUID());
  const project = join(configDirectory, 'projects/-work');
  for (const id of gone) await writeFile(join(project, `${id}.jsonl`), 'words');
  const reads = vi.mocked(readdir);
  reads.mockClear();

  await createSessionFiles({ store: storeWith(...gone), configDirectory }).removeLeft();
  expect(reads.mock.calls.map(([path]) => path)).toEqual([
    configDirectory,
    join(configDirectory, 'projects'),
    project,
  ]);
  expect(await readdir(project)).toEqual([]);
});

test('follows no link out of the folder', async () => {
  const id = randomUUID();
  const outside = join(root, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, `${id}.jsonl`), 'words');
  await symlink(outside, join(configDirectory, 'link'));
  await symlink(outside, join(configDirectory, id));
  await createSessionFiles({ store: storeWith(id), configDirectory }).removeLeft();
  expect(existsSync(join(outside, `${id}.jsonl`))).toBe(true);
  expect(existsSync(join(configDirectory, id))).toBe(false);
});

test.each(['', '.', '..', 'projects', '../outside'])('an id %j removes nothing', async (id) => {
  const store = storeWith(id);
  await createSessionFiles({ store, configDirectory }).removeLeft({ isAgentGone: true });
  expect(existsSync(join(configDirectory, 'projects/-work'))).toBe(true);
  expect(store.left.size).toBe(0);
});

test('a session stays on the list until its files are gone', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const store = storeWith(randomUUID());
  const missing = join(root, 'missing');
  await createSessionFiles({ store, configDirectory: missing }).removeLeft({
    isAgentGone: true,
  });
  expect(store.left.size).toBe(1);
  expect(log).toHaveBeenCalledOnce();
});
