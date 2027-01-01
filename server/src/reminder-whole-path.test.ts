import { randomUUID } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import { pushModeFrom } from './config.ts';
import { applyMigrations } from './migrate.ts';
import { createPushDevices } from './push-devices.ts';
import { createPushKey } from './push-key.ts';
import { createPushSender } from './push-sender.ts';
import { createReminderSchedule } from './reminder-schedule.ts';
import { createReminders } from './reminders.ts';
import type { Replies } from './replies.ts';
import { addChatRoutes } from './routes.ts';
import { createStandInDevice, createStandInPushService } from './stand-in-push-service.ts';
import type { Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const ORIGIN = 'http://127.0.0.1:4310';
const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}:00+05:30`);

/** What the test opened, closed in the opposite order. */
const closings: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closings.splice(0).reverse()) await close();
});

/** The parts of the reminders in the order of `main.ts`. Nothing here holds or calls a model. */
async function startServer(databaseUrl: string, pushService: string, now: () => Date) {
  const pushMode = pushModeFrom(pushService, 'development');
  const { pool, drop } = await createTestSchema(databaseUrl);
  closings.push(drop);
  const reminders = createReminders({ pool, now });
  const pushDevices = createPushDevices({ pool, mode: pushMode, now });
  const app = buildApp({ mode: 'development' });
  const noModel = () => Promise.reject(new Error('A reminder asks no model'));
  addChatRoutes(app, {
    store: {} as Store,
    replies: { start: noModel, stopAll: async () => {} } as unknown as Replies,
    credit: { read: noModel, whyUsedUp: noModel },
    explanations: { explain: noModel, stopAll: async () => {} },
    sessionFiles: { removeLeft: async () => {} },
    whyAgentCannotSend: () => 'The agent has no key',
    reminders,
    pushDevices,
  });
  await applyMigrations(pool);
  const key = await createPushKey({ pool }).read();
  const schedule = createReminderSchedule({
    pool,
    now,
    devices: pushDevices,
    sender: createPushSender({ key, publicAddress: ORIGIN, mode: pushMode, now }),
    publicAddress: ORIGIN,
  });
  closings.push(async () => {
    await app.close();
    await schedule.stop();
  });
  return { app, schedule };
}

databaseTest('sent with no model', async () => {
  let clock = kolkata('2026-12-31T18:04');
  const service = await createStandInPushService();
  closings.push(service.close);
  const { app, schedule } = await startServer(url as string, service.url, () => clock);
  const headers = { origin: 'http://localhost' };

  const device = createStandInDevice();
  const keys = { p256dh: device.p256dh, auth: device.auth };
  const turnedOn = await app.inject({
    method: 'PUT',
    url: '/api/push/device',
    headers,
    payload: { endpoint: `${service.url}/phone`, keys },
  });
  expect(turnedOn.statusCode).toBe(204);
  const made = await app.inject({
    method: 'POST',
    url: '/api/reminders',
    headers,
    payload: {
      createId: randomUUID(),
      words: 'Call the electrician',
      day: '2027-01-01',
      time: '09:00',
      repeat: 'none',
    },
  });
  const { id } = made.json().reminder;

  clock = kolkata('2027-01-01T09:00');
  schedule.start();
  await vi.waitFor(async () => {
    const { reminders } = (await app.inject('/api/reminders')).json();
    expect(reminders).toMatchObject([{ id, state: 'due', isLate: false, sendResult: 'sent' }]);
  }, 4_000);
  const notifications = service.requests.map(({ body }) => JSON.parse(device.open(body)));
  expect(notifications).toMatchObject([
    {
      notification: {
        title: 'Due Fri 1 Jan 2027, 09:00',
        body: 'Call the electrician',
        navigate: `${ORIGIN}/reminders/${id}`,
      },
    },
  ]);
});
