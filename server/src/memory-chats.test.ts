import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { makeMemoryChats } from './memory-chats.ts';
import { createMemoryParts } from './memory-parts.ts';
import { applyMigrations } from './migrate.ts';
import { createStore } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const SCRIPT = join(import.meta.dirname, '../../scripts/make-memory-chats.ts');
// The folder does not exist, so that nothing is reached should the refusal ever be missing.
const SOCKET_URL = 'postgres://gengar@localhost/gengar?host=/nonexistent/gengar-socket';
// Each call saves more than 200 times, which takes longer beside other work.
const MANY_SAVES = { timeout: 60_000 };

const databaseUrl = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(databaseUrl === undefined);

let pool: Pool;
let dropSchema: () => Promise<void>;

beforeEach(async () => {
  if (databaseUrl === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(databaseUrl));
  await applyMigrations(pool);
});

afterEach(async () => {
  if (databaseUrl === undefined) return;
  await dropSchema();
});

function runScript(url: string | undefined) {
  return spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, GENGAR_DATABASE_URL: url },
    encoding: 'utf8',
  });
}

/** The saves of a chat, each with its step and what became of its memory. */
async function savesOf(chatId: string) {
  const { rows } = await pool.query(
    `select steps.status as "stepStatus", steps.result, saves.memory_id as "memoryId",
       saves.replaced_ids as "replacedIds", saves.undone_at is not null as "isUndone",
       memories.is_pinned as "isPinned", memories.pin_suggested_at is not null as "isPinSuggested",
       memories.replaced_by as "replacedBy"
     from memory_saves as saves
     join tool_calls as steps on steps.reply_id = saves.reply_id and steps.call_id = saves.call_id
     left join memories on memories.id = saves.memory_id
     where saves.chat_id = $1 order by saves.id`,
    [chatId],
  );
  return rows;
}

databaseTest('two calls make chats that share no memory', MANY_SAVES, async () => {
  const store = createStore(pool);
  const calls = [await makeMemoryChats(pool), await makeMemoryChats(pool)];
  expect(new Set(calls.flatMap((chats) => Object.values(chats))).size).toBe(4);
  for (const { manyMemoriesChatId, savesChatId } of calls) {
    const { deleted, staying } = await store.readChatMemories(manyMemoriesChatId);
    expect(deleted).toHaveLength(200);
    expect(deleted.filter(({ isPinned }) => isPinned)).toHaveLength(2);
    expect(staying).toEqual([]);
    expect(await savesOf(manyMemoriesChatId)).toHaveLength(200);

    const saves = await savesOf(savesChatId);
    const [created, replaced, replacing, suggested, undone] = saves;
    expect(saves).toHaveLength(5);
    for (const { stepStatus, result, memoryId } of saves) {
      expect(stepStatus).toBe('done');
      expect(JSON.parse(result)).toMatchObject({ memory: { id: memoryId }, isRepeat: false });
    }
    const current = { isUndone: false, isPinned: false, replacedBy: null };
    expect(created).toMatchObject({ ...current, isPinSuggested: false });
    expect(replaced).toMatchObject({ isUndone: false, replacedBy: replacing.memoryId });
    expect(replacing).toMatchObject({ ...current, replacedIds: [replaced.memoryId] });
    expect(suggested).toMatchObject({ ...current, isPinSuggested: true });
    // Its memory is gone.
    expect(undone).toMatchObject({ isUndone: true, isPinned: null });
    expect((await store.readChat(savesChatId))?.at(-1)?.status).toBe('done');
  }
  const { rows } = await pool.query(
    'select count(*)::int as count from memory_saves where is_repeat',
  );
  expect(rows).toEqual([{ count: 0 }]);
});

databaseTest('the 200 memories fill every group of the list and the map', MANY_SAVES, async () => {
  const { manyMemoriesChatId } = await makeMemoryChats(pool);
  const { rows } = await pool.query<{ id: string }>(
    'select distinct memory_id as id from memory_sources where chat_id = $1',
    [manyMemoriesChatId],
  );
  const ids = new Set(rows.map(({ id }) => id));
  const now = new Date();
  const { memories } = await createMemoryParts(pool).memoryReads.all(now);
  const made = memories.filter(({ id }) => ids.has(id));
  expect(made).toHaveLength(200);

  expect(new Set(made.flatMap(({ topics }) => topics)).size).toBe(8);
  expect(new Set(made.map(({ topics }) => topics.length))).toEqual(new Set([0, 1, 2]));
  expect(new Set(made.map(({ kind }) => kind)).size).toBe(5);
  expect(made.filter(({ isPinned }) => isPinned)).toHaveLength(2);
  expect(made.filter(({ linkedIds }) => linkedIds.length > 0).length).toBeGreaterThan(20);

  const daysAgo = made.map(({ createdAt }) => (now.getTime() - createdAt.getTime()) / 86_400_000);
  const weeks = new Set(daysAgo.map((days) => Math.floor(days / 7)));
  expect([...weeks].toSorted((one, other) => one - other)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

  // The limits of the page's words: Strong, Clear, Fading and Faint.
  const unpinned = made.filter(({ isPinned }) => !isPinned).map(({ strength }) => strength);
  const groups = [unpinned.filter((strength) => strength >= 0.65)];
  groups.push(unpinned.filter((strength) => strength >= 0.4 && strength < 0.65));
  groups.push(unpinned.filter((strength) => strength >= 0.15 && strength < 0.4));
  groups.push(unpinned.filter((strength) => strength < 0.15));
  for (const group of groups) expect(group.length).toBeGreaterThan(5);
});

test.each([SOCKET_URL, 'postgres://gengar@%2Fnonexistent%2Fgengar-socket/gengar'])(
  'the socket address %s is refused',
  async (connectionString) => {
    const refused = new Pool({ connectionString });
    await expect(makeMemoryChats(refused)).rejects.toThrow('the database address is a socket');
    // It never connected.
    expect(refused.totalCount).toBe(0);
    await refused.end();
  },
);

test('the script refuses a socket address and a missing one', () => {
  const atSocket = runScript(SOCKET_URL);
  expect(atSocket).toMatchObject({ status: 1, stdout: '' });
  expect(atSocket.stderr).toContain('the database address is a socket');
  const without = runScript(undefined);
  expect(without).toMatchObject({ status: 1, stdout: '' });
  expect(without.stderr).toContain('GENGAR_DATABASE_URL is not set');
});

databaseTest('the script prints the ids of the chats and no text', MANY_SAVES, async () => {
  const url = new URL(databaseUrl ?? '');
  const { rows } = await pool.query('select current_schema() as schema');
  url.searchParams.set('options', `-c search_path=${rows[0].schema}`);
  const { status, stdout, stderr } = runScript(url.href);
  expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
  const chats = await pool.query('select id from chats order by id');
  const [manyMemoriesChatId, savesChatId] = chats.rows.map(({ id }) => id);
  expect(stdout).toBe(
    `Chat ${manyMemoriesChatId} has 200 memories, and chat ${savesChatId} has one save of each kind.\n`,
  );
});
