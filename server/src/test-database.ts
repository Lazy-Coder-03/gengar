import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';

export function testDatabaseUrlFrom(environment: {
  CI?: string;
  TEST_DATABASE_URL?: string;
}): string | undefined {
  if (environment.TEST_DATABASE_URL) return environment.TEST_DATABASE_URL;
  if (environment.CI) throw new Error('TEST_DATABASE_URL must be set on CI');
  console.warn('Database tests skipped: run `npm run db:start` and set TEST_DATABASE_URL');
  return undefined;
}

// A schema of its own keeps each test away from other tests and from the database's own tables.
export async function createTestSchema(
  url: string,
): Promise<{ pool: Pool; drop: () => Promise<void> }> {
  const schema = `test_${randomBytes(8).toString('hex')}`;
  const pool = new Pool({ connectionString: url, options: `-c search_path=${schema}` });
  await pool.query(`create schema ${schema}`);
  return {
    pool,
    drop: async () => {
      await pool.query(`drop schema ${schema} cascade`);
      await pool.end();
    },
  };
}

/** The tables with a row whose text holds these words. */
export async function tablesWith(pool: Pool, words: string): Promise<string[]> {
  const { rows } = await pool.query(
    "select table_name as name from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE'",
  );
  if (rows.length <= 10) throw new Error('The tables of the schema were not read');
  const holding: string[] = [];
  for (const { name } of rows) {
    const found = await pool.query(
      `select from "${name}" as entry where strpos(entry::text, $1) > 0`,
      [words],
    );
    if (found.rowCount !== 0) holding.push(name);
  }
  return holding;
}
