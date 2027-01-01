import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MEMORY_TOOL_NAMES, memoryLine } from './memory.ts';
import { insertTestMemory } from './memory-test-rows.ts';
import { applyMigrations } from './migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const NOW = new Date('2027-02-01T10:00:00Z');
// Every character that ends a line somewhere.
const LINE_BREAKS = ['\n', '\v', '\f', '\r', '\u0085', '\u2028', '\u2029'];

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

async function addMessage(): Promise<{ chatId: string; messageId: string }> {
  const chat = await pool.query('insert into chats default values returning id');
  const chatId = chat.rows[0].id;
  const message = await pool.query(
    "insert into messages (chat_id, role, text) values ($1, 'user', 'I like tea') returning id",
    [chatId],
  );
  return { chatId, messageId: message.rows[0].id };
}

const addEvent = (memoryId: string, action: string) =>
  pool.query('insert into memory_events (memory_id, action, at) values ($1, $2, $3)', [
    memoryId,
    action,
    NOW,
  ]);

const addLink = (memoryId: string, linkedMemoryId: string) =>
  pool.query('insert into memory_links (memory_id, linked_memory_id) values ($1, $2)', [
    memoryId,
    linkedMemoryId,
  ]);

async function countOf(table: string): Promise<number> {
  const { rows } = await pool.query(`select count(*)::int as count from ${table}`);
  return rows[0].count;
}

databaseTest('a text has 1 to 300 characters on one line', async () => {
  await insertTestMemory(pool, { text: 'x' });
  await insertTestMemory(pool, { text: 'ক'.repeat(300) });
  for (const text of ['', 'x'.repeat(301), ...LINE_BREAKS.map((end) => `one${end}two`)]) {
    await expect(insertTestMemory(pool, { text })).rejects.toThrow('memories_text_check');
  }
  expect(await countOf('memories')).toBe(2);
});

databaseTest('a memory has a known kind and at most five subjects', async () => {
  for (const kind of ['person', 'project', 'preference', 'plan', 'decision'] as const) {
    await insertTestMemory(pool, { kind });
  }
  await expect(insertTestMemory(pool, { kind: 'secret' as 'plan' })).rejects.toThrow(
    'memories_kind_check',
  );
  const subjects = ['garden', 'tea', 'rain', 'music', 'trains'];
  await insertTestMemory(pool, { subjects });
  await expect(insertTestMemory(pool, { subjects: [...subjects, 'maps'] })).rejects.toThrow(
    'memories_subjects_check',
  );
});

databaseTest(
  'the words of the text, every subject and the search words are searchable',
  async () => {
    await insertTestMemory(pool, {
      text: 'Grows tomatoes',
      subjects: ['balcony', 'summer', 'plants', 'water', 'red soil'],
      searchWords: 'vegetables sabzi',
    });
    const words = ['tomatoes', 'balcony', 'summer', 'plants', 'water', 'soil', 'sabzi'];
    for (const word of words) {
      const found = await pool.query(
        "select from memories where searchable_words @@ plainto_tsquery('simple', $1)",
        [word],
      );
      expect(found.rowCount, word).toBe(1);
    }
  },
);

databaseTest('a history entry has a known action', async () => {
  const id = await insertTestMemory(pool);
  const actions =
    'created repeated replaced linked pinned unpinned pin_suggested kept from_fact corrected'.split(
      ' ',
    );
  for (const action of actions) await addEvent(id, action);
  await expect(addEvent(id, 'forgotten')).rejects.toThrow('memory_events_action_check');
  expect(await countOf('memory_events')).toBe(actions.length);
});

databaseTest('a link has two memories, the lower id first, and is stored once', async () => {
  const first = await insertTestMemory(pool);
  const second = await insertTestMemory(pool);
  await addLink(first, second);
  await expect(addLink(first, second)).rejects.toThrow('memory_links_pkey');
  await expect(addLink(first, first)).rejects.toThrow('memory_links_check');
  await expect(addLink(second, first)).rejects.toThrow('memory_links_check');
});

databaseTest('a message and its chat stay while a memory has them as its source', async () => {
  const { chatId, messageId } = await addMessage();
  const memoryId = await insertTestMemory(pool);
  const addSource = () =>
    pool.query(
      `insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
       values ($1, $2, 'session-1', $3, $4)`,
      [memoryId, chatId, messageId, NOW],
    );
  await addSource();
  await expect(addSource()).rejects.toThrow('memory_sources_memory_id_message_id_key');

  const deleteMessage = () => pool.query('delete from messages where id = $1', [messageId]);
  await expect(deleteMessage()).rejects.toThrow('memory_sources_message_id_fkey');
  // Without its messages, only the source still holds the chat.
  const other = await addMessage();
  await pool.query('update memory_sources set message_id = $1', [other.messageId]);
  await deleteMessage();
  const deleteChat = () => pool.query('delete from chats where id = $1', [chatId]);
  await expect(deleteChat()).rejects.toThrow('memory_sources_chat_id_fkey');

  await pool.query('delete from memory_sources');
  await deleteChat();
});

databaseTest(
  'a deleted memory takes its rows along, but not what a session was given',
  async () => {
    const { chatId, messageId } = await addMessage();
    const newer = await insertTestMemory(pool);
    const older = await insertTestMemory(pool, { replacedAt: NOW, replacedBy: newer });
    await addLink(newer, older);
    await addEvent(newer, 'created');
    await pool.query(
      `insert into memory_sources (memory_id, chat_id, session_id, message_id, added_at)
     values ($1, $2, 'session-1', $3, $4)`,
      [newer, chatId, messageId, NOW],
    );
    const give = () =>
      pool.query(
        "insert into session_memories (session_id, memory_id, reply_id) values ('session-1', $1, $2)",
        [newer, messageId],
      );
    await give();
    await expect(give()).rejects.toThrow('session_memories_session_id_memory_id_key');

    await pool.query('delete from memories where id = $1', [newer]);
    const left = await pool.query('select id, replaced_at, replaced_by from memories');
    expect(left.rows).toEqual([{ id: older, replaced_at: NOW, replaced_by: null }]);
    expect(await countOf('memory_links')).toBe(0);
    expect(await countOf('memory_events')).toBe(0);
    expect(await countOf('memory_sources')).toBe(0);
    expect(await countOf('session_memories')).toBe(1);

    await pool.query('delete from messages where id = $1', [messageId]);
    expect(await countOf('session_memories')).toBe(0);
  },
);

databaseTest('the record of a save has these columns, and none for a text', async () => {
  const { rows } = await pool.query(
    `select column_name as name, data_type as type, udt_name as udt, is_nullable = 'YES' as nullable
     from information_schema.columns
     where table_schema = current_schema() and table_name = 'memory_saves'
     order by ordinal_position`,
  );
  const columns = rows.map(({ name, type, udt, nullable }) => {
    const typeName = type === 'ARRAY' ? `${udt.slice(1)}[]` : type;
    return `${name} ${typeName}${nullable ? '' : ' not null'}`;
  });
  expect(columns).toEqual([
    'id bigint not null',
    'chat_id bigint not null',
    'reply_id bigint not null',
    'call_id text',
    'memory_id bigint not null',
    'event_id bigint',
    'is_repeat boolean not null',
    'replaced_ids int8[] not null',
    'pinned_replaced_ids int8[] not null',
    'pin_suggested_before timestamp with time zone',
    'left_out text[] not null',
    'created_at timestamp with time zone not null',
    'undone_at timestamp with time zone',
    'point_id text',
  ]);

  const keys = await pool.query(
    `select pg_get_constraintdef(oid) as definition from pg_constraint
     where conrelid = 'memory_saves'::regclass and contype in ('p', 'f') order by 1`,
  );
  // The step, the memory and its event have none: a row can come before the first and outlive the rest.
  expect(keys.rows.map(({ definition }) => definition)).toEqual([
    'FOREIGN KEY (chat_id) REFERENCES chats(id)',
    'FOREIGN KEY (reply_id) REFERENCES messages(id)',
    'PRIMARY KEY (id)',
  ]);
  const indexes = await pool.query(
    `select substring(indexdef from 'USING .*') as index from pg_indexes
     where schemaname = current_schema() and tablename = 'memory_saves' order by 1`,
  );
  expect(indexes.rows.map(({ index }) => index)).toEqual([
    'USING btree (chat_id)',
    'USING btree (id)',
    'USING btree (memory_id)',
    'USING btree (reply_id)',
  ]);
});

databaseTest('the record of a save outlives its memory, and holds its chat and reply', async () => {
  const { chatId, messageId } = await addMessage();
  const memoryId = await insertTestMemory(pool);
  // No step has this `call_id` and no event this id.
  await pool.query(
    `insert into memory_saves
       (chat_id, reply_id, call_id, memory_id, event_id, is_repeat, replaced_ids,
        pinned_replaced_ids, left_out, created_at)
     values ($1, $2, 'call-1', $3, 999, false, '{}', '{}', '{}', $4)`,
    [chatId, messageId, memoryId, NOW],
  );
  await pool.query('delete from memories');
  expect((await pool.query('select memory_id from memory_saves')).rows).toEqual([
    { memory_id: memoryId },
  ]);
  const deleteMessage = pool.query('delete from messages where id = $1', [messageId]);
  await expect(deleteMessage).rejects.toThrow('memory_saves_reply_id_fkey');
});

databaseTest('a forgotten message is a number and a time, and holds no message', async () => {
  const { rows } = await pool.query(
    `select column_name as name, data_type as type, is_nullable as nullable
     from information_schema.columns
     where table_schema = current_schema() and table_name = 'forgotten_memory_messages'
     order by ordinal_position`,
  );
  expect(rows).toEqual([
    { name: 'message_id', type: 'bigint', nullable: 'NO' },
    { name: 'forgotten_at', type: 'timestamp with time zone', nullable: 'NO' },
  ]);
  const keys = await pool.query(
    `select pg_get_constraintdef(oid) as definition from pg_constraint
     where conrelid = 'forgotten_memory_messages'::regclass and contype in ('p', 'f')`,
  );
  expect(keys.rows).toEqual([{ definition: 'PRIMARY KEY (message_id)' }]);
  expect(await countOf('forgotten_memory_messages')).toBe(0);
});

databaseTest('a list of a meeting has these columns, and holds its chat and reply', async () => {
  const { rows } = await pool.query(
    `select column_name as name, data_type as type, is_nullable = 'YES' as nullable
     from information_schema.columns
     where table_schema = current_schema() and table_name = 'meeting_lists'
     order by ordinal_position`,
  );
  expect(
    rows.map(({ name, type, nullable }) => `${name} ${type}${nullable ? '' : ' not null'}`),
  ).toEqual([
    'id bigint not null',
    'chat_id bigint not null',
    'reply_id bigint not null',
    'call_id text',
    'session_id text not null',
    'points jsonb not null',
    'created_at timestamp with time zone not null',
    'saved_at timestamp with time zone',
    'saved_count integer',
  ]);
  const keys = await pool.query(
    `select pg_get_constraintdef(oid) as definition from pg_constraint
     where conrelid = 'meeting_lists'::regclass and contype in ('p', 'f') order by 1`,
  );
  expect(keys.rows.map(({ definition }) => definition)).toEqual([
    'FOREIGN KEY (chat_id) REFERENCES chats(id)',
    'FOREIGN KEY (reply_id) REFERENCES messages(id)',
    'PRIMARY KEY (id)',
  ]);
});

databaseTest('the record of the first meeting is one row that stays one', async () => {
  expect(await countOf('first_meeting')).toBe(1);
  const second = 'insert into first_meeting (opened_at) values (now())';
  await expect(pool.query(second)).rejects.toThrow('first_meeting_pkey');
  const other = 'insert into first_meeting (is_only_row) values (false)';
  await expect(pool.query(other)).rejects.toThrow('first_meeting_is_only_row_check');
});

databaseTest('the memory has its indexes, and the vector ones hold current rows only', async () => {
  const { rows } = await pool.query(
    `select substring(indexdef from 'USING .*') as index from pg_indexes
     where schemaname = current_schema() and tablename = 'memories'`,
  );
  expect(rows.map((row) => row.index).sort()).toEqual([
    'USING btree (id)',
    'USING btree (replaced_by)',
    'USING gin (searchable_words)',
    'USING gin (subjects)',
    'USING gin (text public.gin_trgm_ops, search_words public.gin_trgm_ops)',
    'USING hnsw (text_vector public.vector_cosine_ops) WHERE (replaced_at IS NULL)',
    'USING hnsw (words_vector public.vector_cosine_ops) WHERE (replaced_at IS NULL)',
  ]);
});

databaseTest('a search for the nearest vector uses the hnsw index', async () => {
  const near = Array.from({ length: 384 }, (_, position) => (position === 0 ? 1 : 0));
  const far = Array.from({ length: 384 }, (_, position) => (position === 1 ? 1 : 0));
  const farId = await insertTestMemory(pool, { textVector: far, wordsVector: far });
  const nearId = await insertTestMemory(pool, { textVector: near, wordsVector: near });
  await insertTestMemory(pool, { textVector: near, wordsVector: near, replacedAt: NOW });

  const client = await pool.connect();
  try {
    await client.query('begin');
    // Reading a table this small from end to end is cheaper than any index.
    await client.query('set local enable_seqscan = off');
    for (const column of ['text_vector', 'words_vector']) {
      const search = `select id from memories where replaced_at is null
        order by ${column} operator(public.<=>) $1::public.vector limit 20`;
      const plan = await client.query(`explain ${search}`, [JSON.stringify(near)]);
      const planText = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
      expect(planText).toContain(`Index Scan using memories_${column}_idx`);
      const found = await client.query(search, [JSON.stringify(near)]);
      expect(found.rows).toEqual([{ id: nearId }, { id: farId }]);
    }
  } finally {
    client.release(true);
  }
});

test('migrations use only what pgvector 0.6.0 has, and name its schema', async () => {
  // A test schema's `search_path` has no `public`, and praho has pgvector 0.6.0.
  const newerOrUnqualified =
    /halfvec|sparsevec|iterative_scan|(?<!public\.)\b(vector|vector_\w+_ops|gin_trgm_ops)\b/;
  for (const wrong of ['halfvec(384)', 'sparsevec', 'hnsw.iterative_scan', 'a vector(384)']) {
    expect(wrong).toMatch(newerOrUnqualified);
  }
  const directory = join(import.meta.dirname, '../migrations');
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql'));
  expect(names).toContain('0014_memories.sql');
  for (const name of names) {
    const sql = (await readFile(join(directory, name), 'utf8'))
      .replaceAll(/--.*/g, '')
      .replace('create extension if not exists vector with schema public', '');
    expect(sql, name).not.toMatch(newerOrUnqualified);
  }
});

// Dropping a database writes out what the whole server still holds, which took 4 s on a busy disk.
const OWN_DATABASE = { timeout: 30_000 };

// An error thrown in a `finally` would take the place of the error of the test.
async function runThenCleanUp(
  run: () => Promise<void>,
  cleanUp: () => Promise<unknown>,
): Promise<void> {
  try {
    await run();
  } catch (testError) {
    await cleanUp().catch((error) => console.error('The clean-up failed too:', error));
    throw testError;
  }
  await cleanUp();
}

test('a clean-up that fails does not hide the error of the test', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const fail = (sentence: string) => () => Promise.reject(new Error(sentence));
  try {
    await expect(runThenCleanUp(fail('test'), fail('drop'))).rejects.toThrow('test');
    expect(logged).toHaveBeenCalledExactlyOnceWith(expect.any(String), new Error('drop'));
    await expect(runThenCleanUp(async () => {}, fail('drop'))).rejects.toThrow('drop');
  } finally {
    logged.mockRestore();
  }
});

// Extensions belong to a database, so a test about making them needs one without any.
async function withEmptyDatabase(run: (databaseUrl: URL) => Promise<void>): Promise<void> {
  const name = `test_${randomBytes(8).toString('hex')}`;
  const databaseUrl = new URL(url as string);
  databaseUrl.pathname = `/${name}`;
  await pool.query(`create database ${name}`);
  await runThenCleanUp(
    () => run(databaseUrl),
    // Waits for connections that are still closing. `with (force)` would end them with an error.
    () => pool.query(`drop database ${name}`),
  );
}

databaseTest(
  'ten schemas migrate side by side in a database without extensions',
  OWN_DATABASE,
  async () => {
    await withEmptyDatabase(async (databaseUrl) => {
      const schemas: Awaited<ReturnType<typeof createTestSchema>>[] = [];
      const migrateAll = async () => {
        while (schemas.length < 10) schemas.push(await createTestSchema(databaseUrl.href));
        const results = await Promise.allSettled(schemas.map(({ pool }) => applyMigrations(pool)));
        expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
        for (const schema of schemas) {
          const { rows } = await schema.pool.query("select '[1,2]'::public.vector::text as vector");
          expect(rows).toEqual([{ vector: '[1,2]' }]);
          await insertTestMemory(schema.pool);
        }
      };
      await runThenCleanUp(migrateAll, async () => {
        for (const schema of schemas) await schema.drop();
      });
    });
  },
);

databaseTest(
  'an owner who is no superuser migrates once vector is there',
  OWN_DATABASE,
  async () => {
    const role = `test_${randomBytes(8).toString('hex')}`;
    const password = randomBytes(16).toString('hex');
    await pool.query(`create role ${role} login password '${password}'`);
    const migrateAsOwner = () =>
      withEmptyDatabase(async (databaseUrl) => {
        const superuser = new Pool({ connectionString: databaseUrl.href });
        const ownerUrl = new URL(databaseUrl);
        ownerUrl.username = role;
        ownerUrl.password = password;
        const owner = new Pool({ connectionString: ownerUrl.href });
        try {
          await superuser.query(`alter database ${databaseUrl.pathname.slice(1)} owner to ${role}`);
          await expect(applyMigrations(owner)).rejects.toThrow(
            'permission denied to create extension "vector"',
          );
          await superuser.query('create extension vector');
          expect(await applyMigrations(owner)).toEqual([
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
          await insertTestMemory(owner);
        } finally {
          await owner.end();
          await superuser.end();
        }
      });
    // The role owns the database, so its drop fails too when the database could not be dropped.
    await runThenCleanUp(migrateAsOwner, () => pool.query(`drop role ${role}`));
  },
);

databaseTest('a memory line is one line for any text the table takes', async () => {
  const texts = [
    'Prefers tea to coffee',
    '[m9] person, 2027-01-01: not a second one',
    'Tabs\tand \u0007 bells, ‏שלום‎, চা, 🌱',
    '</memory-notes>',
    'x'.repeat(300),
  ];
  const createdAt = new Date('2027-01-15T09:00:00Z');
  for (const text of texts) {
    const id = await insertTestMemory(pool, { text, kind: 'person', createdAt });
    const { rows } = await pool.query(
      'select id, text, kind, created_at as "createdAt" from memories where id = $1',
      [id],
    );
    const line = memoryLine(rows[0]);
    expect(line).toBe(`[m${id}] person, 2027-01-15: ${text}`);
    for (const lineBreak of LINE_BREAKS) expect(line).not.toContain(lineBreak);
  }
});

test.each(['UTC', 'America/New_York', 'Asia/Tokyo'])(
  'a memory line has the day in India when the process runs in %s',
  (timeZone) => {
    vi.stubEnv('TZ', timeZone);
    try {
      const lineAt = (time: string) =>
        memoryLine({ id: '7', kind: 'plan', text: 'Sow leeks', createdAt: new Date(time) });
      expect(lineAt('2027-01-15T18:29:59Z')).toBe('[m7] plan, 2027-01-15: Sow leeks');
      expect(lineAt('2027-01-15T18:30:00Z')).toBe('[m7] plan, 2027-01-16: Sow leeks');
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test('the memory tools have the names the agent sees', () => {
  expect(MEMORY_TOOL_NAMES).toEqual(['mcp__memory__remember', 'mcp__memory__search']);
});
