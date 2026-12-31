import { expect, test } from 'vitest';
import { isPushEndpoint, type PushMode } from './push-endpoint.ts';

const ACCESS: PushMode = { name: 'access' };
const PUSH_SERVICE = 'http://127.0.0.1:4999';
const DEVELOPMENT: PushMode = { name: 'development', pushService: PUSH_SERVICE };

const REAL_ENDPOINTS = [
  'https://fcm.googleapis.com/fcm/send/invented:device-1',
  'https://updates.push.services.mozilla.com/wpush/v2/invented',
  'https://web.push.apple.com/invented',
  'https://wns2-par02p.notify.windows.com/w/?token=invented%2b1',
];

test.each(REAL_ENDPOINTS)('%s passes', (url) => {
  expect(isPushEndpoint(url, ACCESS)).toBe(true);
});

test.each([
  ['a longer name', 'https://fcm.googleapis.com.example/x'],
  ['a name that ends like an allowed one', 'https://xfcm.googleapis.com/x'],
  ['a name below an allowed one', 'https://a.fcm.googleapis.com/x'],
  ['another service of the same maker', 'https://storage.googleapis.com/x'],
  ['the end of the Windows hosts alone', 'https://notify.windows.com/x'],
  ['a name that only ends like the Windows hosts', 'https://xnotify.windows.com/x'],
  ['a longer name than the Windows hosts', 'https://a.notify.windows.com.example/x'],
  ['a dot at the end', 'https://fcm.googleapis.com./x'],
  ['an allowed host in the path', 'https://push.example/fcm.googleapis.com'],
  ['an IPv4 address', 'https://192.0.2.1/x'],
  ['this machine by address', 'https://127.0.0.1/x'],
  ['an IPv6 address', 'https://[::1]/x'],
  ['this machine by name', 'https://localhost/x'],
  ['no TLS', 'http://fcm.googleapis.com/x'],
  ['another scheme', 'ftp://fcm.googleapis.com/x'],
  ['a name', 'https://name@fcm.googleapis.com/x'],
  ['a password', 'https://:password@fcm.googleapis.com/x'],
  ['an allowed host as the name', 'https://fcm.googleapis.com@push.example/x'],
  ['a port', 'https://fcm.googleapis.com:8443/x'],
  ['the usual port, written out', 'https://fcm.googleapis.com:443/x'],
  ['a line break', 'https://fcm.googleapis.com/x\n'],
  ['a backslash', 'https:\\\\fcm.googleapis.com/x'],
  ['no address', 'fcm.googleapis.com'],
  ['nothing', ''],
  ['the push service of development mode', `${PUSH_SERVICE}/x`],
])('%s is refused', (_name, url) => {
  expect(isPushEndpoint(url, ACCESS)).toBe(false);
});

test('an endpoint has at most 1,000 characters', () => {
  const start = 'https://web.push.apple.com/';
  const longest = start + 'a'.repeat(1_000 - start.length);
  expect(isPushEndpoint(longest, ACCESS)).toBe(true);
  expect(isPushEndpoint(`${longest}a`, ACCESS)).toBe(false);
});

test.each(REAL_ENDPOINTS)('%s is refused in development mode', (url) => {
  expect(isPushEndpoint(url, DEVELOPMENT)).toBe(false);
  expect(isPushEndpoint(url, { name: 'development', pushService: undefined })).toBe(false);
});

test('in development mode only the set push service passes', () => {
  expect(isPushEndpoint(`${PUSH_SERVICE}/device-1`, DEVELOPMENT)).toBe(true);
  for (const url of [
    'http://127.0.0.1:4998/device-1',
    'http://127.0.0.1:49990/device-1',
    'https://127.0.0.1:4999/device-1',
    `blob:${PUSH_SERVICE}/x`,
    'http://localhost:4999/device-1',
    'http://name@127.0.0.1:4999/device-1',
    'http://:password@127.0.0.1:4999/device-1',
    `${PUSH_SERVICE}/${'a'.repeat(1_000)}`,
  ]) {
    expect(isPushEndpoint(url, DEVELOPMENT)).toBe(false);
  }
  const unset: PushMode = { name: 'development', pushService: undefined };
  expect(isPushEndpoint(`${PUSH_SERVICE}/device-1`, unset)).toBe(false);
});
