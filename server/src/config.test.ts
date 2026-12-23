import { expect, test } from 'vitest';
import { configDirectoryFrom, databaseUrlFrom, portFrom } from './config.ts';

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
