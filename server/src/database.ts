import { Pool } from 'pg';
import { errorKind } from './replies.ts';

const CONNECT_LIMIT_MILLISECONDS = 5_000;
const QUERY_LIMIT_MILLISECONDS = 10_000;

/**
 * A database that hangs answers with an error after the limits, so no save, stop or shutdown waits
 * for it forever. A connection whose query ran into its limit is closed and not used again.
 */
export function createDatabasePool(
  url: string,
  limits: {
    connectMilliseconds?: number;
    /** 0 is no limit. */
    queryMilliseconds?: number;
  } = {},
): Pool {
  const pool = new Pool({
    connectionString: url,
    connectionTimeoutMillis: limits.connectMilliseconds ?? CONNECT_LIMIT_MILLISECONDS,
    query_timeout: limits.queryMilliseconds ?? QUERY_LIMIT_MILLISECONDS,
    // Closing an idle connection waits for the database, which must not keep the process alive.
    allowExitOnIdle: true,
  });
  // Without a listener a lost idle connection ends the process. The pool opens a new one when needed.
  pool.on('error', (error) => console.error(`Lost a database connection (${errorKind(error)})`));
  return pool;
}
