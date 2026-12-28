import { statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** What the agent needs to run commands. Without it the agent has no tool. */
export function commandsFrom(
  configDirectory: string,
  credentialsDirectory: string | undefined,
): { workDirectory: string; secretDirectories: string[] } | undefined {
  if (!credentialsDirectory) return undefined;
  const workDirectory = join(dirname(configDirectory), 'work');
  if (!statSync(workDirectory, { throwIfNoEntry: false })?.isDirectory()) {
    console.warn(`The folder ${workDirectory} does not exist, so the agent has no commands.`);
    return undefined;
  }
  // The folder above holds the credentials of every service of this Linux user.
  const secretDirectories = [resolve(credentialsDirectory, '..'), '/etc/gengar'];
  return { workDirectory, secretDirectories };
}
