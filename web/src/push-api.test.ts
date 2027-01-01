import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPushApi } from './push-api.ts';

const fetchAnswer = vi.fn<typeof fetch>();
const api = createPushApi();
const device = { endpoint: 'https://push.example/1', keys: { p256dh: 'key', auth: 'auth' } };

beforeEach(() => {
  fetchAnswer.mockReset();
  vi.stubGlobal('fetch', fetchAnswer);
});
afterEach(() => void vi.unstubAllGlobals());

test('the settings are read as the server gives them', async () => {
  const settings = { publicKey: 'BAEC', hideWords: true, devicesOn: 2 };
  fetchAnswer.mockResolvedValue(Response.json(settings));
  expect(await api.readPush()).toEqual({ ok: true, value: settings });
  expect(fetchAnswer.mock.lastCall?.[0]).toBe('/api/push');
});

test.each([
  {},
  { publicKey: 7, hideWords: true, devicesOn: 2 },
  { publicKey: 'BAEC', hideWords: 'no', devicesOn: 2 },
  { publicKey: 'BAEC', hideWords: true, devicesOn: '2' },
])('settings of another shape are no answer: %j', async (body) => {
  fetchAnswer.mockResolvedValue(Response.json(body));
  expect(await api.readPush()).toMatchObject({ ok: false });
});

test.each([
  ['PUT', '/api/push/device', device, () => api.turnOnDevice(device)],
  [
    'DELETE',
    '/api/push/device',
    { endpoint: device.endpoint },
    () => api.turnOffDevice(device.endpoint),
  ],
  [
    'POST',
    '/api/push/others-off',
    { endpoint: device.endpoint },
    () => api.turnOffOthers(device.endpoint),
  ],
  ['POST', '/api/push/others-off', {}, () => api.turnOffAll()],
  ['PUT', '/api/push/hide-words', { hideWords: true }, () => api.setHideWords(true)],
])('%s %s takes the press', async (method, address, body, send) => {
  fetchAnswer.mockResolvedValue(new Response(null, { status: 204 }));
  expect(await send()).toEqual({ ok: true, value: undefined });
  const [asked, request] = fetchAnswer.mock.lastCall ?? [];
  expect([request?.method, asked]).toEqual([method, address]);
  expect(JSON.parse(String(request?.body))).toEqual(body);
  // The page of something in front of the server.
  fetchAnswer.mockResolvedValue(new Response('<html>'));
  expect(await send()).toMatchObject({ ok: false });
});
