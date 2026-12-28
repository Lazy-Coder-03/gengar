import { statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { CodeHelperSettings } from './config.ts';

/**
 * What the agent needs to run commands. Without it the agent has no tool. `code` has no default, so
 * that no caller turns the code tools on and leaves their folders open to commands.
 */
export function commandsFrom(
  configDirectory: string,
  credentialsDirectory: string | undefined,
  code: CodeHelperSettings | undefined,
): { workDirectory: string; secretDirectories: string[] } | undefined {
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
    );
  }
  return { workDirectory, secretDirectories };
}
