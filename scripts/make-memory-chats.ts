// Makes two chats with invented memories in a development database, to look at on the page:
//   GENGAR_DATABASE_URL=postgres://gengar@127.0.0.1:55432/gengar node scripts/make-memory-chats.ts
// The server must have started on that database once, since its start applies the migrations. An
// address with a socket, as the live service has, is refused. Only the ids of the chats are printed.
import { createDatabasePool } from '../server/src/database.ts';
import { makeMemoryChats } from '../server/src/memory-chats.ts';

const url = process.env.GENGAR_DATABASE_URL;
if (!url) throw new Error('GENGAR_DATABASE_URL is not set');

const pool = createDatabasePool(url);
const { manyMemoriesChatId, savesChatId } = await makeMemoryChats(pool);
await pool.end();
console.log(
  `Chat ${manyMemoriesChatId} has 200 memories, and chat ${savesChatId} has one save of each kind.`,
);
