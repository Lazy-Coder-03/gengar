import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createDatabasePool } from './database.ts';
import { applyMigrations } from './migrate.ts';
import { createStore } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const limits = { connectMilliseconds: 1_000, queryMilliseconds: 200 };

let schemaUrl: string;
let dropSchema: () => Promise<void>;
const cleanups: (() => unknown)[] = [];

beforeEach(async () => {
  if (url === undefined) return;
  const schema = await createTestSchema(url);
  dropSchema = schema.drop;
  await applyMigrations(schema.pool);
  const { rows } = await schema.pool.query('select current_schema() as name');
  const withSchema = new URL(url);
  withSchema.searchParams.set('options', `-c search_path=${rows[0].name}`);
  schemaUrl = withSchema.href;
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanUp of cleanups.splice(0).reverse()) await cleanUp();
  if (url !== undefined) await dropSchema();
});

// Stands between a pool and the database. Once told to hang it passes nothing on and closes nothing.
async function openHangingDatabase() {
  const target = new URL(schemaUrl);
  const sockets: Socket[] = [];
  let isHanging = false;
  let connectionCount = 0;
  const server = createServer({ allowHalfOpen: true }, (client) => {
    connectionCount += 1;
    const database = connect(Number(target.port), target.hostname);
    sockets.push(client, database);
    for (const [from, to] of [
      [client, database],
      [database, client],
    ] as const) {
      from.on('data', (bytes) => isHanging || to.write(bytes));
      from.on('error', () => {});
      from.on('close', () => isHanging || to.destroy());
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const address = new URL(schemaUrl);
  address.port = String((server.address() as AddressInfo).port);
  return {
    url: address.href,
    hang: (value: boolean) => {
      isHanging = value;
    },
    countConnections: () => connectionCount,
  };
}

function openPool(databaseUrl: string): Pool {
  const pool = createDatabasePool(databaseUrl, limits);
  cleanups.push(() => void pool.end());
  return pool;
}

databaseTest(
  'a save on a database that hangs fails, and the next has a new connection',
  async () => {
    const database = await openHangingDatabase();
    const store = createStore(openPool(database.url));
    const chatId = await store.createChat();
    const message = { chatId, text: 'Hello', sendId: 'send-1', model: 'sonnet', effort: 'medium' };
    const { replyId } = await store.startReply(message);
    expect(database.countConnections()).toBe(1);

    database.hang(true);
    await expect(store.appendReplyText(replyId, 'Lost')).rejects.toThrow('timeout');
    await expect(store.appendReplyText(replyId, 'Lost')).rejects.toThrow('timeout');

    database.hang(false);
    await store.appendReplyText(replyId, 'Saved');
    expect(database.countConnections()).toBe(3);
    expect((await store.readChat(chatId))?.at(-1)?.text).toBe('Saved');
  },
);

databaseTest('a hang in the middle of a transaction closes its connection', async () => {
  const database = await openHangingDatabase();
  const pool = openPool(database.url);
  const store = createStore(pool);
  const chatId = await store.createChat();
  const message = { chatId, text: 'Hello', sendId: 'send-1', model: 'sonnet', effort: 'medium' };
  const { replyId } = await store.startReply(message);
  const client = await pool.connect();
  const query = client.query.bind(client) as (...input: unknown[]) => Promise<unknown>;
  let queryCount = 0;
  vi.spyOn(client, 'query').mockImplementation(((...input: unknown[]) => {
    queryCount += 1;
    if (queryCount === 2) database.hang(true);
    return query(...input);
  }) as typeof client.query);
  client.release();

  await expect(store.appendReplyText(replyId, 'Lost')).rejects.toThrow('timeout');
  expect(queryCount).toBe(2);
  expect(pool.totalCount).toBe(0);
  database.hang(false);
  expect((await store.readChat(chatId))?.at(-1)?.text).toBe('');
});

databaseTest('a query without a limit may take longer', async () => {
  const pool = createDatabasePool(schemaUrl, { ...limits, queryMilliseconds: 0 });
  cleanups.push(() => pool.end());
  await expect(pool.query('select pg_sleep(0.4)')).resolves.toBeDefined();
  await expect(openPool(schemaUrl).query('select pg_sleep(0.4)')).rejects.toThrow('timeout');
});

databaseTest('a process ends while its idle connection hangs', async () => {
  const database = await openHangingDatabase();
  const module = JSON.stringify(join(import.meta.dirname, 'database.ts'));
  const script = `
    const { createDatabasePool } = await import(${module});
    const pool = createDatabasePool(process.env.TEST_URL);
    await pool.query('select 1');
    process.stdin.once('data', () => { pool.end(); process.stdin.destroy(); });
    console.log('ready');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { PATH: process.env.PATH, TEST_URL: database.url },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  cleanups.push(() => child.exitCode ?? child.kill('SIGKILL'));
  await once(child.stdout, 'data');
  database.hang(true);
  child.stdin.write('end\n');
  const [status] = await once(child, 'exit', { signal: AbortSignal.timeout(3_000) });
  expect(status).toBe(0);
});
