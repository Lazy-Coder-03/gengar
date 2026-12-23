import { expect, test } from 'vitest';
import { loginSettingsFrom } from './login-settings.ts';

const complete = {
  GENGAR_PUBLIC_URL: 'https://gengar.example.com',
  GENGAR_ACCESS_TEAM_URL: 'https://example.cloudflareaccess.com',
  GENGAR_ACCESS_AUDIENCE: 'audience-1',
  GENGAR_ALLOWED_EMAIL: 'Owner@Example.com',
};

test('complete Access settings are read', () => {
  expect(loginSettingsFrom(complete)).toEqual({
    mode: 'access',
    publicOrigin: 'https://gengar.example.com',
    team: 'https://example.cloudflareaccess.com',
    audience: 'audience-1',
    email: 'owner@example.com',
  });
});

test.each(Object.keys(complete))('a missing or empty %s is refused by name', (name) => {
  expect(() => loginSettingsFrom({ ...complete, [name]: undefined })).toThrow(name);
  expect(() => loginSettingsFrom({ ...complete, [name]: ' ' })).toThrow(name);
});

test.each([
  ['GENGAR_PUBLIC_URL', 'http://gengar.example.com'],
  ['GENGAR_PUBLIC_URL', 'https://gengar.example.com/chat'],
  ['GENGAR_PUBLIC_URL', 'gengar.example.com'],
  ['GENGAR_ACCESS_TEAM_URL', 'https://cloudflareaccess.com.example.com'],
  ['GENGAR_ACCESS_TEAM_URL', 'http://example.cloudflareaccess.com'],
])('%s "%s" is refused', (name, value) => {
  expect(() => loginSettingsFrom({ ...complete, [name]: value })).toThrow(name);
});

test('nothing set is refused, not read as development', () => {
  expect(() => loginSettingsFrom({})).toThrow('is not set');
});

test('development mode has to be asked for', () => {
  expect(loginSettingsFrom({ GENGAR_DEV_NO_LOGIN: '1' })).toEqual({ mode: 'development' });
  expect(() => loginSettingsFrom({ GENGAR_DEV_NO_LOGIN: 'yes' })).toThrow('GENGAR_DEV_NO_LOGIN');
});

test('development mode is refused in production', () => {
  const environment = { GENGAR_DEV_NO_LOGIN: '1', NODE_ENV: 'production' };
  expect(() => loginSettingsFrom(environment)).toThrow('production');
});

test.each(Object.entries(complete))('development mode is refused beside %s', (name, value) => {
  expect(() => loginSettingsFrom({ GENGAR_DEV_NO_LOGIN: '1', [name]: value })).toThrow(name);
});
