import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';

const TITLE = 'First meeting';

const FIRST_MESSAGE = [
  'I would like to get to know you: what you want from me, your work, the people who matter, your day, and how I should talk to you. I ask one question at a time.',
  'Say skip to any question, or leave and carry on later from the chat list on any device. Your other chats work as always. If you want none of it, open another chat: this one does not come back by itself. At the end I say back what I understood, and only what you keep there is saved.',
  'What should I call you?',
].join('\n\n');

const MESSAGE_AFTER_A_FINISHED_MEETING = [
  'Let us go through it again, one question at a time. Say skip to any question, or leave and carry on later from the chat list. At the end I say back what is new, and only what you keep there is saved.',
  'What has changed, or what do I have wrong about you?',
].join('\n\n');

export type MeetingState = {
  /** The first meeting has opened by itself or was started, also when its chat is gone. */
  wasOpened: boolean;
  unfinishedChatId: string | null;
  /** A finished meeting is among the chats that are still there. */
  wasFinished: boolean;
};

export type Meetings = {
  read(): Promise<MeetingState>;
  /** Gives the unfinished meeting, or a new one. */
  start(now: Date): Promise<string>;
  /** Gives the chat of the first meeting once, and undefined ever after. */
  claimOpening(now: Date): Promise<string | undefined>;
  isMeeting(chatId: string): Promise<boolean>;
  /** Undefined when the chat does not exist. `meeting` is null for a normal chat. */
  readChat(chatId: string): Promise<{ meeting: { isFinished: boolean } | null } | undefined>;
};

export function createMeetings({ pool }: { pool: Pool }): Meetings {
  return {
    read() {
      return readState(pool);
    },

    start(now) {
      return inTransaction(pool, async (client) => {
        await lockFirstMeeting(client);
        const { unfinishedChatId, wasFinished } = await readState(client);
        if (unfinishedChatId !== null) return unfinishedChatId;
        return insertMeeting(client, { wasFinished, now });
      });
    },

    claimOpening(now) {
      return inTransaction(pool, async (client) => {
        await lockFirstMeeting(client);
        const { wasOpened, wasFinished } = await readState(client);
        if (wasOpened) return undefined;
        return insertMeeting(client, { wasFinished, now });
      });
    },

    async isMeeting(chatId) {
      const { rowCount } = await pool.query(
        'select from chats where id = $1 and is_first_meeting',
        [chatId],
      );
      return rowCount === 1;
    },

    async readChat(chatId) {
      const { rows } = await pool.query(
        `select is_first_meeting as "isMeeting", meeting_finished_at is not null as "isFinished"
         from chats where id = $1`,
        [chatId],
      );
      if (!rows[0]) return undefined;
      const { isMeeting, isFinished } = rows[0];
      return { meeting: isMeeting ? { isFinished } : null };
    },
  };
}

/** Makes a second start or claim wait, and then find the chat of the first one. */
async function lockFirstMeeting(client: PoolClient): Promise<void> {
  await client.query('select from first_meeting for update');
}

async function readState(database: Pool | PoolClient): Promise<MeetingState> {
  const { rows } = await database.query(
    `select opened_at is not null as "wasOpened",
       (select id from chats where is_first_meeting and meeting_finished_at is null)
         as "unfinishedChatId",
       exists (select from chats where is_first_meeting and meeting_finished_at is not null)
         as "wasFinished"
     from first_meeting`,
  );
  return rows[0];
}

async function insertMeeting(
  client: PoolClient,
  { wasFinished, now }: { wasFinished: boolean; now: Date },
): Promise<string> {
  // With a title from the start, the chat is never given one by a paid call.
  const chat = await client.query(
    'insert into chats (title, is_first_meeting, created_at) values ($1, true, $2) returning id',
    [TITLE, now],
  );
  const chatId = chat.rows[0].id;
  await client.query(
    `insert into messages (chat_id, role, text, status, created_at, finished_at)
     values ($1, 'assistant', $2, 'done', $3, $3)`,
    [chatId, wasFinished ? MESSAGE_AFTER_A_FINISHED_MEETING : FIRST_MESSAGE, now],
  );
  await client.query('update first_meeting set opened_at = coalesce(opened_at, $1)', [now]);
  return chatId;
}
