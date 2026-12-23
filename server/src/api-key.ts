import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readApiKey(environment: Record<string, string | undefined>): string | undefined {
  const directory = environment.CREDENTIALS_DIRECTORY;
  if (!directory) return undefined;
  try {
    const apiKey = readFileSync(join(directory, 'api-key'), 'utf8').trim();
    return apiKey === '' ? undefined : apiKey;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') return undefined;
    throw new Error(`The API key file could not be read (${code})`);
  }
}

export function whyAgentCannotSend(input: {
  apiKey: string | undefined;
  configDirectory: string;
}): string | undefined {
  if (input.apiKey === undefined) return 'The agent has no API key, so it cannot reply';
  // Replies are billed to the API key. With a login in its folder the agent could use that instead.
  const loginFile = join(input.configDirectory, '.credentials.json');
  if (lstatSync(loginFile, { throwIfNoEntry: false })) {
    return "The agent's config folder holds a subscription login, so it will not reply";
  }
  return undefined;
}

export function whyAgentCannotStart(
  environment: Record<string, string | undefined>,
): string | undefined {
  // The Agent SDK reads these from the server's own environment, not from the one the agent gets.
  const name = ['DEBUG_CLAUDE_AGENT_SDK', 'DEBUG', 'DEBUG_SDK'].find((name) => environment[name]);
  if (name === undefined) return undefined;
  return `${name} must not be set, because the Agent SDK would write a debug log`;
}
