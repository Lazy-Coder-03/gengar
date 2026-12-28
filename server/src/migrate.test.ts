import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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
  expect(await applyMigrations(pool)).toEqual([
    '0001_messages.sql',
    '0002_chat_session.sql',
    '0003_tool_call_text.sql',
    '0004_clear_marker.sql',
    '0005_context_use.sql',
    '0006_files.sql',
    '0007_titles.sql',
    '0008_facts.sql',
    '0009_commands.sql',
    '0010_call_index.sql',
    '0011_explanations.sql',
    '0012_archive_and_delete.sql',
    '0013_code_was_read.sql',
    '0014_memories.sql',
    '0015_other_text.sql',
  ]);
  const tables = await tableNames();
  expect(tables).toEqual([
    'allowed_commands',
    'chat_sessions',
    'chats',
    'commands',
    'explanations',
    'facts',
    'files',
    'memories',
    'memory_events',
    'memory_links',
    'memory_sources',
    'messages',
    'reply_events',
    'schema_migrations',
    'session_memories',
    'side_calls',
    'tool_calls',
  ]);
  const recorded = await recordedMigrations();
  expect(recorded).toHaveLength(15);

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

  expect(await applyMigrations(pool)).toEqual([
    '0002_chat_session.sql',
    '0003_tool_call_text.sql',
    '0004_clear_marker.sql',
    '0005_context_use.sql',
    '0006_files.sql',
    '0007_titles.sql',
    '0008_facts.sql',
    '0009_commands.sql',
    '0010_call_index.sql',
    '0011_explanations.sql',
    '0012_archive_and_delete.sql',
    '0013_code_was_read.sql',
    '0014_memories.sql',
    '0015_other_text.sql',
  ]);
  const chats = await pool.query('select * from chats');
  expect(chats.rows).toEqual([
    {
      id: '1',
      created_at: expect.any(Date),
      session_id: null,
      archived_at: null,
      has_read_code: false,
      has_other_text: true,
      title: null,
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

databaseTest('new columns are added to tool calls that already exist', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  for (const name of ['0001_messages.sql', '0002_chat_session.sql']) {
    await copyFile(join(migrations, name), join(directory, name));
  }
  await applyMigrations(pool, directory);
  await pool.query('insert into chats default values');
  await pool.query(
    "insert into messages (chat_id, role, status) values (1, 'assistant', 'running')",
  );
  await pool.query(
    `insert into tool_calls (reply_id, parent_tool_call_id, name, input, result, status, finished_at)
     values (1, null, 'Bash', '{"command": "ls"}', 'one.txt', 'done', now()),
       (1, 1, 'Read', '["a.txt"]', null, 'running', null)`,
  );
  const before = await pool.query('select * from tool_calls order by id');
  expect(before.rows).toHaveLength(2);

  expect(await applyMigrations(pool)).toEqual([
    '0003_tool_call_text.sql',
    '0004_clear_marker.sql',
    '0005_context_use.sql',
    '0006_files.sql',
    '0007_titles.sql',
    '0008_facts.sql',
    '0009_commands.sql',
    '0010_call_index.sql',
    '0011_explanations.sql',
    '0012_archive_and_delete.sql',
    '0013_code_was_read.sql',
    '0014_memories.sql',
    '0015_other_text.sql',
  ]);
  const after = await pool.query('select * from tool_calls order by id');
  const added = { text_position: 0, call_id: null };
  expect(after.rows).toEqual(before.rows.map((row) => ({ ...row, ...added })));

  await pool.query("update tool_calls set status = 'taken_back'");
  const unknown = pool.query("update tool_calls set status = 'unknown'");
  await expect(unknown).rejects.toThrow('tool_calls_status_check');
});

databaseTest('a command that already waits is kept, and a new one can wait for code', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0013');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await pool.query('insert into chats default values');
  await pool.query("insert into messages (chat_id, role, status) values (1, 'assistant', 'done')");
  const addCommand = (waitsBecause: string) =>
    pool.query(
      `insert into commands
         (chat_id, reply_id, call_id, input, command, is_sudo, waits_because, status)
       values (1, 1, 'call-1', '{"command": "ls"}', 'ls', false, $1, 'waiting')`,
      [waitsBecause],
    );
  await addCommand('asked_by_agent');
  const before = await pool.query('select * from commands');
  await expect(addCommand('code_was_read')).rejects.toThrow('commands_waits_because_check');

  expect(await applyMigrations(pool)).toEqual([
    '0013_code_was_read.sql',
    '0014_memories.sql',
    '0015_other_text.sql',
  ]);
  const after = await pool.query('select * from commands');
  expect(after.rows).toEqual(before.rows.map((row) => ({ ...row, chat_had_read_code: false })));
  expect((await pool.query('select has_read_code from chats')).rows).toEqual([
    { has_read_code: false },
  ]);
  await addCommand('code_was_read');
  await expect(addCommand('unknown')).rejects.toThrow('commands_waits_because_check');
});

databaseTest('the tables of the memory start empty and change no row that exists', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0014');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await pool.query("insert into chats (title) values ('Garden')");
  await pool.query("insert into messages (chat_id, role, text) values (1, 'user', 'Hello')");
  await pool.query("insert into facts (text) values ('Has a small garden')");
  const storedRows = async () => ({
    chats: (await pool.query('select * from chats')).rows,
    messages: (await pool.query('select * from messages')).rows,
    facts: (await pool.query('select * from facts')).rows,
  });
  const before = await storedRows();
  expect(before.facts).toHaveLength(1);

  await copyFile(join(migrations, '0014_memories.sql'), join(directory, '0014_memories.sql'));
  expect(await applyMigrations(pool, directory)).toEqual(['0014_memories.sql']);
  expect(await storedRows()).toEqual(before);
  expect((await pool.query('select * from memories')).rows).toEqual([]);
});

databaseTest('a chat that exists may hold other text, and a new one holds none', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0015');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await pool.query('insert into chats default values');
  await pool.query('insert into chats default values');

  expect(await applyMigrations(pool)).toEqual(['0015_other_text.sql']);
  await pool.query('insert into chats default values');
  const chats = await pool.query('select has_other_text from chats order by id');
  expect(chats.rows.map((row) => row.has_other_text)).toEqual([true, true, false]);
  const unknown = pool.query('update chats set has_other_text = null');
  await expect(unknown).rejects.toThrow('has_other_text');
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

databaseTest('a migration waits for none in another schema', async () => {
  await pool.query('create table gate (id int)');
  await writeFile(join(directory, '0001_gate.sql'), 'insert into gate values (1);');
  const closedGate = await pool.connect();
  const other = await createTestSchema(url as string);
  try {
    await closedGate.query('begin');
    await closedGate.query('lock table gate');
    const waiting = applyMigrations(pool, directory);
    const isAtGate = "select from pg_locks where relation = 'gate'::regclass and not granted";
    await expect.poll(async () => (await pool.query(isAtGate)).rowCount).toBe(1);
    // The other one runs in full while this one still stands at the gate.
    const tooLate = sleep(3000, 'it waited');
    const applied = await Promise.race([applyMigrations(other.pool), tooLate]);
    expect(applied).toContain('0001_messages.sql');
    await closedGate.query('commit');
    await expect(waiting).resolves.toEqual(['0001_gate.sql']);
  } finally {
    closedGate.release(true);
    await other.drop();
  }
});
