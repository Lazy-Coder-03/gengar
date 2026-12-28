import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { commandsFrom } from './command-settings.ts';

const credentialsDirectory = '/run/credentials/gengar.service';

let configDirectory: string;
let workDirectory: string;

beforeEach(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'command-settings-'));
  onTestFinished(() => rmdir(directory));
  configDirectory = join(directory, 'claude');
  workDirectory = join(directory, 'work');
});

async function makeWorkFolder() {
  await mkdir(workDirectory);
  onTestFinished(() => rmdir(workDirectory));
}

test.each([credentialsDirectory, `${credentialsDirectory}/`])(
  'commands run beside the config folder, and the secret folders of %s are hidden',
  async (directory) => {
    await makeWorkFolder();
    expect(commandsFrom(configDirectory, directory)).toStrictEqual({
      workDirectory,
      secretDirectories: ['/run/credentials', '/etc/gengar'],
    });
  },
);

test.each([undefined, ''])('no commands with the credentials folder %j', async (directory) => {
  await makeWorkFolder();
  expect(commandsFrom(configDirectory, directory)).toBeUndefined();
});

test('no commands without the work folder, or with a file in its place', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  expect(commandsFrom(configDirectory, credentialsDirectory)).toBeUndefined();

  await writeFile(workDirectory, '');
  onTestFinished(() => rm(workDirectory));
  expect(commandsFrom(configDirectory, credentialsDirectory)).toBeUndefined();

  const line = `The folder ${workDirectory} does not exist, so the agent has no commands.`;
  expect(warn.mock.calls).toEqual([[line], [line]]);
});
