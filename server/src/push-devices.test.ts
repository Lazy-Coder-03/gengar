import { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { createPushDevices } from './push-devices.ts';
import { createPushKey } from './push-key.ts';
import { createStandInDevice } from './stand-in-push-service.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2026-12-31T12:34:00Z');
const SERVICE = 'http://127.0.0.1:9';

let pool: Pool;
let dropSchema: () => Promise<void>;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
});

const devicesOn = (database: Pool) =>
  createPushDevices({
    pool: database,
    mode: { name: 'development', pushService: SERVICE },
    now: () => NOW,
  });

function newDevice(name: string) {
  const { p256dh, auth } = createStandInDevice();
  return { endpoint: `${SERVICE}/${name}`, p256dh, auth };
}

databaseTest('devices that are turned on at once never pass the limit', async () => {
  await createPushKey({ pool }).read();
  const otherPool = new Pool({ connectionString: url, options: pool.options.options });
  const holder = await pool.connect();
  try {
    const servers = [devicesOn(pool), devicesOn(otherPool)];
    // Holds all of them until each has its connection, so that they really run at once.
    await holder.query('begin');
    await holder.query('lock table push_settings in access exclusive mode');
    const turns = Array.from({ length: 16 }, (_, index) =>
      servers[index % 2]?.turnOn(newDevice(String(index))),
    );
    await vi.waitFor(async () => {
      const waiting = await holder.query(
        "select from pg_locks where relation = 'push_settings'::regclass and not granted",
      );
      expect(waiting.rowCount).toBe(16);
    }, 4_000);
    await holder.query('commit');
    const refused = (await Promise.all(turns)).filter((refusal) => refusal !== undefined);
    expect(refused).toHaveLength(6);
    expect(await devicesOn(pool).settings()).toMatchObject({ devicesOn: 10 });
  } finally {
    holder.release(true);
    await otherPool.end();
  }
});

databaseTest('without the key pair there are no settings', async () => {
  await expect(devicesOn(pool).settings()).rejects.toThrow('The push key is not stored');
});
