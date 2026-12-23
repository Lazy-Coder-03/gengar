import { Pool } from 'pg';
import { buildApp } from './app.ts';
import { databaseUrlFrom, portFrom } from './config.ts';
import { applyMigrations } from './migrate.ts';
import { createStore } from './store.ts';

const pool = new Pool({ connectionString: databaseUrlFrom(process.env.GENGAR_DATABASE_URL) });
// Without a listener a lost idle connection ends the process. The pool opens a new one when needed.
pool.on('error', (error) => console.error(`Lost a database connection: ${error.message}`));

await applyMigrations(pool);
// No reply survives a restart, so one still marked running was cut off.
await createStore(pool).markRunningRepliesInterrupted();

const app = buildApp();
app.addHook('onClose', () => pool.end());

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => app.close());
}

// The tunnel runs on this machine, so nothing else needs to reach the server.
const address = await app.listen({ host: '127.0.0.1', port: portFrom(process.env.GENGAR_PORT) });
console.log(`Listening on ${address}`);
