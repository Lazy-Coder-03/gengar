import { inspect } from 'node:util';
import { Client, Pool } from 'pg';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { createPushKey } from './push-key.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

// The number of a private key has 32 bytes, which are 43 characters.
const TEXT_LIKE_A_KEY = /[\w-]{43}/;

let pool: Pool;
let secondPool: Pool;
let dropSchema: () => Promise<void>;
let logs: ReturnType<typeof vi.spyOn>[];

beforeEach(async () => {
  logs = (['log', 'info', 'warn', 'error'] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  secondPool = new Pool({ connectionString: url, options: pool.options.options });
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url === undefined) return;
  await secondPool.end();
  await dropSchema();
});

databaseTest('two servers make one key', async () => {
  const servers = [createPushKey({ pool }), createPushKey({ pool: secondPool })];
  // Lets every read find no key, and lets none store one before all of them are about to.
  const holder = new Client({ connectionString: url, options: pool.options.options });
  await holder.connect();
  onTestFinished(() => holder.end());
  await holder.query('begin');
  await holder.query('lock table push_settings in share mode');

  const reads = Array.from({ length: 20 }, (_, index) => servers[index % 2]?.read());
  await vi.waitFor(async () => {
    const waiting = await holder.query(
      "select from pg_locks where relation = 'push_settings'::regclass and not granted",
    );
    expect(waiting.rowCount).toBe(20);
  }, 4_000);
  await holder.query('commit');
  const keys = await Promise.all(reads);

  const { rows } = await pool.query('select public_key, hide_words from push_settings');
  expect(rows).toEqual([{ public_key: keys[0]?.publicKey, hide_words: false }]);
  expect(new Set(keys.map((key) => key?.publicKey)).size).toBe(1);
  expect(new Set(keys.map((key) => key?.privateKey.export({ format: 'jwk' }).d)).size).toBe(1);
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

databaseTest(
  'the key is a pair of the curve P-256, with the public one as a browser takes it',
  async () => {
    const { privateKey, publicKey } = await createPushKey({ pool }).read();
    const { crv, x = '', y = '' } = privateKey.export({ format: 'jwk' });
    expect(crv).toBe('P-256');
    const point = [Buffer.of(4), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')];
    expect(publicKey).toBe(Buffer.concat(point).toString('base64url'));
  },
);

databaseTest('a later start reads the same key and leaves the settings alone', async () => {
  const first = await createPushKey({ pool }).read();
  await pool.query('update push_settings set hide_words = true');
  const later = await createPushKey({ pool: secondPool }).read();
  expect(later.publicKey).toBe(first.publicKey);
  expect(later.privateKey.equals(first.privateKey)).toBe(true);
  const { rows } = await pool.query('select hide_words from push_settings');
  expect(rows).toEqual([{ hide_words: true }]);
});

databaseTest('an error names no key', async () => {
  await pool.query('alter table push_settings add check (length(private_key) < 43)');
  const invented = 'a'.repeat(43);
  const ownError = await pool
    .query('insert into push_settings (private_key, public_key) values ($1, $1)', [invented])
    .catch((error: unknown) => error);
  // Postgres itself quotes the whole row that it refuses.
  expect(inspect(ownError)).toContain(invented);

  const error = await createPushKey({ pool })
    .read()
    .catch((error: unknown) => error);
  expect(error).toEqual(new Error('The push key could not be read or made (23514)'));
  expect(inspect(error, { showHidden: true, depth: null })).not.toMatch(TEXT_LIKE_A_KEY);
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

databaseTest('a stored key that is none is refused and not repeated', async () => {
  const invented = 'b'.repeat(43);
  await pool.query('insert into push_settings (private_key, public_key) values ($1, $1)', [
    invented,
  ]);
  const error = await createPushKey({ pool })
    .read()
    .catch((error: unknown) => error);
  expect(String(error)).toContain('The push key could not be read or made');
  expect(inspect(error, { showHidden: true, depth: null })).not.toContain(invented);
});

databaseTest('a printed key does not show the private one', async () => {
  const key = await createPushKey({ pool }).read();
  const { d = '' } = key.privateKey.export({ format: 'jwk' });
  expect(d).toMatch(TEXT_LIKE_A_KEY);
  expect(inspect(key, { showHidden: true, depth: null })).not.toContain(d);
  expect(JSON.stringify(key)).not.toContain(d);
});
