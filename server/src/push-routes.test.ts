import { inspect } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import { applyMigrations } from './migrate.ts';
import { createPushDevices } from './push-devices.ts';
import type { PushMode } from './push-endpoint.ts';
import { createPushKey } from './push-key.ts';
import type { Replies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStandInDevice } from './stand-in-push-service.ts';
import type { Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2026-12-31T12:34:00Z');
// Nothing listens there, and these routes send nothing.
const SERVICE = 'http://127.0.0.1:9';

const NOT_A_DEVICE =
  'A device must be { endpoint, keys: { p256dh, auth } }: texts, as the browser gave them';
const NOT_AN_ENDPOINT =
  'The body must be { endpoint }: the address of this device, as the browser gave it';
const NOT_A_CHOICE = 'The choice must be { hideWords }: true or false';
const NOT_QUIET_HOURS =
  'Quiet hours must be { from, to }: times of day such as 22:00 and 07:00, or { off: true }';
const SAME_TIMES = 'From and To are the same. Turn quiet hours off instead.';
const NO_SUCH_TIME = 'This time does not exist. A time is written as 09:00.';
const AT_FIRST = { from: '22:00', to: '07:00' };
const WRONG_ADDRESS = 'Not turned on: the address of this device is not one of a push service.';
const WRONG_KEYS = 'Not turned on: the keys of this device are not usable.';
const STOPPED = 'Not turned on: this device was turned off.';
const TOO_MANY = 'Not turned on: 10 devices get notifications already. Turn one off first.';

let pool: Pool;
let dropSchema: () => Promise<void>;
let page: FastifyInstance;
let publicKey: string;
let logs: ReturnType<typeof vi.spyOn>[];
let answers: string[];
/** The addresses and the keys of every device that the test made. */
let secrets: string[];

beforeEach(async () => {
  logs = (['log', 'info', 'warn', 'error'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  answers = [];
  secrets = [];
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  ({ publicKey } = await createPushKey({ pool }).read());
  page = open({ name: 'development', pushService: SERVICE });
});

afterEach(async () => {
  // Every test, whatever it asks, keeps the answers and the log free of what belongs to a device.
  const told = inspect([answers, logs.map((log) => log.mock.calls)], { depth: null });
  for (const secret of secrets) expect(told).not.toContain(secret);
  vi.restoreAllMocks();
  await page?.close();
  if (url === undefined) return;
  await dropSchema();
});

function open(mode: PushMode): FastifyInstance {
  const app = buildApp({ mode: 'development' });
  addChatRoutes(app, {
    store: {} as Store,
    replies: { stopAll: async () => {} } as Replies,
    credit: {
      read: () => Promise.reject(new Error('Not read in this test')),
      whyUsedUp: async () => undefined,
    },
    explanations: {
      explain: () => Promise.reject(new Error('No explanation is asked for here')),
      stopAll: async () => {},
    },
    sessionFiles: { removeLeft: async () => {} },
    whyAgentCannotSend: () => undefined,
    pushDevices: createPushDevices({ pool, mode, now: () => NOW }),
  });
  return app;
}

function newDevice(endpoint: string) {
  const { p256dh, auth } = createStandInDevice();
  secrets.push(endpoint, p256dh, auth);
  return { endpoint, keys: { p256dh, auth } };
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

async function ask(method: Method, path: string, payload?: object) {
  const headers = { origin: 'http://localhost' };
  const answer = await page.inject({ method, url: `/api/push${path}`, headers, payload });
  answers.push(answer.body);
  return { status: answer.statusCode, body: answer.body === '' ? null : answer.json() };
}

const NO_CONTENT = { status: 204, body: null };
const refusal = (status: number, error: string) => ({ status, body: { error } });

const settings = async () => (await ask('GET', '')).body;

async function readRows() {
  const { rows } = await pool.query(
    'select endpoint, p256dh, auth, made_at, stopped_at from push_devices order by id',
  );
  return rows;
}

databaseTest('a device is turned on and off, and counted', async () => {
  expect(await ask('GET', '')).toEqual({
    status: 200,
    body: { publicKey, hideWords: false, devicesOn: 0, quietHours: AT_FIRST },
  });
  const device = newDevice(`${SERVICE}/phone`);
  expect(await ask('PUT', '/device', device)).toEqual(NO_CONTENT);
  const row = { endpoint: device.endpoint, ...device.keys, made_at: NOW, stopped_at: null };
  expect(await readRows()).toEqual([row]);

  const { endpoint } = device;
  const newKeys = { ...newDevice(`${SERVICE}/phone`), endpoint };
  expect(await ask('PUT', '/device', newKeys)).toEqual(NO_CONTENT);
  expect(await readRows()).toEqual([{ ...row, ...newKeys.keys }]);
  await ask('PUT', '/device', newDevice(`${SERVICE}/laptop`));
  await ask('PUT', '/device', newDevice(`${SERVICE}/tablet`));
  expect(await settings()).toMatchObject({ devicesOn: 3 });

  expect(await ask('DELETE', '/device', { endpoint })).toEqual(NO_CONTENT);
  const left = (await readRows()).map((stored) => stored.endpoint);
  expect(left).toEqual([`${SERVICE}/laptop`, `${SERVICE}/tablet`]);
  expect(await settings()).toMatchObject({ devicesOn: 2 });
  // A second press, or one that got no answer before.
  expect(await ask('DELETE', '/device', { endpoint })).toEqual(NO_CONTENT);
});

databaseTest('what a device must be', async () => {
  const good = newDevice(`${SERVICE}/phone`);
  const { endpoint, keys } = good;
  const wrongAddresses = ['', 'no address', 'http://127.0.0.1:8/phone', `${SERVICE}/a b`];
  for (const wrong of wrongAddresses) {
    const answer = await ask('PUT', '/device', { endpoint: wrong, keys });
    expect(answer).toEqual(refusal(400, WRONG_ADDRESS));
  }
  // A point has a 4 in front, and its two numbers fit the curve.
  const noPoint = Buffer.alloc(65, 1);
  noPoint[0] = 4;
  const wrongKeys = [
    { ...keys, p256dh: noPoint.toString('base64url') },
    { ...keys, p256dh: '' },
    { ...keys, auth: Buffer.alloc(15).toString('base64url') },
    { ...keys, auth: Buffer.alloc(17).toString('base64url') },
  ];
  for (const wrong of wrongKeys) {
    const answer = await ask('PUT', '/device', { endpoint, keys: wrong });
    expect(answer).toEqual(refusal(400, WRONG_KEYS));
  }
  const wrongBodies = [
    undefined,
    { endpoint },
    { keys },
    { endpoint, keys: { auth: keys.auth } },
    { endpoint, keys: { p256dh: keys.p256dh } },
    { endpoint: 1, keys },
    { endpoint, keys: { ...keys, auth: 1 } },
    { endpoint, keys: { ...keys, p256dh: 1 } },
    { ...good, more: true },
    { endpoint, keys: { ...keys, more: true } },
  ];
  for (const wrong of wrongBodies) {
    expect(await ask('PUT', '/device', wrong)).toEqual(refusal(400, NOT_A_DEVICE));
  }
  expect(await readRows()).toEqual([]);
});

databaseTest('what a device must be: with a login only real push services count', async () => {
  await page.close();
  page = open({ name: 'access' });
  const local = newDevice(`${SERVICE}/phone`);
  expect(await ask('PUT', '/device', local)).toEqual(refusal(400, WRONG_ADDRESS));
  const real = newDevice('https://updates.push.services.mozilla.com/invented');
  expect(await ask('PUT', '/device', real)).toEqual(NO_CONTENT);
});

databaseTest('the other bodies of the push routes', async () => {
  const wrongEndpoints = [
    undefined,
    {},
    { endpoint: 1 },
    { endpoint: 'a\0' },
    { endpoint: 'a', b: 1 },
  ];
  for (const wrong of wrongEndpoints) {
    expect(await ask('DELETE', '/device', wrong)).toEqual(refusal(400, NOT_AN_ENDPOINT));
  }
  // Without an address it turns off all, and a wrong one must not.
  await ask('PUT', '/device', newDevice(`${SERVICE}/phone`));
  for (const wrong of [undefined, [], ...wrongEndpoints.slice(2), { endpoint: null }, { b: 1 }]) {
    expect(await ask('POST', '/others-off', wrong)).toEqual(refusal(400, NOT_AN_ENDPOINT));
  }
  expect(await settings()).toMatchObject({ devicesOn: 1 });
  for (const wrong of [undefined, {}, { hideWords: 'yes' }, { hideWords: true, b: 1 }]) {
    expect(await ask('PUT', '/hide-words', wrong)).toEqual(refusal(400, NOT_A_CHOICE));
  }
  expect(await settings()).toMatchObject({ hideWords: false });
});

databaseTest('a stopped device does not put itself back', async () => {
  const phone = newDevice(`${SERVICE}/phone`);
  const laptop = newDevice(`${SERVICE}/laptop`);
  await ask('PUT', '/device', phone);
  await ask('PUT', '/device', laptop);
  await ask('POST', '/others-off', { endpoint: laptop.endpoint });
  const rows = await readRows();
  const { keys } = newDevice(phone.endpoint);
  expect(await ask('PUT', '/device', { ...phone, keys })).toEqual(refusal(409, STOPPED));
  // Nor by way of a delete, after which its address would be a new one.
  expect(await ask('DELETE', '/device', { endpoint: phone.endpoint })).toEqual(NO_CONTENT);
  expect(await ask('PUT', '/device', phone)).toEqual(refusal(409, STOPPED));
  expect(await readRows()).toEqual(rows);
  expect(await settings()).toMatchObject({ devicesOn: 1 });
});

databaseTest('the others off', async () => {
  const devices = ['phone', 'laptop', 'tablet'].map((name) => newDevice(`${SERVICE}/${name}`));
  for (const device of devices) await ask('PUT', '/device', device);
  const earlier = new Date(NOW.getTime() - 60_000);
  await pool.query('update push_devices set stopped_at = $1 where endpoint = $2', [
    earlier,
    `${SERVICE}/tablet`,
  ]);
  const { endpoint } = devices[0] ?? newDevice('');
  expect(await ask('POST', '/others-off', { endpoint })).toEqual(NO_CONTENT);
  expect((await readRows()).map((row) => row.stopped_at)).toEqual([null, NOW, earlier]);
  expect(await settings()).toMatchObject({ devicesOn: 1 });
});

databaseTest('all off, from a browser that is no device', async () => {
  const devices = ['phone', 'laptop', 'tablet'].map((name) => newDevice(`${SERVICE}/${name}`));
  for (const device of devices) await ask('PUT', '/device', device);
  const earlier = new Date(NOW.getTime() - 60_000);
  await pool.query('update push_devices set stopped_at = $1 where endpoint = $2', [
    earlier,
    `${SERVICE}/tablet`,
  ]);
  expect(await ask('POST', '/others-off', {})).toEqual(NO_CONTENT);
  expect((await readRows()).map((row) => row.stopped_at)).toEqual([NOW, NOW, earlier]);
  expect(await settings()).toMatchObject({ devicesOn: 0 });
  // None turns itself on again at its next visit.
  expect(await ask('PUT', '/device', devices[0])).toEqual(refusal(409, STOPPED));
});

databaseTest('an eleventh device is refused until one is off', async () => {
  const devices = Array.from({ length: 11 }, (_, index) => newDevice(`${SERVICE}/${index}`));
  const last = devices.pop();
  for (const device of devices) expect(await ask('PUT', '/device', device)).toEqual(NO_CONTENT);
  expect(await ask('PUT', '/device', last)).toEqual(refusal(409, TOO_MANY));
  expect(await settings()).toMatchObject({ devicesOn: 10 });
  // One that is on already is no eleventh.
  expect(await ask('PUT', '/device', devices[0])).toEqual(NO_CONTENT);
  await pool.query('update push_devices set stopped_at = $1 where endpoint = $2', [
    NOW,
    devices[0]?.endpoint,
  ]);
  expect(await ask('PUT', '/device', last)).toEqual(NO_CONTENT);
});

databaseTest('the words are hidden for all devices or for none', async () => {
  for (const hideWords of [true, false]) {
    expect(await ask('PUT', '/hide-words', { hideWords })).toEqual(NO_CONTENT);
    expect(await settings()).toEqual({
      publicKey,
      hideWords,
      devicesOn: 0,
      quietHours: AT_FIRST,
    });
  }
});

databaseTest('quiet hours are set and turned off', async () => {
  expect(await settings()).toMatchObject({ quietHours: AT_FIRST });
  const noon = { from: '12:30', to: '14:05' };
  for (const quietHours of [noon, { from: '23:59', to: '00:00' }]) {
    expect(await ask('PUT', '/quiet-hours', quietHours)).toEqual(NO_CONTENT);
    expect(await settings()).toMatchObject({ quietHours });
  }
  // A second press, or one that got no answer before.
  for (let press = 0; press < 2; press += 1) {
    expect(await ask('PUT', '/quiet-hours', { off: true })).toEqual(NO_CONTENT);
    expect(await settings()).toMatchObject({ quietHours: null, hideWords: false });
  }
  expect(await ask('PUT', '/quiet-hours', noon)).toEqual(NO_CONTENT);
  expect(await settings()).toMatchObject({ quietHours: noon });
});

databaseTest('quiet hours that are refused change nothing', async () => {
  const same = { from: '07:00', to: '07:00' };
  expect(await ask('PUT', '/quiet-hours', same)).toEqual(refusal(400, SAME_TIMES));
  const wrongBodies = [
    undefined,
    {},
    { from: '22:00' },
    { to: '07:00' },
    { off: false },
    { off: 'true' },
    { off: true, from: '22:00', to: '07:00' },
    { from: '22:00', to: '07:00', zone: 'UTC' },
    { from: 22, to: 7 },
    { from: null, to: null },
  ];
  for (const wrong of wrongBodies) {
    expect(await ask('PUT', '/quiet-hours', wrong)).toEqual(refusal(400, NOT_QUIET_HOURS));
  }
  // An emptied field of the page gives an empty text.
  for (const wrong of ['', '24:00', '22:60', '7:00', '22:00:30', '22:00\n']) {
    for (const quietHours of [
      { from: wrong, to: '07:00' },
      { from: '22:00', to: wrong },
    ]) {
      expect(await ask('PUT', '/quiet-hours', quietHours)).toEqual(refusal(400, NO_SUCH_TIME));
    }
  }
  expect(await settings()).toMatchObject({ quietHours: AT_FIRST });
});

databaseTest("a write of the push routes needs the page's Origin", async () => {
  const { endpoint, keys } = newDevice(`${SERVICE}/phone`);
  const writes = [
    { method: 'PUT', path: '/device', payload: { endpoint, keys } },
    { method: 'DELETE', path: '/device', payload: { endpoint } },
    { method: 'POST', path: '/others-off', payload: { endpoint } },
    { method: 'PUT', path: '/hide-words', payload: { hideWords: true } },
    { method: 'PUT', path: '/quiet-hours', payload: { off: true } },
  ] as const;
  const otherPages: Record<string, string>[] = [{}, { origin: 'https://other.example.com' }];
  for (const headers of otherPages) {
    for (const { method, path, payload } of writes) {
      const answer = await page.inject({ method, url: `/api/push${path}`, headers, payload });
      expect(answer.statusCode).toBe(403);
    }
  }
  expect(await readRows()).toEqual([]);
  expect(await settings()).toMatchObject({ hideWords: false, quietHours: AT_FIRST });
});

databaseTest('a failure of the database names no device', async () => {
  await pool.query("alter table push_devices add check (endpoint not like '%phone')");
  const answer = await ask('PUT', '/device', newDevice(`${SERVICE}/phone`));
  expect(answer).toEqual(refusal(500, 'Something went wrong on the server'));
  expect(logs.flatMap((log) => log.mock.calls)).toEqual([['A chat request failed (23514)']]);
});
