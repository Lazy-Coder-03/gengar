import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';

const MIGRATIONS_DIRECTORY = join(import.meta.dirname, '../migrations');

// Any fixed number works, as long as nothing else in this database locks the same one. The schema
// is the lock's other half, since the tests migrate many of them side by side.
const MIGRATION_LOCK = 4310;

export async function applyMigrations(
  pool: Pool,
  directory = MIGRATIONS_DIRECTORY,
): Promise<string[]> {
  const fileNames = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock($1, hashtext(coalesce(current_schema(), '')))", [
      MIGRATION_LOCK,
    ]);
    await client.query(
      `create table if not exists schema_migrations (
        name text primary key,
        applied_at timestamptz not null default now()
      )`,
    );
    const recorded = await client.query('select name from schema_migrations');
    const recordedNames = new Set(recorded.rows.map((row) => row.name));
    const newNames = fileNames.filter((name) => !recordedNames.has(name));

    for (const name of newNames) {
      const sql = await readFile(join(directory, name), 'utf8');
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into schema_migrations (name) values ($1)', [name]);
      await client.query('commit');
    }
    return newNames;
  } finally {
    // Closing the connection frees the lock and rolls back a migration that failed.
    client.release(true);
  }
}
