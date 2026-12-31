import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import {
  codeFrom,
  configDirectoryFrom,
  creditSettingsFrom,
  databaseUrlFrom,
  lastBackupPathFrom,
  meaningSocketFrom,
  portFrom,
  pushModeFrom,
  replyPauseMillisecondsFrom,
  replyStepsFrom,
} from './config.ts';

test('the port has a default', () => {
  expect(portFrom(undefined)).toBe(4310);
});

test('a set port is used', () => {
  expect(portFrom('5001')).toBe(5001);
});

test.each(['', 'abc', '0', '70000', '80.5'])('port "%s" is refused', (value) => {
  expect(() => portFrom(value)).toThrow('GENGAR_PORT');
});

test('a set database URL is used', () => {
  const url = 'postgres://gengar@127.0.0.1:55432/gengar';
  expect(databaseUrlFrom(url)).toBe(url);
});

test.each([undefined, ''])('database URL "%s" is refused', (value) => {
  expect(() => databaseUrlFrom(value)).toThrow(
    'GENGAR_DATABASE_URL must be set to a Postgres connection URL',
  );
});

// Without its scheme, pg takes the value for a file path and prints all of it in its error.
test('a database URL without its scheme is refused and not repeated', () => {
  const refuse = () => databaseUrlFrom('//gengar@database.example/gengar');
  expect(refuse).toThrow('GENGAR_DATABASE_URL');
  expect(refuse).not.toThrow('database.example');
});

test('an absolute config folder is used', () => {
  expect(configDirectoryFrom('/srv/gengar/agent')).toBe('/srv/gengar/agent');
});

test.each([undefined, '', 'agent', './agent'])('config folder "%s" is refused', (value) => {
  expect(() => configDirectoryFrom(value)).toThrow(
    'GENGAR_CONFIG_DIRECTORY must be set to an absolute folder path',
  );
});

const CODE_SOCKET = '/run/gengar-code/helper.sock';
const COPIES = '/var/lib/gengar-code-copies';

test('without GENGAR_CODE_SOCKET the agent reads no code', () => {
  expect(codeFrom({})).toBeUndefined();
  expect(codeFrom({ GENGAR_CODE_COPIES_DIRECTORY: COPIES })).toBeUndefined();
});

test('the socket and the copies folder of the code helper are used', () => {
  const environment = { GENGAR_CODE_SOCKET: CODE_SOCKET, GENGAR_CODE_COPIES_DIRECTORY: COPIES };
  expect(codeFrom(environment)).toStrictEqual({ socketPath: CODE_SOCKET, copiesDirectory: COPIES });
});

test.each(['', 'helper.sock', './helper.sock'])('code socket "%s" is refused', (value) => {
  const environment = { GENGAR_CODE_SOCKET: value, GENGAR_CODE_COPIES_DIRECTORY: COPIES };
  expect(() => codeFrom(environment)).toThrow('GENGAR_CODE_SOCKET must be an absolute path');
});

test.each([undefined, '', 'copies', './copies'])('copies folder "%s" is refused', (value) => {
  const environment = { GENGAR_CODE_SOCKET: CODE_SOCKET, GENGAR_CODE_COPIES_DIRECTORY: value };
  expect(() => codeFrom(environment)).toThrow(
    'GENGAR_CODE_COPIES_DIRECTORY must be set to an absolute folder path',
  );
});

test('without GENGAR_MEANING_SOCKET there is no meaning model', () => {
  expect(meaningSocketFrom(undefined)).toBeUndefined();
});

test('the socket of the meaning model is used', () => {
  const socketPath = '/run/gengar-meaning/model.sock';
  expect(meaningSocketFrom(socketPath)).toBe(socketPath);
});

test.each(['', 'model.sock', './model.sock'])('meaning socket "%s" is refused', (value) => {
  expect(() => meaningSocketFrom(value)).toThrow(
    'GENGAR_MEANING_SOCKET must be an absolute path or not set',
  );
});

test('the file of the last backup can be left out', () => {
  expect(lastBackupPathFrom(undefined)).toBeUndefined();
  expect(lastBackupPathFrom('/var/lib/backups/last-good')).toBe('/var/lib/backups/last-good');
});

test.each(['', 'last-good', './last-good'])('the backup file "%s" is refused', (value) => {
  expect(() => lastBackupPathFrom(value)).toThrow(
    'GENGAR_LAST_BACKUP_FILE must be an absolute path or not set',
  );
});

test('the credit has a default size and first day', () => {
  expect(creditSettingsFrom({})).toEqual({ sizeUsd: 200, cycleDay: 1 });
  const set = { GENGAR_CREDIT_USD: '49.5', GENGAR_CREDIT_CYCLE_DAY: '28' };
  expect(creditSettingsFrom(set)).toEqual({ sizeUsd: 49.5, cycleDay: 28 });
});

test.each([
  ['GENGAR_CREDIT_USD', ''],
  ['GENGAR_CREDIT_USD', '-5'],
  ['GENGAR_CREDIT_USD', '$200'],
  ['GENGAR_CREDIT_CYCLE_DAY', ''],
  ['GENGAR_CREDIT_CYCLE_DAY', '0'],
  ['GENGAR_CREDIT_CYCLE_DAY', '29'],
  ['GENGAR_CREDIT_CYCLE_DAY', '1.5'],
])('%s "%s" is refused', (name, value) => {
  expect(() => creditSettingsFrom({ [name]: value })).toThrow(name);
});

test('without a set pause replies come at once', () => {
  expect(replyPauseMillisecondsFrom(undefined, 'development')).toBe(0);
  expect(replyPauseMillisecondsFrom(undefined, 'access')).toBe(0);
});

test.each([
  ['0', 0],
  ['600', 600],
  ['10000', 10_000],
])('a set pause of %s is used in development mode', (value, milliseconds) => {
  expect(replyPauseMillisecondsFrom(value, 'development')).toBe(milliseconds);
});

test.each(['', ' ', 'abc', '-1', '1.5', '1e3', ' 600', '600ms', '10001'])(
  'pause "%s" is refused',
  (value) => {
    expect(() => replyPauseMillisecondsFrom(value, 'development')).toThrow(
      `GENGAR_DEV_REPLY_PAUSE_MILLISECONDS must be a whole number from 0 to 10000, got "${value}"`,
    );
  },
);

test.each(['600', '0', '', 'abc'])('pause "%s" is refused outside development mode', (value) => {
  expect(() => replyPauseMillisecondsFrom(value, 'access')).toThrow(
    'GENGAR_DEV_REPLY_PAUSE_MILLISECONDS cannot be used outside development mode',
  );
});

test('without GENGAR_DEV_REPLY_STEPS the reply has no tool calls', () => {
  expect(replyStepsFrom(undefined, 'development')).toBe(false);
  expect(replyStepsFrom(undefined, 'access')).toBe(false);
});

test('GENGAR_DEV_REPLY_STEPS=1 gives the reply tool calls in development mode', () => {
  expect(replyStepsFrom('1', 'development')).toBe(true);
});

test.each([
  ['', 'development'],
  ['0', 'development'],
  ['1', 'access'],
] as const)('GENGAR_DEV_REPLY_STEPS "%s" is refused in %s mode', (value, mode) => {
  expect(() => replyStepsFrom(value, mode)).toThrow('GENGAR_DEV_REPLY_STEPS');
});

test('without GENGAR_DEV_PUSH_SERVICE development mode has no push service', () => {
  expect(pushModeFrom(undefined, 'development')).toStrictEqual({
    name: 'development',
    pushService: undefined,
  });
  expect(pushModeFrom(undefined, 'access')).toStrictEqual({ name: 'access' });
});

test.each(['http://127.0.0.1:4999', 'http://127.0.0.1:65535'])(
  'the push service %s is used in development mode',
  (value) => {
    expect(pushModeFrom(value, 'development')).toStrictEqual({
      name: 'development',
      pushService: value,
    });
  },
);

test.each([
  '',
  'http://127.0.0.1',
  'http://127.0.0.1:0',
  'http://127.0.0.1:80',
  'http://127.0.0.1:04999',
  'http://127.0.0.1:65536',
  'http://127.0.0.1:4999/',
  'http://127.0.0.1:4999/path',
  'http://name@127.0.0.1:4999',
  'https://127.0.0.1:4999',
  'http://localhost:4999',
  'http://192.0.2.1:4999',
  'http://127.0.0.1.example:4999',
  'https://fcm.googleapis.com',
])('push service "%s" is refused', (value) => {
  expect(() => pushModeFrom(value, 'development')).toThrow(
    `GENGAR_DEV_PUSH_SERVICE must be http://127.0.0.1:<port> or not set, got "${value}"`,
  );
});

test.each(['http://127.0.0.1:4999', ''])(
  'push service "%s" is refused outside development mode',
  (value) => {
    expect(() => pushModeFrom(value, 'access')).toThrow(
      'GENGAR_DEV_PUSH_SERVICE cannot be used outside development mode',
    );
  },
);

/** Starts the server outside development mode. Without a database URL each start ends by itself. */
function startServer(settings: Record<string, string>) {
  return spawnSync(process.execPath, [join(import.meta.dirname, 'main.ts')], {
    env: {
      PATH: process.env.PATH,
      GENGAR_PUBLIC_URL: 'https://gengar.example.com',
      GENGAR_ACCESS_TEAM_URL: 'https://example.cloudflareaccess.com',
      GENGAR_ACCESS_AUDIENCE: 'audience-1',
      GENGAR_ALLOWED_EMAIL: 'owner@example.com',
      ...settings,
    },
    encoding: 'utf8',
  });
}

test.each([
  ['GENGAR_DEV_REPLY_PAUSE_MILLISECONDS', '600'],
  ['GENGAR_DEV_REPLY_STEPS', '1'],
])('the server does not start with a pause outside development mode (%s set)', (name, value) => {
  const started = startServer({ [name]: value });
  expect(started.status).toBe(1);
  expect(started.stderr).toContain(name);
});

test('the server does not start with a meaning socket that is no absolute path', () => {
  const started = startServer({ GENGAR_MEANING_SOCKET: 'model.sock' });
  expect(started.status).toBe(1);
  expect(started.stderr).toContain('GENGAR_MEANING_SOCKET must be an absolute path');
});

const NO_COMMANDS = 'the agent has no commands, so it reads no code';

test('with the code settings and no commands the start warns', () => {
  const home = mkdtempSync(join(tmpdir(), 'config-'));
  onTestFinished(() => rmSync(home, { recursive: true }));
  const settings = { HOME: home, GENGAR_CONFIG_DIRECTORY: join(home, 'claude') };
  const codeSettings = { GENGAR_CODE_SOCKET: CODE_SOCKET, GENGAR_CODE_COPIES_DIRECTORY: COPIES };

  const started = startServer({ ...settings, ...codeSettings });
  expect(started.stderr).toContain(NO_COMMANDS);
  // The start goes on to the next setting, which is missing here.
  expect(started.stderr).toContain('GENGAR_DATABASE_URL must be set');

  expect(startServer(settings).stderr).not.toContain(NO_COMMANDS);

  const refused = startServer({ ...settings, GENGAR_CODE_SOCKET: CODE_SOCKET });
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain('GENGAR_CODE_COPIES_DIRECTORY');
  expect(refused.stderr).not.toContain('GENGAR_DATABASE_URL');
}, 30_000);
