import { expect, test } from 'vitest';
import { sandboxSettings } from './sandbox.ts';

test('a command runs only in the sandbox, without the key, the secret folders or a network', () => {
  const settings = sandboxSettings({
    secretDirectories: ['/run/credentials', '/etc/gengar'],
    configDirectory: '/var/lib/gengar/claude',
  });

  expect(settings).toStrictEqual({
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: false,
    allowUnsandboxedCommands: false,
    credentials: { envVars: [{ name: 'ANTHROPIC_API_KEY', mode: 'deny' }] },
    filesystem: {
      denyRead: ['/run/credentials', '/etc/gengar'],
      denyWrite: ['/var/lib/gengar/claude'],
    },
    network: { deniedDomains: ['*'] },
  });
});
