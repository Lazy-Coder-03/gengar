import { randomBytes, randomUUID } from 'node:crypto';
import { Client, type Pool } from 'pg';
import type { NewMemory, Origin } from './memory.ts';
import { createMemoryParts } from './memory-parts.ts';
import { createStore, type Store } from './store.ts';

const MANY_MEMORIES = 200;

/** The ids of the two chats. */
export type MemoryChats = { manyMemoriesChatId: string; savesChatId: string };

type SavingChat = {
  origin: Origin;
  /** Saves as the agent does, in a step of the reply. */
  save(text: string, members?: Partial<NewMemory>): Promise<{ memoryId: string; saveId: string }>;
  end(): Promise<void>;
};

/**
 * Makes two chats with invented memories, for a look at the page and for its browser tests: one with
 * 200 memories, and one with a new memory, one in place of another, one with a suggested pin and one
 * that is undone. The database must have all migrations.
 */
export async function makeMemoryChats(pool: Pool): Promise<MemoryChats> {
  refuseSocket(pool);
  const store = createStore(pool);
  const { memories } = createMemoryParts(pool);
  // Two calls share no memory, since an equal text would be a repeat.
  const mark = randomLetters();

  const manyMemories = await startSavingChat(pool, store, memories, `Remember the garden ${mark}`);
  for (let number = 1; number <= MANY_MEMORIES; number += 1) {
    await manyMemories.save(`Bed ${number} of the garden ${mark} has ferns`);
  }
  await manyMemories.end();

  const saves = await startSavingChat(pool, store, memories, `Remember my trips ${mark}`);
  await saves.save(`Likes the night train ${mark}`);
  const replaced = await saves.save(`Stays by the lake ${mark}`);
  await saves.save(`Stays in the hills ${mark}`, { replaces: [replaced.memoryId] });
  await saves.save(`Never flies ${mark}`, { suggestPin: true });
  const undone = await saves.save(`Travels in winter ${mark}`);
  const refusal = await memories.undo(undone.memoryId, undone.saveId, new Date());
  if (refusal) throw new Error(refusal.sentence);
  await saves.end();

  return { manyMemoriesChatId: manyMemories.origin.chatId, savesChatId: saves.origin.chatId };
}

/** The live service reaches its database over a socket, and nothing invented may get in there. */
function refuseSocket(pool: Pool): void {
  // Only works out the address, from the URL and the environment as the pool does, and connects to
  // nothing.
  const { host } = new Client(pool.options);
  if (host.startsWith('/')) {
    throw new Error('No chats were made: the database address is a socket, as the live one is');
  }
}

/** Letters alone, because digits among them could read as a secret, which no memory may hold. */
function randomLetters(): string {
  const firstLetter = 'a'.charCodeAt(0);
  const letters = [...randomBytes(10)].map((byte) =>
    String.fromCharCode(firstLetter + (byte % 26)),
  );
  return letters.join('');
}

/** A new chat with one message of the owner and the reply that runs. */
async function startSavingChat(
  pool: Pool,
  store: Store,
  memories: ReturnType<typeof createMemoryParts>['memories'],
  message: string,
): Promise<SavingChat> {
  const chatId = await store.createChat();
  const { replyId, newSessionId } = await store.startReply({
    chatId,
    text: message,
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'medium',
  });
  const origin = { chatId, replyId, sessionId: newSessionId ?? '' };

  return {
    origin,
    async save(text, members = {}) {
      const input: NewMemory = {
        text,
        kind: 'person',
        subjects: [],
        searchWords: '',
        quote: message,
        ...members,
      };
      const callId = `toolu_${randomUUID()}`;
      const { toolCallId } = await store.startToolCall({
        replyId,
        callId,
        name: 'mcp__memory__remember',
        input,
        textPosition: 0,
      });
      const saved = await memories.save(input, origin, new Date(), callId);
      if ('refused' in saved) throw new Error(saved.sentence);
      const { memory, isRepeat, leftOut } = saved;
      // As the tool `remember` answers. Its file loads the Agent SDK, so it is not used here.
      const result = JSON.stringify({
        memory: { id: memory.id, text: memory.text, kind: memory.kind },
        isRepeat,
        replaced: input.replaces ?? [],
        closeTo: [],
        leftOut,
      });
      await store.finishToolCall({ toolCallId, status: 'done', result });
      const { rows } = await pool.query<{ id: string }>(
        'select id from memory_saves where reply_id = $1 and call_id = $2',
        [replyId, callId],
      );
      const [record] = rows;
      if (!record) throw new Error('The save left no record');
      return { memoryId: memory.id, saveId: record.id };
    },
    async end() {
      await store.appendReplyText(replyId, 'I will remember that.');
      await store.finishReply({ replyId, status: 'done' });
    },
  };
}
