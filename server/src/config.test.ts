import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  configDirectoryFrom,
  creditSettingsFrom,
  databaseUrlFrom,
  portFrom,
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

test.each([
  ['GENGAR_DEV_REPLY_PAUSE_MILLISECONDS', '600'],
  ['GENGAR_DEV_REPLY_STEPS', '1'],
])('the server does not start with a pause outside development mode (%s set)', (name, value) => {
  const environment = {
    PATH: process.env.PATH,
    GENGAR_PUBLIC_URL: 'https://gengar.example.com',
    GENGAR_ACCESS_TEAM_URL: 'https://example.cloudflareaccess.com',
    GENGAR_ACCESS_AUDIENCE: 'audience-1',
    GENGAR_ALLOWED_EMAIL: 'owner@example.com',
    [name]: value,
  };
  const started = spawnSync(process.execPath, [join(import.meta.dirname, 'main.ts')], {
    env: environment,
    encoding: 'utf8',
  });
  expect(started.status).toBe(1);
  expect(started.stderr).toContain(name);
});
