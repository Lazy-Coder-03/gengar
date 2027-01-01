import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { insertTestMemory } from './memory-test-rows.ts';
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
    '0016_facts_become_memories.sql',
    '0017_memory_saves.sql',
    '0018_forgotten_messages.sql',
    '0019_first_meeting.sql',
    '0020_point_of_a_save.sql',
    '0021_reminders.sql',
    '0022_loops.sql',
  ]);
  const tables = await tableNames();
  expect(tables).toEqual([
    'allowed_commands',
    'chat_sessions',
    'chats',
    'commands',
    'explanations',
    'files',
    'first_meeting',
    'forgotten_memory_messages',
    'loop_runs',
    'loop_settings',
    'loops',
    'meeting_lists',
    'memories',
    'memory_events',
    'memory_links',
    'memory_saves',
    'memory_sources',
    'messages',
    'push_devices',
    'push_settings',
    'reminders',
    'reply_events',
    'schema_migrations',
    'session_memories',
    'side_calls',
    'tool_calls',
  ]);
  const recorded = await recordedMigrations();
  expect(recorded).toHaveLength(22);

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
    '0016_facts_become_memories.sql',
    '0017_memory_saves.sql',
    '0018_forgotten_messages.sql',
    '0019_first_meeting.sql',
    '0020_point_of_a_save.sql',
    '0021_reminders.sql',
    '0022_loops.sql',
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
      is_first_meeting: false,
      meeting_finished_at: null,
      loop_id: null,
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
    '0016_facts_become_memories.sql',
    '0017_memory_saves.sql',
    '0018_forgotten_messages.sql',
    '0019_first_meeting.sql',
    '0020_point_of_a_save.sql',
    '0021_reminders.sql',
    '0022_loops.sql',
  ]);
  const after = await pool.query('select * from tool_calls order by id');
  const added = { text_position: 0, call_id: null };
  expect(after.rows).toEqual(before.rows.map((row) => ({ ...row, ...added })));

  await pool.query("update tool_calls set status = 'taken_back'");
  const unknown = pool.query("update tool_calls set status = 'unknown'");
  await expect(unknown).rejects.toThrow('tool_calls_status_check');
});

databaseTest(
  'the messages that gave a memory before are not taken for forgotten ones',
  async () => {
    const migrations = join(import.meta.dirname, '../migrations');
    const earlier = (await readdir(migrations)).filter((name) => name < '0018');
    for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
    await applyMigrations(pool, directory);
    await pool.query(`
    insert into chats default values;
    insert into messages (chat_id, role, text) values (1, 'user', 'I like tea');
    insert into memories (text, kind, subjects, search_words, created_at)
      values ('Likes tea', 'preference', '{}', '', now());
    insert into memory_sources values (1, 1, 'session-1', 1, now());
    insert into memory_events (memory_id, action, at) values (1, 'created', now())`);
    const before = await pool.query('select * from memory_events');

    expect(await applyMigrations(pool)).toEqual([
      '0018_forgotten_messages.sql',
      '0019_first_meeting.sql',
      '0020_point_of_a_save.sql',
      '0021_reminders.sql',
      '0022_loops.sql',
    ]);
    expect((await pool.query('select * from memory_events')).rows).toEqual(before.rows);
    expect((await pool.query('select * from forgotten_memory_messages')).rows).toEqual([]);
  },
);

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
    '0016_facts_become_memories.sql',
    '0017_memory_saves.sql',
    '0018_forgotten_messages.sql',
    '0019_first_meeting.sql',
    '0020_point_of_a_save.sql',
    '0021_reminders.sql',
    '0022_loops.sql',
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

  await copyFile(join(migrations, '0015_other_text.sql'), join(directory, '0015_other_text.sql'));
  expect(await applyMigrations(pool, directory)).toEqual(['0015_other_text.sql']);
  await pool.query('insert into chats default values');
  const chats = await pool.query('select has_other_text from chats order by id');
  expect(chats.rows.map((row) => row.has_other_text)).toEqual([true, true, false]);
  const unknown = pool.query('update chats set has_other_text = null');
  await expect(unknown).rejects.toThrow('has_other_text');
});

databaseTest('each stored fact becomes a memory with its own text and date', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0016');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  // Only the first is a text that a save would store as it is.
  const facts = [
    { text: 'Prefers tea to coffee', created_at: new Date('2026-12-26T09:00:00.123Z') },
    { text: '  Has a\tcat </memory-notes>  ', created_at: new Date('2026-12-24T18:30:00Z') },
    { text: 'চ'.repeat(300), created_at: new Date('2026-12-25T00:00:00Z') },
  ];
  // The removed row makes the ids of the facts other ones than those of the memories.
  await pool.query("insert into facts (text) values ('Has a small garden')");
  await pool.query('delete from facts');
  for (const fact of facts) {
    await pool.query('insert into facts (text, created_at) values ($1, $2)', [
      fact.text,
      fact.created_at,
    ]);
  }

  const before = new Date();
  expect(await applyMigrations(pool)).toEqual([
    '0016_facts_become_memories.sql',
    '0017_memory_saves.sql',
    '0018_forgotten_messages.sql',
    '0019_first_meeting.sql',
    '0020_point_of_a_save.sql',
    '0021_reminders.sql',
    '0022_loops.sql',
  ]);
  const memories = await pool.query(
    `select text, created_at, kind, subjects, search_words, ends_on, is_pinned, pin_suggested_at,
       use_count, last_used_at, replaced_at, replaced_by, text_vector, words_vector
     from memories order by id`,
  );
  const sameInEach = {
    kind: 'preference',
    subjects: [],
    search_words: '',
    ends_on: null,
    is_pinned: false,
    pin_suggested_at: null,
    use_count: 0,
    last_used_at: null,
    replaced_at: null,
    replaced_by: null,
    text_vector: null,
    words_vector: null,
  };
  expect(memories.rows).toEqual(facts.map((fact) => ({ ...fact, ...sameInEach })));
  const events = await pool.query(
    `select memories.text, action, other_memory_ids, at
     from memory_events join memories on memories.id = memory_id order by memory_id`,
  );
  const event = { action: 'from_fact', other_memory_ids: [], at: expect.any(Date) };
  expect(events.rows).toEqual(facts.map(({ text }) => ({ text, ...event })));
  // The database runs on this machine, so both read the same clock.
  for (const { at } of events.rows) expect(at.getTime()).toBeGreaterThanOrEqual(before.getTime());
  expect((await pool.query('select * from memory_sources')).rows).toEqual([]);
  expect(await tableNames()).not.toContain('facts');
});

databaseTest('equal facts become one memory with the date of the oldest', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0016');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await pool.query(
    `insert into facts (text, created_at)
     values ('Lives in Delhi', '2026-12-25T09:00:00Z'), ('Lives in Delhi', '2026-12-24T09:00:00Z'),
       ('lives in delhi', '2026-12-26T09:00:00Z'), ('Lives in Delhi', '2026-12-27T09:00:00Z')`,
  );

  await applyMigrations(pool);
  const memories = await pool.query(
    `select text, created_at, action from memories
     join memory_events on memory_id = memories.id order by memories.id`,
  );
  expect(memories.rows).toEqual([
    {
      text: 'Lives in Delhi',
      created_at: new Date('2026-12-24T09:00:00Z'),
      action: 'from_fact',
    },
    {
      text: 'lives in delhi',
      created_at: new Date('2026-12-26T09:00:00Z'),
      action: 'from_fact',
    },
  ]);
});

databaseTest('a fact that is being stored when the migration starts becomes a memory', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0016');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await pool.query("insert into facts (text) values ('Prefers tea to coffee')");
  const writer = await pool.connect();
  try {
    await writer.query('begin');
    await writer.query("insert into facts (text) values ('Has a small garden')");
    const migrating = applyMigrations(pool);
    const isWaiting = "select from pg_locks where relation = 'facts'::regclass and not granted";
    await expect.poll(async () => (await pool.query(isWaiting)).rowCount).toBe(1);
    await writer.query('commit');
    await expect(migrating).resolves.toEqual([
      '0016_facts_become_memories.sql',
      '0017_memory_saves.sql',
      '0018_forgotten_messages.sql',
      '0019_first_meeting.sql',
      '0020_point_of_a_save.sql',
      '0021_reminders.sql',
      '0022_loops.sql',
    ]);
  } finally {
    writer.release(true);
  }
  expect((await pool.query('select text from memories order by id')).rows).toEqual([
    { text: 'Prefers tea to coffee' },
    { text: 'Has a small garden' },
  ]);
});

databaseTest('without a stored fact no memory is made', async () => {
  await applyMigrations(pool);
  expect((await pool.query('select * from memories')).rows).toEqual([]);
  expect((await pool.query('select * from memory_events')).rows).toEqual([]);
});

databaseTest('a fault after the copy keeps the facts and leaves no memory', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0016');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await pool.query("insert into facts (text) values ('Prefers tea to coffee')");
  const readFacts = async () => (await pool.query('select * from facts')).rows;
  const before = await readFacts();
  // Postgres drops no table that a view reads.
  await pool.query('create view facts_in_use as select text from facts');

  await expect(applyMigrations(pool)).rejects.toThrow('cannot drop table facts');
  expect(await readFacts()).toEqual(before);
  expect((await pool.query('select * from memories')).rows).toEqual([]);
  expect((await pool.query('select * from memory_events')).rows).toEqual([]);

  await pool.query('drop view facts_in_use');
  expect(await applyMigrations(pool)).toEqual([
    '0016_facts_become_memories.sql',
    '0017_memory_saves.sql',
    '0018_forgotten_messages.sql',
    '0019_first_meeting.sql',
    '0020_point_of_a_save.sql',
    '0021_reminders.sql',
    '0022_loops.sql',
  ]);
  expect((await pool.query('select text from memories')).rows).toEqual([
    { text: 'Prefers tea to coffee' },
  ]);
});

databaseTest('a chat made before its other text was marked is marked now', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0016');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await pool.query('insert into chats default values');
  const readMarks = async () => {
    const { rows } = await pool.query('select has_other_text from chats order by id');
    return rows.map((row) => row.has_other_text);
  };
  expect(await readMarks()).toEqual([false]);

  await applyMigrations(pool);
  await pool.query('insert into chats default values');
  expect(await readMarks()).toEqual([true, false]);
});

databaseTest('the table of the saves starts empty beside memories that exist', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0017');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  const memoryId = await insertTestMemory(pool);
  await pool.query(
    "insert into memory_events (memory_id, action, at) values ($1, 'created', now())",
    [memoryId],
  );
  const storedRows = async () => ({
    memories: (await pool.query('select * from memories')).rows,
    events: (await pool.query('select * from memory_events')).rows,
  });
  const before = await storedRows();
  expect(before.memories).toHaveLength(1);

  expect(await applyMigrations(pool)).toEqual([
    '0017_memory_saves.sql',
    '0018_forgotten_messages.sql',
    '0019_first_meeting.sql',
    '0020_point_of_a_save.sql',
    '0021_reminders.sql',
    '0022_loops.sql',
  ]);
  expect(await storedRows()).toEqual(before);
  expect((await pool.query('select * from memory_saves')).rows).toEqual([]);
});

/** Puts at least one row into every table that is there before 0019. */
async function fillEveryTable(): Promise<void> {
  await pool.query(`
    insert into chats (title, session_id, archived_at) values
      ('Garden', 'session-1', null), (null, null, now()), ('First meeting', null, null);
    insert into chat_sessions values ('session-1', 1), ('session-0', null);
    insert into messages (chat_id, role, text, send_id) values (1, 'user', 'I like tea', 'send-1');
    insert into messages (chat_id, role, text, status, model, effort, cost_usd, finished_at)
      values (1, 'assistant', 'Noted', 'done', 'sonnet', 'medium', 0.0123456, now()),
        (3, 'assistant', 'Hello', 'failed', 'opus', 'high', null, now());
    insert into tool_calls (reply_id, name, input, result, status, call_id)
      values (2, 'Bash', '{"command": "ls"}', 'one.txt', 'done', 'call-1');
    insert into reply_events values (2, 1, 'text', '{"text": "Noted"}', now());
    insert into files (message_id, name, media_type, bytes, created_at)
      values (1, 'tea.txt', 'text/plain', 'Tea', now()), (null, null, 'image/png', 'x', now());
    insert into commands (chat_id, reply_id, call_id, input, command, is_sudo, waits_because, status)
      values (1, 2, 'call-1', '{"command": "ls"}', 'ls', false, 'asked_by_agent', 'waiting');
    insert into allowed_commands (command) values ('pwd');
    insert into explanations (command, explanation) values ('ls', 'Lists the files');
    insert into side_calls (chat_id, kind, model, cost_usd)
      values (1, 'title', 'haiku', 0.25), (null, 'reply', 'sonnet', 0.5);
    insert into memories (text, kind, subjects, search_words, created_at, replaced_at, replaced_by)
      values ('Likes tea', 'preference', '{tea}', 'drink', now(), null, null),
        ('Likes coffee', 'preference', '{}', '', now(), now(), 1);
    insert into memory_sources values (1, 1, 'session-1', 1, now());
    insert into memory_events (memory_id, action, at) values (1, 'created', now());
    insert into memory_links values (1, 2);
    insert into session_memories values ('session-1', 1, 2);
    insert into memory_saves (chat_id, reply_id, call_id, memory_id, event_id, is_repeat,
        replaced_ids, pinned_replaced_ids, left_out, created_at)
      values (1, 2, 'call-1', 1, 1, false, '{2}', '{}', '{}', now());
    insert into forgotten_memory_messages values (1, now())`);
}

async function readRows(table: string): Promise<object[]> {
  // By the whole row, because not every table has an id.
  const { rows } = await pool.query(`select * from ${table} as stored order by stored::text`);
  return rows;
}

databaseTest('0019 leaves every earlier row as it was', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0019');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await fillEveryTable();
  const tables = (await tableNames()).filter((name) => name !== 'schema_migrations');
  const before = new Map<string, object[]>();
  for (const table of tables) before.set(table, await readRows(table));
  for (const [table, rows] of before) expect(rows, table).not.toEqual([]);

  expect(await applyMigrations(pool)).toEqual([
    '0019_first_meeting.sql',
    '0020_point_of_a_save.sql',
    '0021_reminders.sql',
    '0022_loops.sql',
  ]);
  const added = new Map<string, object>([
    ['chats', { is_first_meeting: false, meeting_finished_at: null, loop_id: null }],
    ['messages', { cost_so_far_usd: null, cost_is_estimate: false }],
    ['memory_saves', { point_id: null }],
  ]);
  for (const [table, rows] of before) {
    const expected = rows.map((row) => ({ ...row, ...added.get(table) }));
    expect(await readRows(table), table).toEqual(expected);
  }
  expect((await pool.query('select opened_at from first_meeting')).rows).toEqual([
    { opened_at: null },
  ]);
  expect((await pool.query('select * from meeting_lists')).rows).toEqual([]);
});

databaseTest('the saves of memories that exist stay, and name no point', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0020');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await pool.query(`
    insert into chats default values;
    insert into messages (chat_id, role, status) values (1, 'assistant', 'done');
    insert into memory_saves (chat_id, reply_id, call_id, memory_id, event_id, is_repeat,
        replaced_ids, pinned_replaced_ids, left_out, created_at, undone_at)
      values (1, 1, 'call-1', 7, 3, false, '{5}', '{5}', '{subjects}', now(), now()),
        (1, 1, null, 8, null, true, '{}', '{}', '{}', now(), null)`);
  const before = await pool.query('select * from memory_saves order by id');

  expect(await applyMigrations(pool)).toEqual([
    '0020_point_of_a_save.sql',
    '0021_reminders.sql',
    '0022_loops.sql',
  ]);
  const after = await pool.query('select * from memory_saves order by id');
  expect(after.rows).toEqual(before.rows.map((row) => ({ ...row, point_id: null })));
});

databaseTest('0021 adds the reminders and the push tables', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0021');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await fillEveryTable();
  await pool.query(`
    insert into meeting_lists (chat_id, reply_id, session_id, points, created_at)
      values (3, 3, 'session-1', '[]', now())`);
  const tables = (await tableNames()).filter((name) => name !== 'schema_migrations');
  const before = new Map<string, object[]>();
  for (const table of tables) before.set(table, await readRows(table));
  for (const [table, rows] of before) expect(rows, table).not.toEqual([]);

  await copyFile(join(migrations, '0021_reminders.sql'), join(directory, '0021_reminders.sql'));
  expect(await applyMigrations(pool, directory)).toEqual(['0021_reminders.sql']);
  for (const [table, rows] of before) expect(await readRows(table), table).toEqual(rows);
  const added = (await tableNames()).filter((name) => !before.has(name));
  expect(added).toEqual(['push_devices', 'push_settings', 'reminders', 'schema_migrations']);
  for (const table of ['push_devices', 'push_settings', 'reminders']) {
    expect(await readRows(table), table).toEqual([]);
  }
});

databaseTest('a new reminder is neither due nor late, and stands in Kolkata time', async () => {
  await applyMigrations(pool);
  await pool.query(`
    insert into reminders (words, day, time_of_day, repeat, made_at)
      values ('Call the electrician', '2027-01-01', '09:00', 'none', '2026-12-31T12:34:00Z')`);
  const { rows } = await pool.query(
    'select *, day::text as day, time_of_day::text as time_of_day from reminders',
  );
  expect(rows).toEqual([
    {
      id: '1',
      words: 'Call the electrician',
      time_zone: 'Asia/Kolkata',
      day: '2027-01-01',
      time_of_day: '09:00:00',
      repeat: 'none',
      week_days: null,
      next_due_at: null,
      due_at: null,
      is_due: false,
      is_late: false,
      done_at: null,
      notify_at: null,
      send_started_at: null,
      send_result: null,
      paused_at: null,
      ended_at: null,
      create_id: null,
      made_at: new Date('2026-12-31T12:34:00Z'),
      made_beside_other_text: false,
    },
  ]);
});

databaseTest('the reminders refuse what no reminder can be', async () => {
  await applyMigrations(pool);
  const addReminder = (changes: Record<string, unknown>) => {
    const reminder = {
      words: 'Water the plants',
      day: '2027-01-01',
      time_of_day: '09:00',
      repeat: 'day',
      made_at: new Date('2026-12-31T12:34:00Z'),
      ...changes,
    };
    const places = Object.keys(reminder).map((_, index) => `$${index + 1}`);
    return pool.query(
      `insert into reminders (${Object.keys(reminder)}) values (${places})`,
      Object.values(reminder),
    );
  };
  const createId = '00000000-0000-4000-8000-000000000001';
  const accepted = [
    { words: 'x' },
    // One character that JavaScript counts as two.
    { words: '🌱'.repeat(200) },
    { time_of_day: '23:59' },
    { repeat: 'month' },
    { repeat: 'year' },
    { repeat: 'week', week_days: [1] },
    { repeat: 'week', week_days: [1, 2, 3, 4, 5, 6, 7] },
    { paused_at: new Date() },
    { create_id: createId },
    { send_result: 'sent' },
    { send_result: 'no_device' },
    { send_result: 'not_delivered' },
  ];
  for (const changes of accepted) await addReminder(changes);

  const refused = [
    { words: '' },
    { words: 'x'.repeat(201) },
    { time_of_day: '09:00:30' },
    { time_of_day: '24:00' },
    { repeat: 'hour' },
    { repeat: 'week' },
    { repeat: 'week', week_days: [] },
    { repeat: 'week', week_days: [0] },
    { repeat: 'week', week_days: [8] },
    { repeat: 'week', week_days: [1, null] },
    { repeat: 'week', week_days: [1, 2, 3, 4, 5, 6, 7, 1] },
    { repeat: 'day', week_days: [1] },
    { repeat: 'none', paused_at: new Date() },
    { create_id: createId },
    { send_result: 'lost' },
  ];
  for (const changes of refused) {
    await expect(addReminder(changes), JSON.stringify(changes)).rejects.toThrow('constraint');
  }
});

databaseTest('the push settings are one row, and a device is there once', async () => {
  await applyMigrations(pool);
  const addSettings = () =>
    pool.query("insert into push_settings (private_key, public_key) values ('private', 'public')");
  await addSettings();
  expect((await pool.query('select hide_words from push_settings')).rows).toEqual([
    { hide_words: false },
  ]);
  await expect(addSettings()).rejects.toThrow('push_settings_pkey');
  await expect(pool.query('update push_settings set is_only_row = false')).rejects.toThrow(
    'push_settings_is_only_row_check',
  );

  const addDevice = () =>
    pool.query(`
      insert into push_devices (endpoint, p256dh, auth, made_at)
        values ('https://push.example/1', 'key', 'secret', now())`);
  await addDevice();
  expect((await pool.query('select stopped_at from push_devices')).rows).toEqual([
    { stopped_at: null },
  ]);
  await expect(addDevice()).rejects.toThrow('push_devices_endpoint_key');
});

databaseTest('loops tables are added beside rows that exist, which stay as they are', async () => {
  const migrations = join(import.meta.dirname, '../migrations');
  const earlier = (await readdir(migrations)).filter((name) => name < '0022');
  for (const name of earlier) await copyFile(join(migrations, name), join(directory, name));
  await applyMigrations(pool, directory);
  await fillEveryTable();
  await pool.query(`
    insert into meeting_lists (chat_id, reply_id, session_id, points, created_at)
      values (3, 3, 'session-1', '[]', now());
    insert into reminders (words, day, time_of_day, repeat, made_at)
      values ('Water the plants', '2027-01-01', '09:00', 'day', now());
    insert into push_settings (private_key, public_key) values ('private', 'public');
    insert into push_devices (endpoint, p256dh, auth, made_at)
      values ('https://push.example/1', 'key', 'secret', now())`);
  const tables = (await tableNames()).filter((name) => name !== 'schema_migrations');
  const before = new Map<string, object[]>();
  for (const table of tables) before.set(table, await readRows(table));
  for (const [table, rows] of before) expect(rows, table).not.toEqual([]);

  expect(await applyMigrations(pool)).toEqual(['0022_loops.sql']);
  const added = new Map<string, object>([
    ['chats', { loop_id: null }],
    ['messages', { cost_so_far_usd: null, cost_is_estimate: false }],
    ['push_settings', { quiet_from: '22:00:00', quiet_to: '07:00:00' }],
  ]);
  for (const [table, rows] of before) {
    const expected = rows.map((row) => ({ ...row, ...added.get(table) }));
    expect(await readRows(table), table).toEqual(expected);
  }
  const newTables = (await tableNames()).filter((name) => !before.has(name));
  expect(newTables).toEqual(['loop_runs', 'loop_settings', 'loops', 'schema_migrations']);
  expect(await readRows('loops')).toEqual([]);
  expect(await readRows('loop_runs')).toEqual([]);
  expect(await readRows('loop_settings')).toEqual([{ is_only_row: true, all_limit_usd: 50 }]);
});

/** Adds a row and gives it as it was stored. */
async function addRow(table: string, row: Record<string, unknown>) {
  const places = Object.keys(row).map((_, index) => `$${index + 1}`);
  const { rows } = await pool.query(
    `insert into ${table} (${Object.keys(row)}) values (${places}) returning *`,
    Object.values(row),
  );
  return rows[0];
}

const MADE_AT = new Date('2027-01-01T04:50:00Z');
const LOOP = {
  name: 'Free disk space',
  task: 'Tell me when a disk is nearly full.',
  when_kind: 'interval',
  interval_minutes: 180,
  last_day: '2027-01-31',
  next_run_at: MADE_AT,
  made_at: MADE_AT,
};
const AT_TIMES = { when_kind: 'times', interval_minutes: null, time_of_day: '09:00' };

const addLoop = (changes: Record<string, unknown> = {}) => addRow('loops', { ...LOOP, ...changes });

async function addRun(loopId: string, changes: Record<string, unknown> = {}) {
  const chat = await addRow('chats', { loop_id: loopId });
  const run = { loop_id: loopId, chat_id: chat.id, started_at: MADE_AT, state: 'running' };
  return addRow('loop_runs', { ...run, ...changes });
}

const ENDED = { state: 'ended', ended_at: MADE_AT, result: 'nothing' };

databaseTest('loops tables: what a new loop and a new run have by themselves', async () => {
  await applyMigrations(pool);
  const loop = await addLoop();
  expect(loop).toEqual({
    ...LOOP,
    id: '1',
    time_of_day: null,
    repeat: null,
    week_days: null,
    month_day: null,
    time_zone: 'Asia/Kolkata',
    model: 'haiku',
    month_limit_usd: 5,
    last_day: expect.any(Date),
    paused_at: null,
    pause_reason: null,
    ended_at: null,
    deleted_at: null,
    failed_in_a_row: 0,
    version: 1,
    create_id: null,
    made_beside_other_text: false,
    tell_kind: null,
    tell_run_id: null,
    told_at: null,
    limit_told_for: null,
  });
  expect(await addRun(loop.id)).toEqual({
    id: '1',
    loop_id: '1',
    chat_id: '1',
    started_at: MADE_AT,
    ended_at: null,
    state: 'running',
    result: null,
    words: null,
    read_at: null,
    reserved_usd: null,
    stop_asked_at: null,
    next_in_minutes: null,
  });
});

databaseTest('loops tables refuse what no loop can be', async () => {
  await applyMigrations(pool);
  const createId = '00000000-0000-4000-8000-000000000001';
  const weekly = { ...AT_TIMES, repeat: 'week', week_days: [1] };
  const monthly = { ...AT_TIMES, repeat: 'month', month_day: 31 };
  const accepted = [
    { name: '🌱'.repeat(80), task: 'ক'.repeat(2000) },
    ...[15, 30, 60, 120, 180, 360, 720].map((minutes) => ({ interval_minutes: minutes })),
    { when_kind: 'self', interval_minutes: null },
    { ...AT_TIMES, repeat: 'day' },
    weekly,
    monthly,
    ...['haiku', 'sonnet', 'opus', 'fable'].map((model) => ({ model })),
    { month_limit_usd: 1 },
    ...['owner', 'failures', 'other_text'].map((reason) => ({
      paused_at: MADE_AT,
      pause_reason: reason,
    })),
    ...['said', 'waits', 'limit', 'ended', 'paused'].map((kind) => ({ tell_kind: kind })),
    { create_id: createId },
  ];
  for (const changes of accepted) await addLoop(changes);

  const refused = [
    { name: '' },
    { name: 'x'.repeat(81) },
    { task: '' },
    { task: 'x'.repeat(2001) },
    { when_kind: 'hourly' },
    { interval_minutes: 45 },
    { interval_minutes: null },
    { when_kind: 'self' },
    { ...AT_TIMES, repeat: 'day', interval_minutes: 180 },
    AT_TIMES,
    { ...AT_TIMES, repeat: 'year' },
    { ...AT_TIMES, repeat: 'day', time_of_day: '09:00:30' },
    { ...AT_TIMES, repeat: 'day', time_of_day: null },
    { ...weekly, week_days: null },
    { ...weekly, week_days: [] },
    { ...weekly, week_days: [8] },
    { ...weekly, repeat: 'day' },
    { ...monthly, month_day: null },
    { ...monthly, month_day: 0 },
    { ...monthly, month_day: 32 },
    { ...monthly, repeat: 'day' },
    { time_of_day: '09:00' },
    { repeat: 'day' },
    { week_days: [1] },
    { month_day: 1 },
    { model: 'other' },
    { month_limit_usd: 0 },
    { paused_at: MADE_AT },
    { pause_reason: 'owner' },
    { paused_at: MADE_AT, pause_reason: 'unknown' },
    { failed_in_a_row: -1 },
    { tell_kind: 'failed' },
    { create_id: createId },
  ];
  for (const changes of refused) {
    await expect(addLoop(changes), JSON.stringify(changes)).rejects.toThrow('constraint');
  }
});

databaseTest('loops tables refuse what no run can be', async () => {
  await applyMigrations(pool);
  const { id } = await addLoop();
  const accepted = [
    ...[
      'said',
      'nothing',
      'no_result',
      'denied',
      'stopped',
      'limit',
      'failed',
      'server_stopped',
      'closed',
    ].map((result) => ({ ...ENDED, result })),
    { ...ENDED, words: 'x'.repeat(200) },
    { ...ENDED, next_in_minutes: 15 },
    { ...ENDED, next_in_minutes: 10_080 },
    { reserved_usd: 0.01 },
  ];
  for (const changes of accepted) {
    await addRun(id, changes);
    await pool.query("update loop_runs set state = 'ended', ended_at = now(), result = 'said'");
  }

  const refused = [
    { state: 'unknown' },
    { ...ENDED, result: 'unknown' },
    { ...ENDED, result: null },
    { ...ENDED, ended_at: null },
    { result: 'said' },
    { ended_at: MADE_AT },
    { ...ENDED, words: '' },
    { ...ENDED, words: 'x'.repeat(201) },
    { ...ENDED, next_in_minutes: 14 },
    { ...ENDED, next_in_minutes: 10_081 },
    { reserved_usd: 0 },
  ];
  for (const changes of refused) {
    await expect(addRun(id, changes), JSON.stringify(changes)).rejects.toThrow('constraint');
  }
});

databaseTest('one open run for a loop', async () => {
  await applyMigrations(pool);
  const { id } = await addLoop();
  const other = await addLoop();
  for (const state of ['running', 'waiting']) {
    const open = await addRun(id, { state });
    for (const second of ['running', 'waiting']) {
      await expect(addRun(id, { state: second })).rejects.toThrow('one_open_run');
    }
    // Ended ones and those of another loop do not count.
    await addRun(id, ENDED);
    await addRun(other.id, ENDED);
    await pool.query(
      "update loop_runs set state = 'ended', ended_at = now(), result = 'said' where id = $1",
      [open.id],
    );
  }
  await addRun(id);
  await addRun(other.id);
});

databaseTest('a run needs its chat', async () => {
  await applyMigrations(pool);
  const { id } = await addLoop();
  await expect(addRun(id, { chat_id: '99' })).rejects.toThrow('loop_runs_chat_id_fkey');
  await expect(addRun(id, { chat_id: null })).rejects.toThrow('not-null constraint');
  await expect(addRow('chats', { loop_id: '99' })).rejects.toThrow('chats_loop_id_fkey');

  const run = await addRun(id);
  const second = { loop_id: id, chat_id: run.chat_id, started_at: MADE_AT, ...ENDED };
  await expect(addRow('loop_runs', second)).rejects.toThrow('loop_runs_chat_id_key');
  await expect(addRow('loop_runs', { ...second, loop_id: '99' })).rejects.toThrow('constraint');
  // Nothing goes with a chat or a loop by itself.
  const deleteChat = pool.query('delete from chats where id = $1', [run.chat_id]);
  await expect(deleteChat).rejects.toThrow('loop_runs_chat_id_fkey');
  await pool.query('update chats set loop_id = null');
  const deleteLoop = pool.query('delete from loops where id = $1', [id]);
  await expect(deleteLoop).rejects.toThrow('loop_runs_loop_id_fkey');
});

databaseTest('loops tables: the limit for all, the quiet hours and the call of a run', async () => {
  await applyMigrations(pool);
  await expect(pool.query('insert into loop_settings default values')).rejects.toThrow(
    'loop_settings_pkey',
  );
  await expect(pool.query('update loop_settings set all_limit_usd = 0')).rejects.toThrow(
    'loop_settings_all_limit_usd_check',
  );

  await addRow('push_settings', { private_key: 'private', public_key: 'public' });
  const setQuietHours = (from: string | null, to: string | null) =>
    pool.query('update push_settings set quiet_from = $1, quiet_to = $2', [from, to]);
  await setQuietHours(null, null);
  await setQuietHours('07:00', '22:00');
  await expect(setQuietHours('22:00', null)).rejects.toThrow('constraint');
  await expect(setQuietHours('22:00', '22:00')).rejects.toThrow('constraint');

  await addRow('side_calls', { kind: 'loop_run', model: 'haiku', cost_usd: 0.25 });
  await expect(addRow('side_calls', { kind: 'unknown', model: 'haiku' })).rejects.toThrow(
    'side_calls_kind_check',
  );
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
