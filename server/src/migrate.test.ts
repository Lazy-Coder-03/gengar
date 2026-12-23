import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { applyMigrations } from './migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

let pool: Pool;
let dropSchema: () => Promise<void>;
let directory: string;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  directory = await mkdtemp(join(tmpdir(), 'migrations-'));
});

afterEach(async () => {
  if (url === undefined) return;
  await dropSchema();
  await rm(directory, { recursive: true });
});

async function tableNames(): Promise<string[]> {
  const { rows } = await pool.query(
    'select table_name from information_schema.tables where table_schema = current_schema() order by table_name',
  );
  return rows.map((row) => row.table_name);
}

async function recordedMigrations() {
  const { rows } = await pool.query('select name, applied_at from schema_migrations order by name');
  return rows;
}

databaseTest('migrations apply once on an empty database', async () => {
  expect(await tableNames()).toEqual([]);
  expect(await applyMigrations(pool)).toEqual(['0001_messages.sql', '0002_chat_session.sql']);
  const tables = await tableNames();
  expect(tables).toEqual(['chats', 'messages', 'reply_events', 'schema_migrations', 'tool_calls']);
  const recorded = await recordedMigrations();
  expect(recorded).toHaveLength(2);

  expect(await applyMigrations(pool)).toEqual([]);
  expect(await tableNames()).toEqual(tables);
  expect(await recordedMigrations()).toEqual(recorded);
});

databaseTest('the session columns are added to chats that already exist', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  await copyFile(join(migrations, '0001_messages.sql'), join(directory, '0001_messages.sql'));
  await applyMigrations(pool, directory);
  await pool.query('insert into chats default values');
  await pool.query("insert into messages (chat_id, role, text) values (1, 'user', 'Hello')");

  expect(await applyMigrations(pool)).toEqual(['0002_chat_session.sql']);
  const chats = await pool.query('select * from chats');
  expect(chats.rows).toEqual([
    {
      id: '1',
      created_at: expect.any(Date),
      session_id: null,
      input_tokens: '0',
      output_tokens: '0',
      cache_read_tokens: '0',
      cache_write_tokens: '0',
      cost_usd: '0',
    },
  ]);
  const messages = await pool.query('select text, error, send_id from messages');
  expect(messages.rows).toEqual([{ text: 'Hello', error: null, send_id: null }]);
});

databaseTest('a failing migration leaves nothing behind', async () => {
  // Written in reverse, and the second file needs the first, so only name order works.
  await writeFile(
    join(directory, '0002_second.sql'),
    'create table second (id integer references first); insert into missing values (1);',
  );
  await writeFile(
    join(directory, '0001_first.sql'),
    'create table first (id integer primary key);',
  );
  await writeFile(join(directory, 'notes.md'), 'Not a migration.');

  await expect(applyMigrations(pool, directory)).rejects.toThrow('missing');
  expect(await tableNames()).toEqual(['first', 'schema_migrations']);
  expect(await recordedMigrations()).toMatchObject([{ name: '0001_first.sql' }]);

  await writeFile(
    join(directory, '0002_second.sql'),
    'create table second (id integer references first);',
  );
  expect(await applyMigrations(pool, directory)).toEqual(['0002_second.sql']);
});

databaseTest('a migration whose record cannot be written is undone', async () => {
  await writeFile(join(directory, '0001_first.sql'), 'create table first (id integer);');
  await applyMigrations(pool, directory);
  await pool.query("alter table schema_migrations add check (name <> '0002_second.sql')");
  await writeFile(join(directory, '0002_second.sql'), 'create table second (id integer);');

  await expect(applyMigrations(pool, directory)).rejects.toThrow('schema_migrations');
  expect(await tableNames()).toEqual(['first', 'schema_migrations']);
});

databaseTest('two starts at once apply each migration once', async () => {
  // The pause keeps the first call busy while the second one starts.
  await writeFile(
    join(directory, '0001_first.sql'),
    'create table first (id integer); select pg_sleep(0.3);',
  );
  await writeFile(join(directory, '0002_second.sql'), 'create table second (id integer);');

  const applied = await Promise.all([
    applyMigrations(pool, directory),
    applyMigrations(pool, directory),
  ]);
  expect(applied.flat().sort()).toEqual(['0001_first.sql', '0002_second.sql']);
  expect(await recordedMigrations()).toHaveLength(2);
});
