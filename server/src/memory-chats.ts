import { randomBytes, randomUUID } from 'node:crypto';
import { Client, type Pool } from 'pg';
import type { MemoryKind, NewMemory, Origin } from './memory.ts';
import { createMemoryParts } from './memory-parts.ts';
import { createStore, type Store } from './store.ts';

const MANY_MEMORIES = 200;
const KINDS: MemoryKind[] = ['person', 'project', 'preference', 'plan', 'decision'];
// Nine for the five kinds, so that each of the nine comes with every kind.
const TOPICS = [
  ['Ferns', 'Shade'],
  ['Ferns'],
  ['Roses'],
  ['Herbs', 'Kitchen'],
  ['Compost'],
  ['Tools'],
  ['Ponds', 'Ferns'],
  [],
  ['Roses', 'Tools'],
];
const LEARNED_OVER_MILLISECONDS = 10 * 7 * 24 * 60 * 60 * 1000;

/** The ids of the two chats. */
export type MemoryChats = { manyMemoriesChatId: string; savesChatId: string };

type SavingChat = {
  origin: Origin;
  /** Saves as the agent does, in a step of the reply. */
  save(
    text: string,
    members?: Partial<NewMemory>,
    savedAt?: Date,
  ): Promise<{ memoryId: string; saveId: string }>;
  end(): Promise<void>;
};

/**
 * Makes two chats with invented memories, for a look at the page and for its browser tests: one with
 * 200 memories that fill every group of the list and the map, and one with a new memory, one in place
 * of another, one with a suggested pin and one that is undone. The database must have all migrations.
 */
export async function makeMemoryChats(pool: Pool): Promise<MemoryChats> {
  refuseSocket(pool);
  const store = createStore(pool);
  const { memories } = createMemoryParts(pool);
  // Two calls share no memory, since an equal text would be a repeat.
  const mark = randomLetters();

  const manyMemories = await startSavingChat(pool, store, memories, `Remember the garden ${mark}`);
  const ids = await saveManyMemories(manyMemories, mark);
  await manyMemories.end();
  await useSome(pool, ids);
  for (const id of ids.slice(-2)) {
    const refusal = await memories.setPinned(id, true, new Date());
    if (refusal) throw new Error(refusal.sentence);
  }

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

/** Learned one after the other over ten weeks. Gives their ids, the oldest first. */
async function saveManyMemories(chat: SavingChat, mark: string): Promise<string[]> {
  const now = Date.now();
  const ids: string[] = [];
  for (let number = 1; number <= MANY_MEMORIES; number += 1) {
    const age = LEARNED_OVER_MILLISECONDS * ((MANY_MEMORIES - number) / MANY_MEMORIES);
    // Every eighth is linked with the one before it.
    const links = number % 8 === 0 ? ids.slice(-1) : [];
    const { memoryId } = await chat.save(
      `Bed ${number} of the garden ${mark} has ferns`,
      { kind: KINDS[number % KINDS.length], subjects: TOPICS[number % TOPICS.length], links },
      new Date(now - age),
    );
    ids.push(memoryId);
  }
  return ids;
}

/** Counts uses for every fourth, as replies that rest on it do. Without a use none is strong. */
async function useSome(pool: Pool, ids: string[]): Promise<void> {
  const used = ids.filter((_, index) => index % 4 === 0);
  await pool.query(
    'update memories set use_count = 2, last_used_at = now() where id = any($1::bigint[])',
    [used],
  );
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
    async save(text, members = {}, savedAt = new Date()) {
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
        input: { notStored: 'fact' },
        textPosition: 0,
      });
      const saved = await memories.save(input, origin, savedAt, callId);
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
