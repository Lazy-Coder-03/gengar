import type { SandboxSettings } from '@anthropic-ai/claude-agent-sdk';

/** What a command of the agent may reach. It runs as the user that can read the API key. */
export function sandboxSettings(input: {
  secretDirectories: string[];
  configDirectory: string;
}): SandboxSettings {
  return {
    enabled: true,
    // Without a sandbox a command could read the key, so then it does not run at all.
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: false,
    allowUnsandboxedCommands: false,
    credentials: { envVars: [{ name: 'ANTHROPIC_API_KEY', mode: 'deny' }] },
    filesystem: { denyRead: input.secretDirectories, denyWrite: [input.configDirectory] },
    // A call can name hosts for auto mode to open. This keeps them closed.
    network: { deniedDomains: ['*'] },
  };
}
