import { expect, test, vi } from 'vitest';
import { testDatabaseUrlFrom } from './test-database.ts';

test('a missing test database fails on CI and is skipped elsewhere', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const url = 'postgres://gengar@127.0.0.1:55432/gengar_test';
  expect(testDatabaseUrlFrom({ TEST_DATABASE_URL: url })).toBe(url);
  expect(testDatabaseUrlFrom({ TEST_DATABASE_URL: url, CI: 'true' })).toBe(url);
  expect(() => testDatabaseUrlFrom({ CI: 'true' })).toThrow('TEST_DATABASE_URL');
  expect(warn).not.toHaveBeenCalled();

  expect(testDatabaseUrlFrom({})).toBeUndefined();
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/npm run db:start.*TEST_DATABASE_URL/),
  );
  warn.mockRestore();
});
