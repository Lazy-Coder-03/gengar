import { describe, expect, test } from 'vitest';
import { kindOfCommand } from './command-rules.ts';

// Every command here is only read as text. No test runs one.

describe('commands that wait', () => {
  test.each([
    ['cloudflared', 'systemctl restart cloudflared'],
    ['cloudflared', 'cat /etc/cloudflared/config.yml'],
    ['cloudflared', 'SYSTEMCTL RESTART CLOUDFLARED'],
    ['tailscale', 'systemctl restart tailscale'],
    ['tailscale', 'ls /var/lib/tailscale/files'],
    ['tailscale', 'SYSTEMCTL RESTART TAILSCALE'],
    ['n8n', 'systemctl restart n8n'],
    ['n8n', 'ls /srv/n8n/workflows'],
    ['n8n', 'SYSTEMCTL RESTART N8N'],
    ['docker', 'systemctl restart docker'],
    ['docker', 'cat /etc/docker/daemon.json'],
    ['docker', 'SYSTEMCTL RESTART DOCKER'],
    ['whatsapp-connect-mcp', 'systemctl restart whatsapp-connect-mcp'],
    ['whatsapp-connect-mcp', 'ls /srv/whatsapp-connect-mcp/logs'],
    ['whatsapp-connect-mcp', 'SYSTEMCTL RESTART WHATSAPP-CONNECT-MCP'],
    ['mac-alert-receiver', 'systemctl restart mac-alert-receiver'],
    ['mac-alert-receiver', 'ls /srv/mac-alert-receiver/logs'],
    ['mac-alert-receiver', 'SYSTEMCTL RESTART MAC-ALERT-RECEIVER'],
    ['tailscale', 'systemctl restart tailscaled'],
  ])('protected service %s: %s', (protectedService, command) => {
    expect(kindOfCommand(command)).toStrictEqual({
      isSudo: false,
      protectedService,
      waitsBecause: 'protected_service',
    });
  });

  test.each([
    'sudo apt update',
    'su - postgres',
    'doas ls',
    'pkexec ls',
    'run0 ls',
    'SUDO ls',
    '/usr/bin/sudo ls',
    'echo $(sudo ls)',
    'cd /srv;sudo ls',
  ])('sudo: %s', (command) => {
    expect(kindOfCommand(command)).toStrictEqual({
      isSudo: true,
      protectedService: null,
      waitsBecause: 'sudo',
    });
  });

  test.each([
    'rm notes.md',
    'rm -rf build',
    'rmdir reports',
    'unlink notes.md',
    'shred notes.md',
    'truncate -s 0 app.log',
    'RM notes.md',
    '/bin/rm notes.md',
    '\\rm notes.md',
    '"rm" notes.md',
    'rm;',
    'cd reports&&rm notes.md',
    'echo $(rm notes.md)',
    'echo `rm notes.md`',
    'cd reports\nrm notes.md',
    'ls|rm notes.md',
    'ls | xargs rm',
    'rm$IFS"notes.md"',
    'find . -name "*.log" -delete',
    'find . -DELETE',
    'find . -delete;ls',
    'git clean -fd',
    'GIT CLEAN -fd',
    'git   clean -fd',
    'git \\\n  clean -fd',
    '"git" clean -fd',
    'echo $(git clean)',
    'git -C reports clean -fd',
    'git -C "my reports" clean -fd',
    '"git" -c clean.requireForce=false clean',
    'git --git-dir=reports/.git clean',
  ])('delete: %s', (command) => {
    expect(kindOfCommand(command)).toStrictEqual({
      isSudo: false,
      protectedService: null,
      waitsBecause: 'delete',
    });
  });

  test.each([
    'mail -s report someone@example.com',
    'mailx someone@example.com',
    'sendmail someone@example.com',
    'msmtp someone@example.com',
    'mutt -s report someone@example.com',
    'MAIL someone@example.com',
    '/usr/sbin/sendmail someone@example.com',
    'cat report.txt|mail someone@example.com',
  ])('send: %s', (command) => {
    expect(kindOfCommand(command)).toStrictEqual({
      isSudo: false,
      protectedService: null,
      waitsBecause: 'send',
    });
  });

  test.each([
    ['sudo docker rm web | mail someone@example.com', true, 'docker', 'sudo'],
    ['mail someone@example.com; docker rm web', false, 'docker', 'protected_service'],
    ['mail someone@example.com; rm notes.md', false, null, 'delete'],
    ['docker restart n8n', false, 'n8n', 'protected_service'],
  ])('the first reason of several: %s', (command, isSudo, protectedService, waitsBecause) => {
    expect(kindOfCommand(command)).toStrictEqual({ isSudo, protectedService, waitsBecause });
  });
});

describe('commands that do not wait', () => {
  test.each([
    '',
    'git status',
    'df -h',
    'tail -n 50 app.log',
    'npm install',
    'echo text > notes.md',
    'mkdir reports',
    'npm run format',
    'npm run confirm',
    'ls visudo',
    'cat summary.txt',
    'cat email.txt',
    'cat sum.txt results.txt pseudocode.txt',
    'ls rmdirs unlinked shredded truncated',
    'ls mailbox mailxs sendmails mutter',
    'ls doasx pkexecs run01',
    'grep undelete notes.md',
    'ls old-deleted',
    'npm run clean',
    'git commit -m "clean up"',
    'git cleanup',
    'git -C reports cleanup',
    'legit clean',
    'npm run clean && git --no-pager log',
  ])('%s', (command) => {
    expect(kindOfCommand(command)).toStrictEqual({
      isSudo: false,
      protectedService: null,
      waitsBecause: null,
    });
  });
});

// Ten times the longest command expected, so a pattern that backtracks goes far over the limit.
test.each(['git ', 'git -', 'git', ' ', '-', '\\', 'r', 'su_', 'mail_', '-delete_'])(
  'a long command of %j is read quickly',
  (part) => {
    const command = part.repeat(100_000 / part.length);
    const startedAt = performance.now();

    kindOfCommand(command);

    expect(performance.now() - startedAt).toBeLessThan(1_000);
  },
);
