import { statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { CodeHelperSettings } from './config.ts';

/**
 * What the agent needs to run commands. Without it the agent has no tool. `code` has no default, so
 * that no caller turns the code tools on and leaves their folders open to commands.
 */
export function commandsFrom(input: {
  configDirectory: string;
  /** The `HOME` that the agent gets. */
  home: string;
  credentialsDirectory: string | undefined;
  code: CodeHelperSettings | undefined;
}): { workDirectory: string; secretDirectories: string[] } | undefined {
  const { configDirectory, home, credentialsDirectory, code } = input;
  if (!credentialsDirectory) return undefined;
  const workDirectory = join(dirname(configDirectory), 'work');
  if (!statSync(workDirectory, { throwIfNoEntry: false })?.isDirectory()) {
    console.warn(`The folder ${workDirectory} does not exist, so the agent has no commands.`);
    return undefined;
  }
  // The folder above holds the credentials of every service of this Linux user.
  const secretDirectories = [resolve(credentialsDirectory, '..'), '/etc/gengar'];
  if (code !== undefined) {
    secretDirectories.push(
      resolve(code.copiesDirectory),
      dirname(resolve(code.socketPath)),
      '/etc/gengar-code',
      // The sessions of every chat, with the code that the agent read in them.
      join(configDirectory, 'projects'),
      // The agent's program logs each code call here, and of a failed one the whole text.
      join(home, '.cache', 'claude-cli-nodejs'),
    );
  }
  return { workDirectory, secretDirectories };
}
