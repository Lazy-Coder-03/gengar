import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import type { MemoryKind, NewMemory, Origin, Refusal } from './memory.ts';
import {
  cleanSearchWords,
  cleanSubjects,
  cleanWholeText,
  findSource,
  holdsOtherText,
  lockSourcesAndReply,
  NO_SOURCE,
  secretRefusal,
  subjectsInText,
} from './memory-origin.ts';
import { isMemoryId, UNKNOWN_MEMORY } from './memory-save.ts';

export const MOST_POINTS = 30;

/** What the agent proposes to remember. */
export type NewPoint = Omit<NewMemory, 'endsOn' | 'links'>;

/** As it is stored. It never changes, so what the owner saw is what is saved. */
export type MeetingPoint = {
  id: string;
  text: string;
  kind: MemoryKind;
  subjects: string[];
  searchWords: string;
  /** The ids of the memories that this one would replace. */
  replaces: string[];
  suggestPin: boolean;
  sourceMessageId: string;
};

export type ListRefusal = {
  refused: Refusal['refused'] | 'too_many' | 'open_list' | 'no_meeting' | 'reply_ended';
  /** Says why, in plain words and without any of the proposed ones. */
  sentence: string;
};

/** A list as the page shows it. */
export type CurrentList = {
  id: string;
  points: { id: string; text: string; replaces: { id: string; text: string }[] }[];
};

export type MeetingLists = {
  /**
   * Stores the whole list, or refuses all of it. `missingTexts` are those of the unsaved list
   * before that the new one does not hold. When that list is from before a clear, the chat then
   * counts as one with text of others again.
   */
  propose(
    origin: Origin,
    callId: string | undefined,
    points: NewPoint[],
    now: Date,
  ): Promise<{ missingTexts: string[] } | ListRefusal>;
  /** The newest list of the chat, or null when there is none or it was saved. */
  current(chatId: string): Promise<CurrentList | null>;
};

export function createMeetingLists({ pool }: { pool: Pool }): MeetingLists {
  return {
    propose(origin, callId, points, now) {
      return inTransaction(pool, (client) => proposeInside(client, origin, callId, points, now));
    },

    async current(chatId) {
      const { rows } = await pool.query<{ id: string; points: MeetingPoint[]; isSaved: boolean }>(
        `select id, points, saved_at is not null as "isSaved" from meeting_lists
         where chat_id = $1 order by id desc limit 1`,
        [chatId],
      );
      const newest = rows[0];
      if (!newest || newest.isSaved) return null;
      const replaced = await currentMemories(
        pool,
        newest.points.flatMap(({ replaces }) => replaces),
      );
      const points = newest.points.map(({ id, text, replaces }) => ({
        id,
        text,
        replaces: replaced.filter((memory) => replaces.includes(memory.id)),
      }));
      return { id: newest.id, points };
    },
  };
}

async function proposeInside(
  client: PoolClient,
  origin: Origin,
  callId: string | undefined,
  points: NewPoint[],
  now: Date,
): Promise<{ missingTexts: string[] } | ListRefusal> {
  if (points.length > MOST_POINTS) {
    return refusal(
      'too_many',
      `it has more than ${MOST_POINTS} points. Join some or leave some out.`,
    );
  }
  // This mark of a chat never changes, so it needs no lock.
  const { rowCount } = await client.query('select from chats where id = $1 and is_first_meeting', [
    origin.chatId,
  ]);
  if (rowCount !== 1) return refusal('no_meeting', 'this chat is no meeting.');
  // Nothing is locked while the points are compared. The text of a message never changes.
  const checked: Omit<MeetingPoint, 'id'>[] = [];
  for (const [index, point] of points.entries()) {
    const result = await checkPoint(client, point, origin.chatId);
    if ('refused' in result) {
      const sentence = `No list was made, because of point ${index + 1}. ${result.sentence}`;
      return { ...result, sentence };
    }
    checked.push(result);
  }
  // The messages before the chat, as a delete of the chat does, so the two cannot deadlock.
  const sourceIds = checked.map(({ sourceMessageId }) => sourceMessageId);
  if (!(await lockSourcesAndReply(client, sourceIds, origin))) {
    return refusal('reply_ended', 'the reply that asked for it has ended.');
  }
  const hasOtherText = await holdsOtherText(client, origin.chatId);
  const kept = hasOtherText ? checked.map(withoutHiddenWords) : checked;

  const { rows: before } = await client.query<{
    points: MeetingPoint[];
    isSaved: boolean;
    isCleared: boolean;
  }>(
    `select points, saved_at is not null as "isSaved",
       exists (select from messages where chat_id = $1 and role = 'clear' and id > reply_id)
         as "isCleared"
     from meeting_lists where chat_id = $1 order by id`,
    [origin.chatId],
  );
  const newest = before.at(-1);
  const openPoints = newest && !newest.isSaved ? newest.points : [];
  if (points.length === 0 && openPoints.length > 0) {
    return refusal(
      'open_list',
      'the owner still has a list that is not saved. Call again with every point that still holds, word for word.',
    );
  }
  const unsavedPoints = before.filter(({ isSaved }) => !isSaved).flatMap((list) => list.points);
  await client.query(
    `insert into meeting_lists (chat_id, reply_id, call_id, session_id, points, created_at)
     values ($1, $2, $3, $4, $5, $6)`,
    [
      origin.chatId,
      origin.replyId,
      callId,
      origin.sessionId,
      JSON.stringify(withIds(kept, unsavedPoints)),
      now,
    ],
  );
  const texts = kept.map(({ text }) => text);
  const openTexts = openPoints.map(({ text }) => text);
  const missingTexts = openTexts.filter((text) => !texts.includes(text));
  // The session since the clear does not know these texts, and a file may have worded them.
  if (missingTexts.length > 0 && newest?.isCleared) {
    await client.query('update chats set has_other_text = true where id = $1', [origin.chatId]);
  }
  return { missingTexts };
}

async function checkPoint(
  client: PoolClient,
  point: NewPoint,
  chatId: string,
): Promise<Omit<MeetingPoint, 'id'> | Refusal> {
  const text = cleanWholeText(point.text);
  if (typeof text !== 'string') return text;
  const subjects = cleanSubjects(point.subjects);
  const searchWords = cleanSearchWords(point.searchWords);
  const secret = secretRefusal(text, [...subjects, searchWords]);
  if (secret) return secret;
  const source = await findSource(client, point.quote, chatId);
  if (!source) return NO_SOURCE;
  const replaces = [...new Set(point.replaces)];
  if ((await currentMemories(client, replaces)).length < replaces.length) return UNKNOWN_MEMORY;
  return {
    text,
    kind: point.kind,
    subjects,
    searchWords,
    replaces,
    suggestPin: point.suggestPin === true,
    sourceMessageId: source.id,
  };
}

/** The page shows only the text, so beside text of others nothing else may add words to it. */
function withoutHiddenWords(point: Omit<MeetingPoint, 'id'>): Omit<MeetingPoint, 'id'> {
  return { ...point, subjects: subjectsInText(point.text, point.subjects), searchWords: '' };
}

/** A point with the text of an earlier one takes over its id, so the page keeps its tick. */
function withIds(points: Omit<MeetingPoint, 'id'>[], earlier: MeetingPoint[]): MeetingPoint[] {
  const idsByText = new Map(earlier.map(({ text, id }) => [text, id]));
  return points.map((point) => {
    const id = idsByText.get(point.text) ?? randomUUID();
    // A second point with the same text gets an id of its own.
    idsByText.delete(point.text);
    return { id, ...point };
  });
}

/** Without those that do not exist or were replaced. */
async function currentMemories(
  database: Pool | PoolClient,
  ids: string[],
): Promise<{ id: string; text: string }[]> {
  const { rows } = await database.query<{ id: string; text: string }>(
    'select id, text from memories where id = any($1::bigint[]) and replaced_at is null order by id',
    [ids.filter(isMemoryId)],
  );
  return rows;
}

function refusal(refused: ListRefusal['refused'], reason: string): ListRefusal {
  return { refused, sentence: `No list was made: ${reason}` };
}
