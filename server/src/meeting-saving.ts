import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import type { MeetingPoint } from './meeting-lists.ts';
import type { Origin, Refusal } from './memory.ts';
import { replaceInside } from './memory-changes.ts';
import { lockAgainstForgetting } from './memory-forgetting.ts';
import { secretRefusal } from './memory-origin.ts';
import { createSaveInside, lockMemories, lockText, RefusedError } from './memory-save.ts';
import { ChatNotFoundError } from './store.ts';

export type SavingRefusal = {
  refused: 'no_meeting' | 'no_list' | 'reply_runs' | 'newer_list' | 'unknown_point' | 'point';
  /** Says why, in plain words for the owner. */
  sentence: string;
  /** The point that was refused. Only with `point`. */
  pointId?: string;
};

type SavedList = { savedCount: number; isRepeat: boolean };

export type MeetingSaving = {
  /**
   * Makes each kept point of a list a memory and finishes the meeting, or saves nothing. A list
   * that was saved before is not saved again, whatever is kept now. Throws `ChatNotFoundError`.
   */
  save(
    chatId: string,
    listId: string,
    kept: string[],
    now: Date,
  ): Promise<SavedList | SavingRefusal>;
};

const NO_MEETING: SavingRefusal = {
  refused: 'no_meeting',
  sentence: 'Not saved: this chat is no meeting.',
};
const NO_LIST: SavingRefusal = {
  refused: 'no_list',
  sentence: 'Not saved: this meeting has no such list.',
};
const REPLY_RUNS: SavingRefusal = {
  refused: 'reply_runs',
  sentence: 'Not saved: a reply is running in this chat. Wait for its end.',
};
const NEWER_LIST: SavingRefusal = {
  refused: 'newer_list',
  sentence: 'Not saved: a newer list has come. Read it, then save.',
};
const UNKNOWN_POINT: SavingRefusal = {
  refused: 'unknown_point',
  sentence: 'Not saved: a kept point is not in this list.',
};

// The sentences of a save speak to the agent. These speak to the owner, who sees the text alone.
const FORGOTTEN_SENTENCE =
  'Not saved: you deleted or corrected a memory from the message behind this point. Leave it out, or say it again below.';
const SECRET_SENTENCE =
  'Not saved: this point reads as a secret, and secrets are never kept as a memory. Leave it out.';

/** Ends the transaction, so that no point saved before this one stays. */
class PointRefusedError extends Error {
  readonly refusal: SavingRefusal;

  constructor(pointId: string, { refused, sentence }: Refusal) {
    super('A point was refused');
    this.refusal = { refused: 'point', pointId, sentence };
    if (refused === 'forgotten_message') this.refusal.sentence = FORGOTTEN_SENTENCE;
    if (refused === 'secret') this.refusal.sentence = SECRET_SENTENCE;
  }
}

export function createMeetingSaving({
  pool,
  fillMissingVectors,
}: {
  pool: Pool;
  /** Started after a save and not waited for, so it must never reject. */
  fillMissingVectors: () => Promise<void>;
}): MeetingSaving {
  return {
    async save(chatId, listId, kept, now) {
      let saved: SavedList | SavingRefusal;
      try {
        saved = await inTransaction(pool, (client) =>
          saveList(client, { chatId, listId, kept, now }),
        );
      } catch (error) {
        if (error instanceof PointRefusedError) return error.refusal;
        throw error;
      }
      if (!('refused' in saved) && !saved.isRepeat && saved.savedCount > 0) fillMissingVectors();
      return saved;
    },
  };
}

type StoredList = {
  replyId: string;
  sessionId: string;
  callId: string | null;
  points: MeetingPoint[];
  /** Null until the list is saved. */
  savedCount: number | null;
  isNewest: boolean;
};

async function saveList(
  client: PoolClient,
  { chatId, listId, kept, now }: { chatId: string; listId: string; kept: string[]; now: Date },
): Promise<SavedList | SavingRefusal> {
  await lockMessagesAndChat(client, chatId);
  // Read after the locks, because a reply or another press may have changed them until then.
  const { isMeeting, hasRunningReply } = await readChat(client, chatId);
  if (!isMeeting) return NO_MEETING;
  const list = await readList(client, chatId, listId);
  if (!list) return NO_LIST;
  // First of all, since the answer to the press that saved it may have been lost.
  if (list.savedCount !== null) return { savedCount: list.savedCount, isRepeat: true };
  if (hasRunningReply) return REPLY_RUNS;
  if (!list.isNewest) return NEWER_LIST;
  const pointIds = list.points.map(({ id }) => id);
  if (!kept.every((id) => pointIds.includes(id))) return UNKNOWN_POINT;

  const keptPoints = list.points.filter(({ id }) => kept.includes(id));
  const { replyId, sessionId, callId } = list;
  await savePoints(client, keptPoints, { chatId, replyId, sessionId }, now, callId ?? undefined);
  await client.query('update meeting_lists set saved_at = $2, saved_count = $3 where id = $1', [
    listId,
    now,
    keptPoints.length,
  ]);
  await client.query(
    'update chats set meeting_finished_at = coalesce(meeting_finished_at, $2) where id = $1',
    [chatId, now],
  );
  return { savedCount: keptPoints.length, isRepeat: false };
}

/**
 * All messages and then the chat, as a delete of the chat locks them, so that the two cannot
 * deadlock. The sources of the memories and the records of the saves refer to them.
 */
async function lockMessagesAndChat(client: PoolClient, chatId: string): Promise<void> {
  await client.query('select from messages where chat_id = $1 order by id for key share', [chatId]);
  await client.query('select from chats where id = $1 for no key update', [chatId]);
}

async function readChat(
  client: PoolClient,
  chatId: string,
): Promise<{ isMeeting: boolean; hasRunningReply: boolean }> {
  const { rows } = await client.query(
    `select is_first_meeting as "isMeeting",
       exists (select from messages where chat_id = $1 and status = 'running') as "hasRunningReply"
     from chats where id = $1`,
    [chatId],
  );
  if (!rows[0]) throw new ChatNotFoundError(`Chat ${chatId} does not exist`);
  return rows[0];
}

async function readList(
  client: PoolClient,
  chatId: string,
  listId: string,
): Promise<StoredList | undefined> {
  const { rows } = await client.query<StoredList>(
    `select reply_id as "replyId", session_id as "sessionId", call_id as "callId", points,
       saved_count as "savedCount",
       id = (select max(id) from meeting_lists where chat_id = $1) as "isNewest"
     from meeting_lists where chat_id = $1 and id = $2`,
    [chatId, listId],
  );
  return rows[0];
}

const saveInside = createSaveInside(replaceInside);

/**
 * Each point is saved by the steps of every other save, which take its locks one by one. All of them
 * are taken here before, each kind in the order in which every other change takes it.
 */
async function savePoints(
  client: PoolClient,
  points: MeetingPoint[],
  origin: Origin,
  now: Date,
  callId: string | undefined,
): Promise<void> {
  const texts = points.map(({ text }) => text);
  await lockTexts(client, texts);
  const replaces = points.flatMap((point) => point.replaces);
  const locked = await lockMemories(client, { texts, links: [], replaces });
  const sourceIds = points.map(({ sourceMessageId }) => sourceMessageId);
  await lockAgainstForgetting(client, sourceIds);

  // One with the text of a kept point is what the owner keeps, so no other point replaces it.
  const replaceable = locked.filter(({ isCurrent, isEqual }) => isCurrent && !isEqual);
  const replaceableIds = replaceable.map(({ id }) => id);
  const namedIds = new Set<string>();
  for (const point of points) {
    // The owner confirmed the text, so a memory that is gone or replaced by now refuses nothing.
    const replaced = point.replaces.filter(
      (id) => replaceableIds.includes(id) && !namedIds.has(id),
    );
    for (const id of point.replaces) namedIds.add(id);
    await savePoint(client, { ...point, replaces: replaced }, origin, now, callId);
  }
}

/** In the order of the texts, as an undo locks them, so that the two cannot wait for each other. */
async function lockTexts(client: PoolClient, texts: string[]): Promise<void> {
  const { rows } = await client.query<{ text: string }>(
    'select text from unnest($1::text[]) as text order by text',
    [texts],
  );
  for (const { text } of rows) await lockText(client, text);
}

/** The proposal has checked the point. Only the rule against secrets may know more by now. */
async function savePoint(
  client: PoolClient,
  point: MeetingPoint,
  origin: Origin,
  now: Date,
  callId: string | undefined,
): Promise<void> {
  const { text, subjects, searchWords, sourceMessageId } = point;
  const secret = secretRefusal(text, [...subjects, searchWords]);
  if (secret) throw new PointRefusedError(point.id, secret);
  const checked = { text, subjects, searchWords, sourceMessageId, leftOut: [] };
  try {
    await saveInside(client, point, checked, origin, now, { callId, pointId: point.id });
  } catch (error) {
    if (error instanceof RefusedError) throw new PointRefusedError(point.id, error.refusal);
    throw error;
  }
}
