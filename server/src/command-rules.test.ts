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
    'sudoedit /etc/hosts',
    'su - postgres',
    'doas ls',
    'pkexec ls',
    'run0 ls',
    'SUDO ls',
    '/usr/bin/sudo ls',
    'echo $(sudo ls)',
    'cd /srv;sudo ls',
    'sh -c"sudo ls"',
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
    'GIT -C reports CLEAN -fd',
    'git 2>/dev/null clean -fd',
    'git>git.log clean -fd',
    'git >|git.log clean -fd',
    'git --no-pager log && git -C reports clean -fd',
    'git &>git.log clean -fd',
    'git < /dev/null clean -fd',
    'git {clean,-fd}',
    '{git,clean,-fd}',
    'sh -c"rm notes.md"',
    'git reset --hard',
    'git reset HEAD~1 --hard',
    'git restore .',
    'git checkout -- .',
    'git checkout HEAD -- notes.md',
    'git checkout .',
    'git stash drop',
    'git stash clear',
    'git branch -D old',
    'GIT RESET --HARD',
    'git -C reports reset --hard',
    'git -C reports restore notes.md',
    'git -C reports checkout -- notes.md',
    'git -C reports checkout .',
    'git -C reports stash drop',
    'git -C reports stash clear',
    'git -C reports branch -D old',
    'git -C reports checkout . & git checkout main',
    'npx rimraf build',
    'rsync -a --del reports/ copies/',
    'tar --remove-files -cf reports.tar reports',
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
    'sh -c"mail someone@example.com"',
  ])('send: %s', (command) => {
    expect(kindOfCommand(command)).toStrictEqual({
      isSudo: false,
      protectedService: null,
      waitsBecause: 'send',
    });
  });

  // The shell drops these quotes and backslashes, and then runs the plain word.
  test.each([
    ['sudo', "s'ud'o ls"],
    ['sudo', 's"ud"o ls'],
    ['sudo', 's\\udo ls'],
    ['sudo', 's\\\nudo ls'],
    ['sudo', "$'sudo' ls"],
    ['sudo', "s$'ud'o ls"],
    ['sudo', 's$"ud"o ls'],
    ['protected_service', 'dock""er ps'],
    ['protected_service', "dock''er ps"],
    ['protected_service', 'dock\\er ps'],
    ['protected_service', 'dock\\\ner ps'],
    ['protected_service', "dock$'er' ps"],
    ['protected_service', 'dock$"er" ps'],
    ['protected_service', 'DOCK""ER ps'],
    ['delete', 'r\\m notes.md'],
    ['delete', '"r"m notes.md'],
    ['delete', "r'm' notes.md"],
    ['delete', 'r\\\nm notes.md'],
    ['delete', 'r\\\nmd\\\nir reports'],
    ['delete', "$'rm' notes.md"],
    ['delete', "r$'m' notes.md"],
    ['delete', 'r$"m" notes.md'],
    ['delete', 'find . -del"ete"'],
    ['delete', 'g"i"t cl\\ean -fd'],
    ['delete', 'g"i"t -C reports cl\\ean -fd'],
    ['send', 'm"ai"l someone@example.com'],
    ['send', "m'ai'l someone@example.com"],
    ['send', 'ma\\il someone@example.com'],
    ['send', 'ma\\\nil someone@example.com'],
    ['send', "ma$'il' someone@example.com"],
    ['send', 'ma$"il" someone@example.com'],
  ])('%s, with a quoted word: %j', (waitsBecause, command) => {
    expect(kindOfCommand(command)).toStrictEqual({
      isSudo: waitsBecause === 'sudo',
      protectedService: waitsBecause === 'protected_service' ? 'docker' : null,
      waitsBecause,
    });
  });

  // A backslash at the end of a comment does not join the next line to it.
  test.each([
    ['sudo', '# old\\\nsudo ls'],
    ['protected_service', '# old\\\ndocker ps'],
    ['sudo', '# old\\\ns\\udo ls'],
    ['protected_service', '# old\\\ndock\\er ps'],
    ['delete', '# old\\\nrm notes.md'],
    ['delete', '# old\\\nr\\m notes.md'],
    ['delete', '# old\\\ngit clean -fd'],
    ['send', '# old\\\nmail someone@example.com'],
    ['send', '# old\\\nma\\il someone@example.com'],
  ])('%s, after a comment: %j', (waitsBecause, command) => {
    expect(kindOfCommand(command).waitsBecause).toBe(waitsBecause);
  });

  test.each([
    ['r\\m notes.md; s"ud"o ls', true, null, 'sudo'],
    ['rm notes.md; dock""er ps', false, 'docker', 'protected_service'],
    ['mail someone@example.com; r\\m notes.md', false, null, 'delete'],
    ['sudo docker rm web | mail someone@example.com', true, 'docker', 'sudo'],
    ['mail someone@example.com; docker rm web', false, 'docker', 'protected_service'],
    ['mail someone@example.com; rm notes.md', false, null, 'delete'],
    ['docker restart n8n', false, 'n8n', 'protected_service'],
    ['docker restart cloudflared', false, 'cloudflared', 'protected_service'],
    ['docker restart tailscale', false, 'tailscale', 'protected_service'],
    ['docker restart whatsapp-connect-mcp', false, 'whatsapp-connect-mcp', 'protected_service'],
    ['docker restart mac-alert-receiver', false, 'mac-alert-receiver', 'protected_service'],
    ['docker restart n"8"n', false, 'n8n', 'protected_service'],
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
    'git -C repo status && npm run clean',
    'git --no-pager log --oneline -5; npm run clean',
    'git --no-pager diff | grep clean',
    'ls .git 2>/dev/null && echo clean',
    'git --no-pager log\nnpm run clean',
    'legit --check && npm run clean',
    'git --no-pager log unclean',
    'cd git-tools && npm run clean',
    'git status > git.log && npm run clean',
    'echo "a new report" > \'my notes.md\'',
    "echo 'r' 'm'",
    'git commit -m "add the \\"summary\\" page"',
    'npm install \\\n  --save-dev vitest',
    'git checkout main',
    'git checkout -b new',
    'git checkout --track origin/new',
    'git checkout .gitignore',
    'git -C . checkout main',
    'git stash',
    'git stash pop',
    'git reset HEAD~1',
    'git branch -d old',
    'git branch -d feature-D',
    'git -C reports branch -d old',
    'ls --delta',
    'ls rimrafs',
    'cp notes.md copy.md',
    'mv notes.md old.md',
  ])('%s', (command) => {
    expect(kindOfCommand(command)).toStrictEqual({
      isSudo: false,
      protectedService: null,
      waitsBecause: null,
    });
  });
});

// Ten times the longest command expected, so a pattern that backtracks goes far over the limit.
test.each([
  'git ',
  'git -',
  'git 2',
  'git',
  ' ',
  '1',
  '-',
  '\\',
  '\\\n',
  '"',
  '$',
  "$'",
  'r',
  'su_',
  'mail_',
  '-delete_',
  'git;',
  'git -;',
  'git clean',
  'git reset ',
  'git -C reset ',
  'git checkout ',
  'git stash ',
  'git branch ',
  '\n',
  '|',
])('a long command of %j is read quickly', (part) => {
  const command = part.repeat(100_000 / part.length);
  const startedAt = performance.now();

  kindOfCommand(command);

  expect(performance.now() - startedAt).toBeLessThan(1_000);
});
