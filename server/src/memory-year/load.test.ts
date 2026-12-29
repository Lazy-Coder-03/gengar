import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Embedder, Memories, NewMemory, Origin } from '../memory.ts';
import { secretIn } from '../memory-secrets.ts';
import { insertTestMemory } from '../memory-test-rows.ts';
import { cleanMemoryText } from '../memory-words.ts';
import { applyMigrations } from '../migrate.ts';
import { createTestSchema, testDatabaseUrlFrom } from '../test-database.ts';
import { ADDED_FACTS, type AddedFact } from './added-facts.ts';
import { loadYear } from './load.ts';
import { searchWordsFor } from './search-words.ts';
import { madeUpYear, YEAR_END, YEAR_START, type YearSave } from './year.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);
// No test here checks how long something takes, and a busy disk can hold the database up for seconds.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe('searchWordsFor', () => {
  const year = madeUpYear(1);

  test.each([1, 2, 3, 4, 5])(
    'gives every row of seed %i 5 to 8 words that the rules of a save take unchanged',
    (seed) => {
      const wrong = madeUpYear(seed).filter((save) => {
        const words = searchWordsFor(save);
        const count = words.split(' ').length;
        return (
          count < 5 ||
          count > 8 ||
          words.length > 300 ||
          cleanMemoryText(words) !== words ||
          secretIn(words) !== undefined
        );
      });
      expect(wrong).toEqual([]);
    },
  );

  // Rows with equal words have equal vectors, and a vector index loses a large group of equal ones.
  test('puts no search words on more than 30 rows', () => {
    const rowsWith = new Map<string, number>();
    for (const save of year) {
      const words = searchWordsFor(save);
      rowsWith.set(words, (rowsWith.get(words) ?? 0) + 1);
    }
    expect(Math.max(...rowsWith.values())).toBeLessThanOrEqual(30);
  });

  test('gives an answer the words of every row with its pattern, after its own subject', () => {
    const topicWordsOfPattern = new Map<string, string>();
    for (const save of year.filter((one) => one.answerKey === undefined)) {
      topicWordsOfPattern.set(save.pattern, searchWordsFor(save).slice(save.subject.length));
    }
    const answers = year.filter((one) => one.answerKey !== undefined);
    expect(answers.length).toBe(80);
    for (const answer of answers) {
      const topicWords = topicWordsOfPattern.get(answer.pattern);
      expect(searchWordsFor(answer)).toBe(`${answer.subject}${topicWords}`);
    }
  });
});

/**
 * 300 rows of a year with 30 changed facts and 30 repeats, in the order of the year, with their
 * links as places among the 300.
 */
function threeHundredRows(): YearSave[] {
  const year = madeUpYear(1);
  const places = new Set<number>();
  for (const link of ['replaces', 'repeats'] as const) {
    const linked = [...year.entries()].filter(([, save]) => save[link] !== undefined);
    for (const [place, save] of linked.slice(0, 30)) {
      places.add(place).add(save[link] as number);
    }
  }
  for (let place = 0; places.size < 300; place += 1) {
    const save = year[place] as YearSave;
    if (save.replaces === undefined && save.repeats === undefined) places.add(place);
  }

  const inOrder = [...places].toSorted((one, other) => one - other);
  return inOrder.map((place) => {
    const save = { ...(year[place] as YearSave) };
    if (save.replaces !== undefined) save.replaces = inOrder.indexOf(save.replaces);
    if (save.repeats !== undefined) save.repeats = inOrder.indexOf(save.repeats);
    return save;
  });
}

describe('loadYear', () => {
  const rows = threeHundredRows();
  const repeats = rows.filter((row) => row.repeats !== undefined);
  const changes = rows.filter((row) => row.replaces !== undefined);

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

  async function vectorIndexes(): Promise<string[]> {
    const { rows } = await pool.query(
      `select pg_get_indexdef(index.indexrelid) as indexdef
       from pg_index as index
       join pg_class as class on class.oid = index.indexrelid
       join pg_am as method on method.oid = class.relam
       where index.indrelid = 'memories'::regclass and method.amname = 'hnsw'
       order by indexdef`,
    );
    return rows.map(({ indexdef }) => indexdef);
  }

  function fakeVector(text: string): number[] {
    const vector = new Array<number>(384).fill(0);
    vector[0] = 1;
    vector[1 + (text.length % 300)] = 1;
    return vector;
  }

  /** Notes how many vector indexes there are while it works. */
  function fakeEmbedder() {
    const indexesAtWork = new Set<number>();
    const embedder: Embedder = {
      async embed(texts) {
        indexesAtWork.add((await vectorIndexes()).length);
        return texts.map(fakeVector);
      },
    };
    return { embedder, indexesAtWork };
  }

  async function storedMemories() {
    const { rows } = await pool.query(
      `select id, text, kind, subjects, search_words as "searchWords", ends_on::text as "endsOn",
         use_count as "useCount", last_used_at as "lastUsedAt", created_at as "createdAt",
         replaced_at as "replacedAt", replaced_by as "replacedBy",
         text_vector::text as "textVector", words_vector::text as "wordsVector"
       from memories order by id`,
    );
    return rows;
  }

  async function count(sql: string): Promise<number> {
    const { rows } = await pool.query(`select count(*)::int as count from ${sql}`);
    return rows[0].count;
  }

  databaseTest(
    'by bulk: every fact is one row in its final state, with its messages and events',
    async () => {
      const indexesBefore = await vectorIndexes();
      const { embedder, indexesAtWork } = fakeEmbedder();

      await loadYear({ pool, embedder }, rows, { now: YEAR_START });

      const stored = await storedMemories();
      const facts = rows.filter((row) => row.repeats === undefined);
      expect(stored.map((memory) => memory.text)).toEqual(facts.map((row) => row.text));
      const byText = new Map(stored.map((memory) => [memory.text, memory]));
      for (const [place, row] of rows.entries()) {
        if (row.repeats !== undefined) continue;
        const again = repeats.filter((repeat) => repeat.repeats === place);
        const change = rows.find((other) => other.replaces === place);
        expect(byText.get(row.text)).toMatchObject({
          kind: row.kind,
          subjects: row.subjects,
          searchWords: searchWordsFor(row),
          endsOn: row.endsOn ?? null,
          createdAt: row.savedAt,
          useCount: again.length,
          lastUsedAt: again.at(-1)?.savedAt ?? null,
          replacedAt: change?.savedAt ?? null,
          replacedBy: change ? byText.get(change.text)?.id : null,
        });
        if (change) continue;
        expect(byText.get(row.text)).toMatchObject({
          textVector: JSON.stringify(fakeVector(row.text)),
          wordsVector: JSON.stringify(fakeVector(searchWordsFor(row))),
        });
      }
      expect(
        await count(`memory_sources as source
          join memories on memories.id = source.memory_id
          join messages on messages.id = source.message_id
          where messages.role = 'user' and messages.text = memories.text
            and messages.chat_id = source.chat_id`),
      ).toBe(rows.length);
      const { rows: times } = await pool.query(
        `select messages.text, messages.created_at as "saidAt", source.added_at as "addedAt"
         from memory_sources as source join messages on messages.id = source.message_id
         order by messages.text, messages.created_at`,
      );
      const expectedTimes = rows.map((row) => ({
        text: row.text,
        saidAt: row.savedAt,
        addedAt: row.savedAt,
      }));
      const byTextAndTime = (one: (typeof times)[number], other: (typeof times)[number]) =>
        one.text.localeCompare(other.text) || Number(one.saidAt) - Number(other.saidAt);
      expect(times.toSorted(byTextAndTime)).toEqual(expectedTimes.toSorted(byTextAndTime));
      expect(await count("memory_events where action = 'created'")).toBe(facts.length);
      expect(await count("memory_events where action = 'repeated'")).toBe(repeats.length);
      expect(
        await count(`memory_events as event
          join memories as old on event.other_memory_ids = array[old.id]
          where event.action = 'created' and old.replaced_by = event.memory_id`),
      ).toBe(changes.length);
      expect(await count("memory_events where other_memory_ids <> '{}'")).toBe(changes.length);
      expect(await count("memory_events where action = 'replaced'")).toBe(0);
      expect([...indexesAtWork]).toEqual([0]);
      expect(await vectorIndexes()).toEqual(indexesBefore);
      expect(indexesBefore).toHaveLength(2);
    },
  );

  databaseTest('added facts', async () => {
    const { embedder } = fakeEmbedder();
    const ofTuning = ADDED_FACTS.filter(({ part }) => part === 'tuning');
    // One is saved among the rows and one after the last of them.
    const [among, after] = [
      { ...ofTuning[0], text: 'Said among the rows', savedAt: rows[100]?.savedAt },
      { ...ofTuning[1], text: 'Said after them', savedAt: YEAR_END },
    ] as [AddedFact, AddedFact];

    await loadYear({ pool, embedder }, rows, { now: YEAR_START }, [after, among]);

    const stored = await storedMemories();
    const facts = rows.filter((row) => row.repeats === undefined);
    expect(stored).toHaveLength(facts.length + 2);
    for (const fact of [among, after]) {
      expect(stored.find(({ text }) => text === fact.text)).toMatchObject({
        kind: fact.kind,
        subjects: fact.subjects,
        searchWords: fact.searchWords,
        createdAt: fact.savedAt,
        useCount: 0,
        replacedAt: null,
      });
    }
    expect(stored.map(({ createdAt }) => Number(createdAt))).toEqual(
      stored.map(({ createdAt }) => Number(createdAt)).toSorted((one, other) => one - other),
    );
    expect(await count('memory_sources')).toBe(rows.length + 2);
    // The links of the year still name the right rows.
    const textOf = new Map(stored.map(({ id, text }) => [id, text]));
    const replaced = stored.filter(({ replacedAt }) => replacedAt !== null);
    expect(
      replaced.map(({ text, replacedBy }) => [text, textOf.get(replacedBy)]).toSorted(),
    ).toEqual(changes.map((row) => [rows[Number(row.replaces)]?.text, row.text]).toSorted());
  });

  databaseTest('makes the vector indexes without workers, which share memory', async () => {
    const statements: string[] = [];
    const listening = poolThat((sql) => {
      if (sql.includes('CREATE INDEX')) statements.push(sql);
      return sql;
    });
    await loadYear({ pool: listening, embedder: fakeEmbedder().embedder }, rows.slice(0, 5), {
      now: YEAR_START,
    });
    expect(statements).toHaveLength(2);
    for (const statement of statements) {
      expect(statement).toMatch(/^set local max_parallel_maintenance_workers = 0; CREATE INDEX /);
    }
  });

  /** Stands in for the real save: it checks what it is given and stores as little as it must. */
  function fakeMemories() {
    const saves: { input: NewMemory; now: Date }[] = [];
    const save = async (input: NewMemory, origin: Origin, now: Date) => {
      saves.push({ input, now });
      const { rows: messages } = await pool.query(
        `select role, text, status, created_at as "createdAt" from messages
         where chat_id = $1 order by id desc limit 2`,
        [origin.chatId],
      );
      expect(messages).toEqual([
        { role: 'assistant', text: '', status: 'running', createdAt: now },
        { role: 'user', text: input.quote, status: null, createdAt: now },
      ]);
      const same = await pool.query(
        'select id from memories where text = $1 and replaced_at is null',
        [input.text],
      );
      if (same.rows[0]) {
        return { memory: { id: same.rows[0].id }, isRepeat: true, leftOut: [] };
      }
      const id = await insertTestMemory(pool, { text: input.text, createdAt: now });
      for (const old of input.replaces ?? []) {
        const { rowCount } = await pool.query(
          `update memories set replaced_at = $2, replaced_by = $3
           where id = $1 and replaced_at is null`,
          [old, now, id],
        );
        expect(rowCount).toBe(1);
      }
      return { memory: { id }, isRepeat: false, leftOut: [] };
    };
    return { memories: { save } as unknown as Memories, saves };
  }

  databaseTest(
    'with the save: plays the marked rows at their time and puts the others in by bulk',
    async () => {
      const indexesBefore = await vectorIndexes();
      const { embedder, indexesAtWork } = fakeEmbedder();
      const { memories, saves } = fakeMemories();
      const clock = { now: YEAR_START };

      await loadYear({ pool, embedder, memories }, rows, clock);

      const marked = rows.filter((row) => row.needsRealSave);
      expect(saves.map(({ input, now }) => [input.text, input.quote, now])).toEqual(
        marked.map((row) => [row.text, row.text, row.savedAt]),
      );
      expect(saves.map(({ input }) => [input.kind, input.subjects])).toEqual(
        marked.map((row) => [row.kind, row.subjects]),
      );
      expect(saves.map(({ input }) => input.searchWords)).toEqual(marked.map(searchWordsFor));
      expect(saves.map(({ input }) => input.endsOn)).toEqual(marked.map((row) => row.endsOn));
      expect(clock.now).toEqual(marked.at(-1)?.savedAt);

      const stored = await storedMemories();
      const facts = rows.filter((row) => row.repeats === undefined);
      expect(stored.map((memory) => memory.text)).toEqual(facts.map((row) => row.text));
      const textOf = new Map(stored.map((memory) => [memory.id, memory.text]));
      const replaced = stored.filter((memory) => memory.replacedAt !== null);
      // The stored memories are in the order of the year, so of the rows that were replaced.
      const inStoredOrder = changes.toSorted(
        (one, other) => Number(one.replaces) - Number(other.replaces),
      );
      expect(
        replaced.map((memory) => [memory.text, textOf.get(memory.replacedBy), memory.replacedAt]),
      ).toEqual(
        inStoredOrder.map((row) => [rows[Number(row.replaces)]?.text, row.text, row.savedAt]),
      );
      // Only the rows that went in by bulk have a source here: the fake writes none.
      const byBulk = rows.filter((row) => !row.needsRealSave);
      expect(await count('memory_sources')).toBe(byBulk.length);
      expect(await count("messages where status = 'running'")).toBe(0);
      expect([...indexesAtWork]).toEqual([0]);
      expect(await vectorIndexes()).toEqual(indexesBefore);
    },
  );

  databaseTest(
    'by bulk: a changed fact that is said again names what it replaced once',
    async () => {
      const change = changes[0] as YearSave;
      const first = rows[Number(change.replaces)] as YearSave;
      const again = { ...change, replaces: undefined, repeats: 1, savedAt: YEAR_END };

      await loadYear(
        { pool, embedder: fakeEmbedder().embedder },
        [first, { ...change, replaces: 0 }, again],
        { now: YEAR_START },
      );

      const { rows: events } = await pool.query(
        `select action, cardinality(other_memory_ids) as "others" from memory_events order by id`,
      );
      expect(events).toEqual([
        { action: 'created', others: 0 },
        { action: 'created', others: 1 },
        { action: 'repeated', others: 0 },
      ]);
    },
  );

  databaseTest.each([
    ['no answer', undefined],
    ['too few vectors', [fakeVector('a text')]],
  ])('fails when the meaning model gives %s, and keeps the indexes', async (_name, answer) => {
    const indexesBefore = await vectorIndexes();
    const embedder: Embedder = { embed: async () => answer };

    await expect(
      loadYear({ pool, embedder }, rows.slice(0, 5), { now: YEAR_START }),
    ).rejects.toThrow('the year is not loaded');
    expect(await vectorIndexes()).toEqual(indexesBefore);
  });

  /** The pool, but each statement is first given to `change`, which may alter it or throw. */
  function poolThat(change: (sql: string) => string): Pool {
    return {
      query: async (sql: string, values?: unknown[]) => pool.query(change(sql), values),
      connect: () => pool.connect(),
    } as unknown as Pool;
  }

  databaseTest('keeps both indexes when the database cannot drop the second', async () => {
    const indexesBefore = await vectorIndexes();
    const failing = poolThat((sql) =>
      sql.startsWith('drop index')
        ? sql.replace('memories_words_vector_idx', 'no_such_index')
        : sql,
    );

    await expect(
      loadYear({ pool: failing, embedder: fakeEmbedder().embedder }, rows.slice(0, 5), {
        now: YEAR_START,
      }),
    ).rejects.toThrow('no_such_index');
    expect(await vectorIndexes()).toEqual(indexesBefore);
  });

  /** A pool on which the first `create index` fails. */
  function poolWithoutFirstIndex(): Pool {
    let creates = 0;
    return poolThat((sql) => {
      if (!sql.includes('CREATE INDEX')) return sql;
      creates += 1;
      if (creates === 1) throw new Error('the index cannot be made');
      return sql;
    });
  }

  databaseTest('makes the second index when the first one fails, and says why', async () => {
    const failing = poolWithoutFirstIndex();

    await expect(
      loadYear({ pool: failing, embedder: fakeEmbedder().embedder }, rows.slice(0, 5), {
        now: YEAR_START,
      }),
    ).rejects.toThrow('the index cannot be made');
    expect(await vectorIndexes()).toHaveLength(1);
  });

  databaseTest('reports what ended the load, not the index that failed after it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = poolWithoutFirstIndex();
    const embedder: Embedder = { embed: async () => undefined };

    await expect(
      loadYear({ pool: failing, embedder }, rows.slice(0, 5), { now: YEAR_START }),
    ).rejects.toThrow('the year is not loaded');
    expect(await vectorIndexes()).toHaveLength(1);
    expect(log).toHaveBeenCalledWith('Could not make a vector index again (Error)');
    log.mockRestore();
  });

  databaseTest('fails when a save is refused', async () => {
    const memories = {
      save: async () => ({ refused: 'text', sentence: 'Not saved: it is too long.' }),
    } as unknown as Memories;
    const marked = rows.filter((row) => row.needsRealSave && row.replaces === undefined);

    await expect(
      loadYear({ pool, embedder: fakeEmbedder().embedder, memories }, marked.slice(0, 1), {
        now: YEAR_START,
      }),
    ).rejects.toThrow('was refused. Not saved: it is too long.');
  });

  databaseTest('refuses a schema that already holds memories', async () => {
    await insertTestMemory(pool);

    await expect(
      loadYear({ pool, embedder: fakeEmbedder().embedder }, rows, { now: YEAR_START }),
    ).rejects.toThrow('already holds memories');
    expect(await vectorIndexes()).toHaveLength(2);
  });
});
