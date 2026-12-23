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
