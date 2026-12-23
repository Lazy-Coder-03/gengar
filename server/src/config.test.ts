import { expect, test } from 'vitest';
import { portFrom } from './config.ts';

test('the port has a default', () => {
  expect(portFrom(undefined)).toBe(4310);
});

test('a set port is used', () => {
  expect(portFrom('5001')).toBe(5001);
});

test.each(['', 'abc', '0', '70000', '80.5'])('port "%s" is refused', (value) => {
  expect(() => portFrom(value)).toThrow('GENGAR_PORT');
});
