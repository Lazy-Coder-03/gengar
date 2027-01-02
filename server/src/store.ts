import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './database.ts';
import {
  type ChatMemories,
  type ConfirmedMemories,
  deleteMemoriesOfChat,
  readChatMemories,
} from './memory-delete.ts';
import { type MemorySave, readMemorySaves } from './memory-saves.ts';
import { COMPACTION_NAME, type ContextUse, type ModelChoice, type ModelTotals } from './model.ts';

export type ReplyStatus = 'running' | 'done' | 'stopped' | 'failed' | 'interrupted';

export type ChatSummary = {
  id: string;
  /** Null until the chat has one. */
  title: string | null;
  firstWords: string;
  /** Its first message has at least one file and no text but blanks. */
  beganWithFilesAlone: boolean;
  hasRunningReply: boolean;
  createdAt: Date;
};

/** The start of the chat's first message and of its first finished reply. */
export type TitleSource = { userText: string; fileNames: string[]; replyText: string };

/** Only replies have a status, an error, a model, an effort, a cost, a context use, events and tool calls. */
export type ChatMessage = {
  id: string;
  /** `clear` marks where the chat was cleared. It has no text. */
  role: 'user' | 'assistant' | 'clear';
  text: string;
  status: ReplyStatus | null;
  error: string | null;
  model: string | null;
  effort: string | null;
  /** An estimate for a reply that ended without a result of the agent. */
  costUsd: number | null;
  /** The tokens of the reply's model calls together. The input is in three parts. Null with an estimate. */
  usage: Omit<ModelTotals, 'costUsd'> | null;
  /** What the model's session held at the end of the reply. */
  contextUse: ContextUse | null;
  /** The last event already in `text`, `toolCalls` and `commands`. */
  lastEventNumber: number | null;
  /** The id the page gave a user message. Null on all others, and on messages stored without one. */
  sendId: string | null;
  createdAt: Date;
  /** In the order they were saved. */
  toolCalls: ToolCallSummary[];
  /** The commands this reply asked for that the server itself decided on, oldest first. */
  commands: Command[];
  /** The files sent with a user message, in the order they were saved. Empty on all others. */
  files: FileSummary[];
};

export type FileSummary = { id: string; name: string; mediaType: string; sizeBytes: number };

/** A file of a message that is being sent, for the model. */
export type SentFile = { name: string; mediaType: string; bytes: Buffer };

export type EarlierMessage = { role: 'user' | 'assistant'; text: string; fileNames: string[] };

/** The longest input and result text a summary holds. The rows keep all of it. */
export const SHOWN_CHARACTERS = 2_000;

export type ToolCallSummary = {
  id: string;
  parentToolCallId: string | null;
  name: string;
  status: 'running' | 'done' | 'failed' | 'interrupted' | 'taken_back';
  /**
   * An index into the reply's text as a JavaScript string: `text.slice(0, textPosition)` came
   * before the call.
   */
  textPosition: number;
  /** The start of the input's JSON text, so not always whole JSON. */
  inputText: string;
  isInputCut: boolean;
  result: string | null;
  isResultCut: boolean;
};

/** One tool call with all that is stored of its input and result. */
export type ToolCall = {
  id: string;
  replyId: string;
  parentToolCallId: string | null;
  name: string;
  status: ToolCallSummary['status'];
  input: unknown;
  result: string | null;
};

/** Selects a `ToolCallSummary` from `tool_calls`. The ids are text, as every id the server gives. */
export const TOOL_CALL_SUMMARY_COLUMNS = `
  id::text as id,
  parent_tool_call_id::text as "parentToolCallId",
  name,
  status,
  text_position as "textPosition",
  left(input::text, ${SHOWN_CHARACTERS}) as "inputText",
  length(left(input::text, ${SHOWN_CHARACTERS + 1})) > ${SHOWN_CHARACTERS} as "isInputCut",
  left(result, ${SHOWN_CHARACTERS}) as result,
  coalesce(length(left(result, ${SHOWN_CHARACTERS + 1})) > ${SHOWN_CHARACTERS}, false) as "isResultCut"`;

/** Why a command waits for the user's decision. */
export type WaitsBecause =
  'sudo' | 'protected_service' | 'code_was_read' | 'delete' | 'send' | 'asked_by_agent';

export type Command = {
  id: string;
  /** The reply that asked for it. An allowed command is used by a later one. */
  replyId: string;
  /** The tool call that asked for it. Null when that call was never stored. */
  askedByToolCallId: string | null;
  command: string;
  /** The time limit the agent asked for, in milliseconds. Null when it named none. */
  timeout: number | null;
  status: 'waiting' | 'allowed' | 'denied' | 'used' | 'always_allowed';
  isSudo: boolean;
  protectedService: string | null;
  /** Null for a command that ran without asking. */
  waitsBecause: WaitsBecause | null;
  /** A sentence for the page. */
  warning: string | null;
  /** A sentence for the page. */
  cannotRunMessage: string | null;
  canAlwaysAllow: boolean;
  /**
   * Its text runs without asking in this chat, as things stand at the read. A removal makes it false
   * again, and so does code that the chat reads.
   */
  isAlwaysAllowed: boolean;
  /** What the command does, in plain words. Null until someone asked for it. */
  explanation: string | null;
  /** The tool call that used it. Null when it is not used, or when that call was never stored. */
  usedByToolCallId: string | null;
  /**
   * Why a command that waits in a run of a loop can no longer be allowed. Else null. `run_ended` is
   * that of a loop that goes on, such as one that was set again.
   */
  loopClosed: 'ended' | 'deleted' | 'run_ended' | null;
  createdAt: Date;
  decidedAt: Date | null;
};

/**
 * A command text that runs without asking, in every chat and every run of a loop that has read no
 * code.
 */
export type AlwaysAllowedCommand = { id: string; command: string; createdAt: Date };

/** A `Command` as the database gives it inside JSON. */
type CommandRow = Omit<
  Command,
  'warning' | 'cannotRunMessage' | 'canAlwaysAllow' | 'isAlwaysAllowed' | 'createdAt' | 'decidedAt'
> & {
  isTextListed: boolean;
  wasCodeRead: boolean;
  createdAt: string;
  decidedAt: string | null;
};

type EventKind =
  'text' | 'tool_call_started' | 'tool_call_finished' | 'command_waiting' | 'finished';

export type ReplyEvent = { number: number; kind: EventKind; payload: object };

type Session = { sessionId: string; totals: ModelTotals };

export class ChatNotFoundError extends Error {}
export class ChatBusyError extends Error {
  /** The reply stored as running. */
  readonly replyId: string;

  constructor(message: string, replyId: string) {
    super(message);
    this.replyId = replyId;
  }
}
export class ReplyEndedError extends Error {}
export class SendIdReusedError extends Error {}
export class NothingToCompactError extends Error {}
/** The chat is a run of a loop, which the owner neither writes in nor changes. */
export class RunChatError extends Error {}
/** The chat has a newer message than the one that the page knew as the last. */
export class ChatMovedOnError extends Error {}
/** Its message is for the page. */
export class PaidCallRefusedError extends Error {}
/** A file that is unknown, listed twice or already sent with a message. */
export class FileNotFreeError extends Error {}
/** Its message is for the page. */
export class FilesTooLargeError extends Error {}
export class CommandNotFoundError extends Error {}
/** The command was allowed or denied before. */
export class CommandDecidedError extends Error {
  /** The reply of its chat stored as running, which the lost answer to an approval can leave. */
  readonly runningReplyId: string | undefined;

  constructor(message: string, runningReplyId?: string) {
    super(message);
    this.runningReplyId = runningReplyId;
  }
}
/** Its message is for the page. */
export class CommandCannotRunError extends Error {}

// One new message can be as long.
const EARLIER_CHARACTERS = 100_000;

/** The text files of one message together. */
export const MESSAGE_TEXT_FILE_BYTES_LIMIT = 400_000;

/** The PDF files of a chat since its last clear, because the agent keeps them all in memory. */
export const CHAT_PDF_BYTES_LIMIT = 14 * 1024 * 1024;

const UNSENT_FILE_HOURS = 24;

const TITLE_SOURCE_CHARACTERS = 2_000;
// A reply that was cut before the model told any usage can have been paid for all the same.
const LEAST_ESTIMATE_USD = 0.01;

// What JavaScript's `trim` takes away, so that the list and the page agree on a text without words.
const BLANKS =
  '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a' +
  '\u2028\u2029\u202f\u205f\u3000\ufeff';

/** The waiting commands of one reply, because one message of the model can hold many calls. */
export const WAITING_COMMANDS_LIMIT = 10;

/** How long an allowed command may still run, because what it acts on can change. */
export const APPROVAL_MILLISECONDS = 5 * 60 * 1000;

// The messages of chat $1 that the model may still know.
const IS_AFTER_LAST_CLEAR = `id > coalesce(
  (select max(id) from messages where chat_id = $1 and role = 'clear'), 0
)`;

export type Store = {
  createChat(): Promise<string>;
  /** Gives the new file's id. Also removes the files that were not sent within a day. */
  saveFile(file: { mediaType: string; bytes: Buffer }, now: Date): Promise<string>;
  readFile(fileId: string): Promise<{ mediaType: string; bytes: Buffer } | undefined>;
  /** A message sent again with its `sendId` stores nothing and gives the first ids again. */
  startReply(input: {
    chatId: string;
    text: string;
    sendId: string;
    model: string;
    effort: string;
    /** Saved files that no message has yet, with the names to give them. */
    files?: { id: string; name: string }[];
    /** Why no paid call may start. A repeat is answered all the same. */
    refusal?: string;
  }): Promise<{
    userMessageId: string;
    replyId: string;
    sessionId: string | undefined;
    /** The id for the session this reply starts. Only in a chat without a session. */
    newSessionId: string | undefined;
    /** What a new session has to be told: empty for a repeat and in a chat with a session. */
    earlier: EarlierMessage[];
    /** In the order they were saved. Empty for a repeat. */
    files: SentFile[];
    isRepeat: boolean;
  }>;
  /**
   * Stores a running reply without a user message. It has the model and effort of the reply before
   * it, because another model would read the whole session again at full price.
   */
  startCompaction(
    chatId: string,
    asked?: { refusal?: string; lastMessageId?: string },
  ): Promise<ModelChoice & { replyId: string; sessionId: string }>;
  /**
   * Ends the chat's session and marks the place. Every message stays. The chat then counts as one
   * that has read no code and holds no other text. That of a run is refused: what it said after it
   * read code would else reach the next run.
   */
  clearChat(chatId: string, asked?: { lastMessageId?: string }): Promise<void>;
  /**
   * Marks that the chat reads code, before it does. False when this reply of the chat is not
   * running, and then nothing is marked.
   */
  noteCodeRead(input: { chatId: string; replyId: string }): Promise<boolean>;
  /**
   * Marks that the chat holds text the owner did not type, before that text arrives. False when this
   * reply of the chat is not running, and then nothing is marked.
   */
  noteOtherText(input: { chatId: string; replyId: string }): Promise<boolean>;
  /** Whether the chat may have read code since its last clear. */
  hasReadCode(chatId: string): Promise<boolean>;
  /**
   * The same for a reply that runs. Fails for one that ended, because a clear may have come since,
   * and the chat then says nothing of what that reply knows.
   */
  hasReadCodeWhileRunning(input: { chatId: string; replyId: string }): Promise<boolean>;
  /** Takes the chat out of the main list. False when there is no such chat. */
  archiveChat(chatId: string, now: Date): Promise<boolean>;
  /** False when there is no such chat. */
  unarchiveChat(chatId: string): Promise<boolean>;
  hasChat(chatId: string): Promise<boolean>;
  /** Whether it is the chat of a run of a loop. False when there is no such chat. */
  isRunChat(chatId: string): Promise<boolean>;
  /** The memories that a delete of the chat would take, and those that would stay. */
  readChatMemories(chatId: string): Promise<ChatMemories>;
  /** The saves that the chat made, the oldest first, as they stand now. */
  readMemorySaves(chatId: string): Promise<MemorySave[]>;
  /**
   * Deletes the chat with all that belongs to it, also the row of the run it may be. What it cost
   * stays, without the chat, and so do its sessions, until `forgetSession`. A chat with a running
   * reply is refused, and so is one whose memories to delete are not exactly those that `confirmed`
   * decides on. The chat of a run is refused until 7 days after the delete of its loop, since its cost
   * would else no longer count for the limit of the loop.
   */
  deleteChat(chatId: string, confirmed?: ConfirmedMemories): Promise<void>;
  /** The sessions of deleted chats, whose files may still be there. */
  listLeftSessions(): Promise<string[]>;
  forgetSession(sessionId: string): Promise<void>;
  appendReplyText(replyId: string, text: string): Promise<number>;
  startToolCall(input: {
    replyId: string;
    /** The model's own id of the call. */
    callId?: string;
    parentToolCallId?: string;
    name: string;
    input: unknown;
    textPosition: number;
  }): Promise<{ toolCallId: string; eventNumber: number }>;
  /** A finished call can still be `taken_back`. That keeps the result it had and stores no other. */
  finishToolCall(input: {
    toolCallId: string;
    status: 'done' | 'failed' | 'taken_back';
    result: string;
  }): Promise<number>;
  /** What a running reply has cost up to now. It counts only when the reply ends without a session. */
  saveCostSoFar(replyId: string, costUsd: number): Promise<void>;
  /** Without a session the reply's cost is an estimate, and the chat's totals stay as they are. */
  finishReply(input: {
    replyId: string;
    status: 'done' | 'stopped' | 'failed';
    error?: string;
    session?: Session;
    /** The last one, which may not have been stored. */
    costSoFarUsd?: number;
    contextUse?: ContextUse;
  }): Promise<number>;
  /** Each gets an estimate of its cost, as one that ends without a session. */
  markRunningRepliesInterrupted(): Promise<number>;
  /** Without the chats of the runs of loops. */
  listChats(): Promise<ChatSummary[]>;
  readChat(chatId: string): Promise<ChatMessage[] | undefined>;
  /** Undefined when the chat has a title already, or no finished reply yet. */
  readTitleSource(chatId: string): Promise<TitleSource | undefined>;
  /** The cost counts in the credit also when the call gave no title. */
  saveTitleCall(input: {
    chatId: string;
    title?: string;
    model: string;
    costUsd?: number;
  }): Promise<void>;
  /** What the replies and side calls that ended since then cost, in dollars. */
  readCostSince(start: Date): Promise<number>;
  readReply(replyId: string): Promise<{ chatId: string; status: ReplyStatus } | undefined>;
  readReplyEvents(replyId: string, after: number): Promise<ReplyEvent[]>;
  readToolCall(toolCallId: string): Promise<ToolCall | undefined>;
  /** Gives the id of the command that waits in this chat with the same input, if there is one. */
  addWaitingCommand(input: {
    chatId: string;
    replyId: string;
    callId: string;
    input: unknown;
    command: string;
    isSudo: boolean;
    protectedService: string | null;
    waitsBecause: WaitsBecause;
    /** The reply began to read code, also when the mark of its chat could not be stored. */
    isCodeNoted: boolean;
  }): Promise<{ commandId: string } | { refused: 'too_many_waiting' }>;
  /**
   * Allows a waiting command and stores a running reply without a user message, in which the agent
   * can run it. The reply has the model and effort of the one that asked. Every command marks that
   * its chat holds other text, and one asked for in a chat that had read code marks that again,
   * because the reply is told its text.
   */
  allowCommand(input: {
    commandId: string;
    /** The command's own chat. In another one it does not exist. */
    chatId: string;
    /**
     * Also lets the same command text run without asking from now on, in every chat that has read no
     * code. Refused in a chat that has.
     */
    alwaysAllow: boolean;
    /** Why no paid call may start. */
    refusal?: string;
    now: Date;
  }): Promise<
    ModelChoice & {
      replyId: string;
      chatId: string;
      sessionId: string | undefined;
      /** The id for the session this reply starts. Only in a chat without a session. */
      newSessionId: string | undefined;
      /** What a new session has to be told: empty in a chat with a session. */
      earlier: EarlierMessage[];
      command: string;
      /** Without its `description`. */
      input: unknown;
    }
  >;
  denyCommand(commandId: string, now: Date): Promise<void>;
  /** The text the call was given to run, and its chat. Undefined when there is no such step. */
  readStepCommand(
    toolCallId: string,
  ): Promise<{ chatId: string; name: string; command: unknown } | undefined>;
  /** Undefined when there is no such command. */
  readCommandText(commandId: string): Promise<{ chatId: string; command: string } | undefined>;
  /** What this exact command does. Undefined when nobody asked yet. */
  readExplanation(command: string): Promise<string | undefined>;
  /** The cost counts in the credit also when the call gave no explanation. */
  saveExplanationCall(input: {
    chatId: string;
    command: string;
    explanation?: string;
    model: string;
    costUsd?: number;
  }): Promise<void>;
  /** Undefined when there is no such command. */
  chatOfCommand(commandId: string): Promise<string | undefined>;
  /** Oldest first. */
  listAlwaysAllowedCommands(): Promise<AlwaysAllowedCommand[]>;
  /** The command text waits again from now on. False when there is no such entry. */
  removeAlwaysAllowedCommand(alwaysAllowedCommandId: string): Promise<boolean>;
  /** True when the user allowed this input in this chat a moment ago. Each approval counts once. */
  useApproval(input: {
    chatId: string;
    replyId: string;
    callId: string;
    input: unknown;
    now: Date;
  }): Promise<boolean>;
  /** True when the user always allows this exact command text. */
  useAllowedCommand(input: {
    chatId: string;
    replyId: string;
    callId: string;
    input: unknown;
    command: string;
  }): Promise<boolean>;
};

export function createStore(pool: Pool): Store {
  return {
    async createChat() {
      const { rows } = await pool.query('insert into chats default values returning id');
      return rows[0].id;
    },

    async saveFile({ mediaType, bytes }, now) {
      const latestExpiredCreationTime = new Date(
        now.getTime() - UNSENT_FILE_HOURS * 60 * 60 * 1000,
      );
      await pool.query('delete from files where message_id is null and created_at <= $1', [
        latestExpiredCreationTime,
      ]);
      const { rows } = await pool.query(
        'insert into files (media_type, bytes, created_at) values ($1, $2, $3) returning id',
        [mediaType, bytes, now],
      );
      return rows[0].id;
    },

    async readFile(fileId) {
      const { rows } = await pool.query(
        'select media_type as "mediaType", bytes from files where id = $1',
        [fileId],
      );
      return rows[0];
    },

    startReply({ chatId, text, sendId, model, effort, files = [], refusal }) {
      return inTransaction(pool, async (client) => {
        // The lock makes a second start in the same chat wait, and then find this reply running.
        const sessionId = await lockChat(client, chatId);

        // A message and its reply are stored together, so its reply is the next one in the chat.
        const repeated = await client.query(
          // The texts are compared here, because Postgres stores half a character as another one.
          `select id, text = $3
               and array(select id from files where message_id = message.id order by id)
                 = array(select distinct unnest($4::bigint[]) order by 1) as is_same_message,
             (select min(reply.id) from messages as reply
               where reply.chat_id = $1 and reply.id > message.id
             ) as reply_id
           from messages as message where chat_id = $1 and send_id = $2`,
          [chatId, sendId, text, files.map((file) => file.id)],
        );
        if (repeated.rows[0]) {
          const { id, reply_id: replyId, is_same_message: isSameMessage } = repeated.rows[0];
          if (!isSameMessage) {
            throw new SendIdReusedError(`Chat ${chatId} has another message with this sendId`);
          }
          return {
            userMessageId: id,
            replyId,
            sessionId,
            newSessionId: undefined,
            earlier: [],
            files: [],
            isRepeat: true,
          };
        }

        await refuseBusyChat(client, chatId);
        if (refusal !== undefined) throw new PaidCallRefusedError(refusal);
        const earlier = await readNewSessionContext(client, chatId, sessionId);
        const userMessage = await client.query(
          `insert into messages (chat_id, role, text, send_id)
           values ($1, 'user', $2, $3) returning id`,
          [chatId, text, sendId],
        );
        const userMessageId = userMessage.rows[0].id;
        let sentFiles: SentFile[] = [];
        if (files.length > 0) {
          await attachFiles(client, userMessageId, files);
          await refuseTooLargeFiles(client, chatId, userMessageId);
          await client.query('update chats set has_other_text = true where id = $1', [chatId]);
          sentFiles = await readSentFiles(client, userMessageId);
        }
        const replyId = await insertReply(client, chatId, { model, effort });
        return {
          userMessageId,
          replyId,
          sessionId,
          newSessionId: await insertNewSession(client, chatId, sessionId),
          earlier,
          files: sentFiles,
          isRepeat: false,
        };
      });
    },

    startCompaction(chatId, { refusal, lastMessageId } = {}) {
      return inTransaction(pool, async (client) => {
        const sessionId = await lockChat(client, chatId);
        await refuseBusyChat(client, chatId);
        await refuseChatThatMovedOn(client, chatId, lastMessageId);
        if (refusal !== undefined) throw new PaidCallRefusedError(refusal);
        // The last reply that reached the session: its cost is saved when the session is.
        const last = await client.query(
          `select model, effort, status = 'done' and text = '' and exists (
             select from tool_calls
             where reply_id = messages.id and name = $2 and input->>'trigger' = 'manual'
           ) as is_compaction
           from messages where chat_id = $1 and cost_usd is not null and not cost_is_estimate
           order by id desc limit 1`,
          [chatId, COMPACTION_NAME],
        );
        if (sessionId === undefined || !last.rows[0] || last.rows[0].is_compaction) {
          throw new NothingToCompactError(`Chat ${chatId} has nothing to compact`);
        }
        const { model, effort } = last.rows[0];
        const replyId = await insertReply(client, chatId, { model, effort });
        return { replyId, sessionId, model, effort };
      });
    },

    clearChat(chatId, { lastMessageId } = {}) {
      return inTransaction(pool, async (client) => {
        await lockChat(client, chatId);
        const { isRun } = await readRunFacts(client, chatId);
        if (isRun) throw new RunChatError(`Chat ${chatId} is a run of a loop`);
        await refuseBusyChat(client, chatId);
        await refuseChatThatMovedOn(client, chatId, lastMessageId);
        // An empty chat has nothing to clear, and neither has one just cleared.
        const cleared = await client.query(
          `insert into messages (chat_id, role)
           select chat_id, 'clear' from (
             select chat_id, role from messages where chat_id = $1 order by id desc limit 1
           ) as last where role <> 'clear' returning id`,
          [chatId],
        );
        if (!cleared.rows[0]) return;
        await client.query(
          `update chats set session_id = null, has_read_code = false, has_other_text = false
           where id = $1`,
          [chatId],
        );
      });
    },

    noteCodeRead(reply) {
      return markChatWhileRunning(pool, reply, 'has_read_code');
    },

    noteOtherText(reply) {
      return markChatWhileRunning(pool, reply, 'has_other_text');
    },

    async hasReadCode(chatId) {
      const { rows } = await pool.query('select has_read_code from chats where id = $1', [chatId]);
      if (!rows[0]) throw new ChatNotFoundError(`Chat ${chatId} does not exist`);
      return rows[0].has_read_code;
    },

    async hasReadCodeWhileRunning({ chatId, replyId }) {
      // One statement, so no clear comes between the two answers.
      const { rows } = await pool.query(
        `select has_read_code from chats join messages on messages.chat_id = chats.id
         where chats.id = $1 and messages.id = $2 and messages.status = 'running'`,
        [chatId, replyId],
      );
      if (!rows[0]) throw new ReplyEndedError(`Reply ${replyId} is not running`);
      return rows[0].has_read_code;
    },

    async archiveChat(chatId, now) {
      const archived = await pool.query(
        'update chats set archived_at = coalesce(archived_at, $2) where id = $1',
        [chatId, now],
      );
      return archived.rowCount === 1;
    },

    async unarchiveChat(chatId) {
      const unarchived = await pool.query('update chats set archived_at = null where id = $1', [
        chatId,
      ]);
      return unarchived.rowCount === 1;
    },

    async hasChat(chatId) {
      const { rowCount } = await pool.query('select from chats where id = $1', [chatId]);
      return rowCount === 1;
    },

    async isRunChat(chatId) {
      const { rowCount } = await pool.query(
        'select from chats where id = $1 and loop_id is not null',
        [chatId],
      );
      return rowCount === 1;
    },

    readChatMemories(chatId) {
      return readChatMemories(pool, chatId);
    },

    readMemorySaves(chatId) {
      return readMemorySaves(pool, chatId);
    },

    deleteChat(chatId, confirmed) {
      return inTransaction(pool, async (client) => {
        // Before the chat, as when a command asks to wait, so the two cannot deadlock.
        await client.query('select id from messages where chat_id = $1 order by id for update', [
          chatId,
        ]);
        await lockChat(client, chatId);
        const { isRun, isLoopGone } = await readRunFacts(client, chatId);
        if (isRun && !isLoopGone) throw new RunChatError(`Chat ${chatId} is a run of a loop`);
        // The end of a running reply brings its cost, which must be stored first.
        await refuseBusyChat(client, chatId);
        // Before the messages, because the sources of the memories refer to them.
        await deleteMemoriesOfChat(client, chatId, confirmed);
        const { rows } = await client.query(
          `select command from commands where chat_id = $1
           union select input->>'command' from tool_calls
             where name = 'Bash' and reply_id in (select id from messages where chat_id = $1)`,
          [chatId],
        );
        // What it cost still counts in the credit, without the chat. That of a run counts for all
        // loops too, where only the kind still tells it.
        await client.query(
          `insert into side_calls (kind, model, cost_usd, finished_at)
           select $2, model, cost_usd, finished_at from messages
           where chat_id = $1 and cost_usd is not null and finished_at is not null`,
          [chatId, isRun ? 'loop_run' : 'reply'],
        );
        if (isRun) {
          await client.query("update side_calls set kind = 'loop_run' where chat_id = $1", [
            chatId,
          ]);
        }
        await client.query('update side_calls set chat_id = null where chat_id = $1', [chatId]);
        // Its newest session too, should the agent ever have named one the server did not choose.
        await client.query(
          `insert into chat_sessions (session_id, chat_id)
           select session_id, id from chats where id = $1 and session_id is not null
           on conflict do nothing`,
          [chatId],
        );
        await client.query('update chat_sessions set chat_id = null where chat_id = $1', [chatId]);
        await client.query('delete from commands where chat_id = $1', [chatId]);
        for (const [table, column] of [
          ['files', 'message_id'],
          ['tool_calls', 'reply_id'],
          ['reply_events', 'reply_id'],
          ['memory_saves', 'reply_id'],
          ['meeting_lists', 'reply_id'],
          ['forgotten_memory_messages', 'message_id'],
        ]) {
          await client.query(
            `delete from ${table} where ${column} in (select id from messages where chat_id = $1)`,
            [chatId],
          );
        }
        await client.query('delete from messages where chat_id = $1', [chatId]);
        // After all other rows of the chat. A transaction on loops takes the row of a run last too, so
        // the two cannot deadlock.
        await client.query('delete from loop_runs where chat_id = $1', [chatId]);
        await client.query('delete from chats where id = $1', [chatId]);
        await deleteUnusedExplanations(
          client,
          rows.map((row) => row.command),
        );
      });
    },

    async listLeftSessions() {
      const { rows } = await pool.query(
        'select session_id from chat_sessions where chat_id is null',
      );
      return rows.map((row) => row.session_id);
    },

    async forgetSession(sessionId) {
      await pool.query('delete from chat_sessions where session_id = $1 and chat_id is null', [
        sessionId,
      ]);
    },

    appendReplyText(replyId, text) {
      return inTransaction(pool, async (client) => {
        const eventNumber = await takeEventNumber(client, replyId);
        await client.query('update messages set text = text || $2 where id = $1', [replyId, text]);
        await insertEvent(client, replyId, eventNumber, 'text', { text });
        return eventNumber;
      });
    },

    startToolCall({ replyId, callId, parentToolCallId = null, name, input, textPosition }) {
      return inTransaction(pool, async (client) => {
        const eventNumber = await takeEventNumber(client, replyId);
        const toolCall = await client.query(
          `insert into tool_calls
             (reply_id, parent_tool_call_id, name, input, text_position, call_id, status)
           values ($1, $2, $3, $4, $5, $6, 'running') returning ${TOOL_CALL_SUMMARY_COLUMNS}`,
          [
            replyId,
            parentToolCallId,
            cleanText(name),
            cleanJson(input),
            textPosition,
            callId === undefined ? null : cleanText(callId),
          ],
        );
        const summary: ToolCallSummary = toolCall.rows[0];
        await insertEvent(client, replyId, eventNumber, 'tool_call_started', summary);
        return { toolCallId: summary.id, eventNumber };
      });
    },

    finishToolCall({ toolCallId, status, result }) {
      return inTransaction(pool, async (client) => {
        // The reply is locked before its tool call, as when a reply ends, so the two cannot deadlock.
        await client.query(
          `select id from messages
           where id = (select reply_id from tool_calls where id = $1) for update`,
          [toolCallId],
        );
        const finished = await client.query(
          `update tool_calls set status = $2,
             result = case when $2 = 'taken_back' then result else $3 end,
             finished_at = coalesce(finished_at, now())
           where id = $1 and (
             status = 'running' or ($2 = 'taken_back' and status in ('done', 'failed'))
           )
           returning reply_id, ${TOOL_CALL_SUMMARY_COLUMNS}`,
          [toolCallId, status, cleanText(result)],
        );
        if (!finished.rows[0]) {
          const found = await client.query('select status from tool_calls where id = $1', [
            toolCallId,
          ]);
          throw notRunningError(`Tool call ${toolCallId}`, found.rows[0]?.status);
        }
        const { reply_id: replyId, ...summary } = finished.rows[0];
        const eventNumber = await takeEventNumber(client, replyId);
        await insertEvent(client, replyId, eventNumber, 'tool_call_finished', summary);
        return eventNumber;
      });
    },

    async saveCostSoFar(replyId, costUsd) {
      const { rowCount } = await pool.query(
        "update messages set cost_so_far_usd = $2 where id = $1 and status = 'running'",
        [replyId, costUsd],
      );
      if (rowCount === 0) throw new Error(`Reply ${replyId} is not running`);
    },

    finishReply({ replyId, status, error, session, costSoFarUsd, contextUse }) {
      return inTransaction(pool, async (client) => {
        const eventNumber = await endReply(client, replyId, status, error);
        if (session) await saveSession(client, replyId, session);
        else await saveEstimatedCost(client, replyId, costSoFarUsd);
        if (contextUse) {
          const saveUse = 'update messages set context_use = $2 where id = $1';
          await client.query(saveUse, [replyId, cleanJson(contextUse)]);
        }
        return eventNumber;
      });
    },

    markRunningRepliesInterrupted() {
      return inTransaction(pool, async (client) => {
        const running = await client.query(
          "select id from messages where status = 'running' order by id",
        );
        for (const { id } of running.rows) {
          await endReply(client, id, 'interrupted');
          await saveEstimatedCost(client, id);
        }
        return running.rows.length;
      });
    },

    async listChats() {
      const { rows } = await pool.query(
        `select chats.id, title, chats.created_at, archived_at,
           coalesce(left(opening.text, 80), '') as first_words,
           coalesce(btrim(opening.text, $1) = ''
             and exists (select 1 from files where message_id = opening.id), false
           ) as began_with_files_alone,
           exists (
             select 1 from messages where chat_id = chats.id and status = 'running'
           ) as has_running_reply
         from chats left join lateral
           (select id, text from messages where chat_id = chats.id order by id limit 1) as opening
           on true
         where loop_id is null
         order by chats.id desc`,
        [BLANKS],
      );
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        firstWords: row.first_words,
        beganWithFilesAlone: row.began_with_files_alone,
        hasRunningReply: row.has_running_reply,
        createdAt: row.created_at,
        archivedAt: row.archived_at,
      }));
    },

    async readTitleSource(chatId) {
      const { rows } = await pool.query(
        `select left(message.text, $2) as "userText", left(reply.text, $2) as "replyText",
           array(select name from files where message_id = message.id order by id) as "fileNames"
         from chats
         join lateral (
           select id, text from messages where chat_id = chats.id and role = 'user'
           order by id limit 1
         ) as message on true
         join lateral (
           select text from messages where chat_id = chats.id and status = 'done' and text <> ''
           order by id limit 1
         ) as reply on true
         where chats.id = $1 and title is null`,
        [chatId, TITLE_SOURCE_CHARACTERS],
      );
      return rows[0];
    },

    saveTitleCall({ chatId, title, model, costUsd }) {
      return inTransaction(pool, async (client) => {
        await insertSideCall(client, { chatId, kind: 'title', model, costUsd });
        if (title === undefined) return;
        await client.query('update chats set title = $2 where id = $1 and title is null', [
          chatId,
          cleanText(title),
        ]);
      });
    },

    async readCostSince(start) {
      const { rows } = await pool.query(
        `select coalesce(sum(cost_usd), 0) as cost from (
           select cost_usd, finished_at from messages
           union all select cost_usd, finished_at from side_calls
         ) as paid_calls where finished_at >= $1`,
        [start],
      );
      return Number(rows[0].cost);
    },

    async readChat(chatId) {
      const chat = await pool.query('select id from chats where id = $1', [chatId]);
      if (!chat.rows[0]) return undefined;
      // One statement, so a reply's text, event number, tool calls and commands are from the same
      // moment.
      const messages = await pool.query(
        `select id, role, text, status, error, model, effort, cost_usd, cost_is_estimate,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, context_use, send_id,
           created_at,
           case when role = 'assistant' then event_count end as last_event_number,
           (select coalesce(json_agg(summary order by summary.id::bigint), '[]')
            from (
              select ${TOOL_CALL_SUMMARY_COLUMNS} from tool_calls where reply_id = messages.id
            ) as summary
           ) as tool_calls,
           coalesce(reply_commands.commands, '[]') as commands,
           (select coalesce(json_agg(json_build_object(
              'id', id::text, 'name', name, 'mediaType', media_type,
              'sizeBytes', octet_length(bytes)
            ) order by id), '[]')
            from files where message_id = messages.id
           ) as files
         from messages
         -- Grouped once, because a search for each message would read all commands of the chat.
         left join (
           select reply_id, json_agg(json_build_object(
             'id', id::text, 'replyId', reply_id::text,
             'askedByToolCallId', (
               select tool_calls.id::text from tool_calls
               where tool_calls.reply_id = commands.reply_id
                 and tool_calls.call_id = commands.call_id
               order by tool_calls.id limit 1
             ),
             'command', command, 'timeout', input -> 'timeout', 'status', status,
             'isSudo', is_sudo, 'protectedService', protected_service,
             'waitsBecause', waits_because,
             'isTextListed', exists (
               select from allowed_commands
               where allowed_commands.command = commands.command
             ),
             'wasCodeRead', chat_had_read_code or (select has_read_code from chats where id = $1),
             'explanation', (
               select explanation from explanations
               where explanations.command = commands.command
             ),
             'usedByToolCallId', (
               select tool_calls.id::text from tool_calls
               where tool_calls.reply_id = used_by_reply_id
                 and tool_calls.call_id = used_by_call_id
               order by tool_calls.id limit 1
             ),
             'loopClosed', case when status = 'waiting' then (
               select case
                 when deleted_at is not null then 'deleted'
                 when loops.ended_at is not null then 'ended'
                 when state = 'ended' then 'run_ended'
               end
               from loop_runs join loops on loops.id = loop_id where loop_runs.chat_id = $1
             ) end,
             'createdAt', created_at, 'decidedAt', decided_at
           ) order by id) as commands
           from commands where chat_id = $1 group by reply_id
         ) as reply_commands on reply_commands.reply_id = messages.id
         where chat_id = $1 order by id`,
        [chatId],
      );
      return messages.rows.map((row) => ({
        id: row.id,
        role: row.role,
        text: row.text,
        status: row.status,
        error: row.error,
        model: row.model,
        effort: row.effort,
        costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
        usage:
          row.cost_usd === null || row.cost_is_estimate
            ? null
            : {
                inputTokens: row.input_tokens,
                outputTokens: row.output_tokens,
                cacheReadTokens: row.cache_read_tokens,
                cacheWriteTokens: row.cache_write_tokens,
              },
        contextUse: row.context_use,
        lastEventNumber: row.last_event_number,
        sendId: row.send_id,
        createdAt: row.created_at,
        toolCalls: row.tool_calls,
        commands: row.commands.map(shownCommand),
        files: row.files,
      }));
    },

    async readReply(replyId) {
      const { rows } = await pool.query(
        "select chat_id, status from messages where id = $1 and role = 'assistant'",
        [replyId],
      );
      if (!rows[0]) return undefined;
      return { chatId: rows[0].chat_id, status: rows[0].status };
    },

    async readReplyEvents(replyId, after) {
      // A page can name any number, also one too large for the column.
      const { rows } = await pool.query(
        `select number, kind, payload from reply_events
         where reply_id = $1 and number > $2::bigint order by number`,
        [replyId, after],
      );
      return rows;
    },

    async readToolCall(toolCallId) {
      const { rows } = await pool.query(
        `select id, reply_id as "replyId", parent_tool_call_id as "parentToolCallId",
           name, status, input, result
         from tool_calls where id = $1`,
        [toolCallId],
      );
      return rows[0];
    },

    addWaitingCommand({
      chatId,
      replyId,
      callId,
      input,
      command,
      isSudo,
      protectedService,
      waitsBecause,
      isCodeNoted,
    }) {
      return inTransaction(pool, async (client) => {
        // The reply is locked before its chat, as when a reply ends, so the two cannot deadlock.
        // `for update` would also block the foreign key checks of a call that is storing its use.
        const reply = await client.query(
          `select status from messages
           where id = $1 and chat_id = $2 and role = 'assistant' for no key update`,
          [replyId, chatId],
        );
        if (!reply.rows[0]) throw new Error(`Reply ${replyId} does not exist in chat ${chatId}`);
        // Two calls at once would both find no such command, or the same free place.
        await lockChat(client, chatId);
        // A clear after the reply took the mark away, so whether that reply had read code is not known
        // any more, and its command counts as asked for after code was read.
        const chat = await client.query(
          `select has_read_code or exists (
             select from messages where chat_id = $1 and role = 'clear' and id > $2
           ) as may_have_read_code
           from chats where id = $1`,
          [chatId, replyId],
        );
        const hadReadCode = isCodeNoted || chat.rows[0].may_have_read_code;

        const storedInput = cleanJson(withoutDescription(input));
        const same = await client.query(
          `select id from commands
           where chat_id = $1 and status = 'waiting' and input = $2::jsonb`,
          [chatId, storedInput],
        );
        if (same.rows[0]) {
          // Asked for again, now perhaps because of text in the code.
          await client.query(
            'update commands set chat_had_read_code = chat_had_read_code or $2 where id = $1',
            [same.rows[0].id, hadReadCode],
          );
          return { commandId: same.rows[0].id };
        }

        const waiting = await client.query(
          "select id from commands where reply_id = $1 and status = 'waiting'",
          [replyId],
        );
        if (waiting.rows.length >= WAITING_COMMANDS_LIMIT) return { refused: 'too_many_waiting' };

        const added = await client.query(
          `insert into commands (chat_id, reply_id, call_id, input, command, is_sudo,
             protected_service, waits_because, status, chat_had_read_code)
           values ($1, $2, $3, $4, $5, $6, $7, $8, 'waiting', $9) returning id`,
          [
            chatId,
            replyId,
            cleanText(callId),
            storedInput,
            cleanText(command),
            isSudo,
            protectedService,
            waitsBecause,
            hadReadCode,
          ],
        );
        const commandId: string = added.rows[0].id;
        // A call can still ask while its reply is being stopped. Nothing follows `finished`.
        if (reply.rows[0].status === 'running') {
          const eventNumber = await takeEventNumber(client, replyId);
          await insertEvent(client, replyId, eventNumber, 'command_waiting', { commandId });
        }
        return { commandId };
      });
    },

    allowCommand({ commandId, chatId, alwaysAllow, refusal, now }) {
      return inTransaction(pool, async (client) => {
        const found = await client.query('select id from commands where id = $1 and chat_id = $2', [
          commandId,
          chatId,
        ]);
        if (!found.rows[0]) {
          throw new CommandNotFoundError(`Command ${commandId} does not exist in chat ${chatId}`);
        }
        const sessionId = await lockChat(client, chatId);
        const { rows } = await client.query(
          `select commands.status, command, input, is_sudo, protected_service, model, effort,
             chat_had_read_code, chat_had_read_code or has_read_code as was_code_read
           from commands join messages on messages.id = reply_id
             join chats on chats.id = commands.chat_id
           where commands.id = $1 for update of commands`,
          [commandId],
        );
        const { status, command, input, model, effort } = rows[0];
        if (status !== 'waiting') {
          throw commandDecidedError(commandId, status, await readRunningReplyId(client, chatId));
        }
        if (rows[0].is_sudo) {
          throw new CommandCannotRunError(
            'Gengar has no sudo helper yet, so this command cannot run',
          );
        }
        if (alwaysAllow && rows[0].protected_service !== null) {
          throw new CommandCannotRunError(
            'A command that touches a protected service cannot always be allowed',
          );
        }
        // Text in the code can have asked for the command, and would then have it in every chat.
        if (alwaysAllow && rows[0].was_code_read) {
          throw new CommandCannotRunError(
            'A command in a chat that read code cannot always be allowed',
          );
        }
        await refuseBusyChat(client, chatId);
        if (refusal !== undefined) throw new PaidCallRefusedError(refusal);

        await client.query(
          "update commands set status = 'allowed', decided_at = $2 where id = $1",
          [commandId, now],
        );
        if (alwaysAllow) {
          await client.query(
            'insert into allowed_commands (command) values ($1) on conflict do nothing',
            [command],
          );
        }
        // The chat may have been cleared since, and the new session is told the command's text, which
        // the agent wrote.
        await client.query(
          `update chats set has_other_text = true, has_read_code = has_read_code or $2
           where id = $1`,
          [chatId, rows[0].chat_had_read_code],
        );
        const earlier = await readNewSessionContext(client, chatId, sessionId);
        const replyId = await insertReply(client, chatId, { model, effort });
        const newSessionId = await insertNewSession(client, chatId, sessionId);
        const session = { sessionId, newSessionId, earlier };
        return { replyId, chatId, model, effort, command, input, ...session };
      });
    },

    async denyCommand(commandId, now) {
      const denied = await pool.query(
        `update commands set status = 'denied', decided_at = $2
         where id = $1 and status = 'waiting'`,
        [commandId, now],
      );
      if (denied.rowCount === 1) return;
      const { rows } = await pool.query('select status from commands where id = $1', [commandId]);
      if (!rows[0]) throw new CommandNotFoundError(`Command ${commandId} does not exist`);
      throw commandDecidedError(commandId, rows[0].status);
    },

    async readStepCommand(toolCallId) {
      const { rows } = await pool.query(
        `select chat_id as "chatId", name, input -> 'command' as command
         from tool_calls join messages on messages.id = reply_id where tool_calls.id = $1`,
        [toolCallId],
      );
      return rows[0];
    },

    async readCommandText(commandId) {
      const { rows } = await pool.query(
        'select chat_id as "chatId", command from commands where id = $1',
        [commandId],
      );
      return rows[0];
    },

    async readExplanation(command) {
      const { rows } = await pool.query('select explanation from explanations where command = $1', [
        cleanText(command),
      ]);
      return rows[0]?.explanation;
    },

    saveExplanationCall({ chatId, command, explanation, model, costUsd }) {
      return inTransaction(pool, async (client) => {
        const call = { chatId, kind: 'explanation', model, costUsd };
        const hasChat = await insertSideCall(client, call);
        // The text of a deleted chat's command must not come back.
        if (explanation === undefined || !hasChat) return;
        // Another server may have saved one meanwhile.
        await client.query(
          `insert into explanations (command, explanation) values ($1, $2)
           on conflict do nothing`,
          [cleanText(command), cleanText(explanation)],
        );
      });
    },

    async chatOfCommand(commandId) {
      const { rows } = await pool.query('select chat_id from commands where id = $1', [commandId]);
      return rows[0]?.chat_id;
    },

    async listAlwaysAllowedCommands() {
      const { rows } = await pool.query(
        'select id, command, created_at as "createdAt" from allowed_commands order by id',
      );
      return rows;
    },

    removeAlwaysAllowedCommand(alwaysAllowedCommandId) {
      return inTransaction(pool, async (client) => {
        const { rows } = await client.query(
          'delete from allowed_commands where id = $1 returning command',
          [alwaysAllowedCommandId],
        );
        if (!rows[0]) return false;
        await deleteUnusedExplanations(client, [rows[0].command]);
        return true;
      });
    },

    async useApproval({ chatId, replyId, callId, input, now }) {
      const comparedInput = withoutDescription(input);
      if (!isStoredUnchanged(comparedInput)) return false;
      const latestExpiredDecisionTime = new Date(now.getTime() - APPROVAL_MILLISECONDS);
      // The row lock makes a second use at the same moment wait, and then find the approval used.
      const { rowCount } = await pool.query(
        `update commands
         set status = 'used', used_at = $4, used_by_reply_id = $5, used_by_call_id = $6
         where id = (
           select id from commands
           where chat_id = $1 and status = 'allowed' and input = $2::jsonb
             and decided_at > $3 and decided_at <= $4
           order by id limit 1 for update
         )`,
        [
          chatId,
          cleanJson(comparedInput),
          latestExpiredDecisionTime,
          now,
          replyId,
          cleanText(callId),
        ],
      );
      return rowCount === 1;
    },

    async useAllowedCommand({ chatId, replyId, callId, input, command }) {
      const storedInput = withoutDescription(input);
      if (!isStoredUnchanged(storedInput) || !isStoredUnchanged(command)) return false;
      return inTransaction(pool, async (client) => {
        // The insert alone would lock the chat first, and could deadlock with a delete of the chat.
        await client.query('select id from messages where id = $1 for key share', [replyId]);
        const { rowCount } = await client.query(
          `insert into commands (chat_id, reply_id, call_id, input, command, is_sudo, status,
             used_at, used_by_reply_id, used_by_call_id)
           select $1::bigint, $2::bigint, $3, $4::jsonb, command, false, 'always_allowed',
             now(), $2::bigint, $3
           from allowed_commands where command = $5`,
          [chatId, replyId, cleanText(callId), cleanJson(storedInput), command],
        );
        return rowCount === 1;
      });
    },
  };
}

/** False when this reply of the chat is not running, and then nothing is marked. */
function markChatWhileRunning(
  pool: Pool,
  { chatId, replyId }: { chatId: string; replyId: string },
  mark: 'has_read_code' | 'has_other_text',
): Promise<boolean> {
  return inTransaction(pool, async (client) => {
    // The lock keeps the reply running until the mark is stored, so no clear can come before it.
    // The reply is locked before its chat, as when a reply ends, so the two cannot deadlock.
    const reply = await client.query(
      `select id from messages
       where id = $1 and chat_id = $2 and status = 'running' for no key update`,
      [replyId, chatId],
    );
    if (!reply.rows[0]) return false;
    await client.query(`update chats set ${mark} = true where id = $1`, [chatId]);
    return true;
  });
}

function shownCommand({
  isTextListed,
  wasCodeRead,
  createdAt,
  decidedAt,
  ...row
}: CommandRow): Command {
  const { isSudo, protectedService } = row;
  const canAlwaysAllow = !isSudo && protectedService === null && !wasCodeRead;
  const warning =
    protectedService === null
      ? null
      : `This command touches ${protectedService}, a protected service`;
  return {
    ...row,
    warning,
    cannotRunMessage: isSudo ? 'Gengar has no sudo helper yet' : null,
    canAlwaysAllow,
    isAlwaysAllowed: canAlwaysAllow && isTextListed,
    createdAt: new Date(createdAt),
    decidedAt: decidedAt === null ? null : new Date(decidedAt),
  };
}

function commandDecidedError(
  commandId: string,
  status: string,
  runningReplyId?: string,
): CommandDecidedError {
  const message = `Command ${commandId} is ${status}, only a waiting one can change`;
  return new CommandDecidedError(message, runningReplyId);
}

/** The agent words the `description` anew each time it asks. */
function withoutDescription(input: unknown): unknown {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return input;
  const { description: _description, ...rest } = input as Record<string, unknown>;
  return rest;
}

/** False for a value that would match another one, which the user saw, once it is cleaned. */
function isStoredUnchanged(value: unknown): boolean {
  return cleanJson(value) === JSON.stringify(value ?? null);
}

/** What a new session has to be told: nothing when the chat has a session. */
async function readNewSessionContext(
  client: PoolClient,
  chatId: string,
  sessionId: string | undefined,
): Promise<EarlierMessage[]> {
  if (sessionId !== undefined) return [];
  return readEarlierMessages(client, chatId);
}

// Postgres refuses a NUL in any text, and half a character in JSON.
function cleanText(text: string): string {
  return text.toWellFormed().replaceAll('\0', '\uFFFD');
}

/** The value as JSON text, with its strings and object keys cleaned. */
function cleanJson(value: unknown): string {
  // A call without an input is stored as JSON null, because `undefined` has no JSON text.
  return JSON.stringify(value ?? null, (_key, item) => {
    if (typeof item === 'string') return cleanText(item);
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    // Unlike an assignment, `fromEntries` keeps a key named `__proto__`.
    return Object.fromEntries(Object.entries(item).map(([key, held]) => [cleanText(key), held]));
  });
}

/** An explanation is shared by its text, so it stays while a chat or the always allowed list has the command. */
async function deleteUnusedExplanations(client: PoolClient, commands: string[]): Promise<void> {
  // Two at once would each still see the command that the other one is deleting.
  await client.query('lock table explanations in share row exclusive mode');
  await client.query(
    `delete from explanations where command = any($1::text[])
       and not exists (select from commands where command = explanations.command)
       and not exists (select from allowed_commands where command = explanations.command)
       and not exists (
         select from tool_calls
         where name = 'Bash' and input->>'command' = explanations.command
       )`,
    [commands],
  );
}

/** Stored before the agent writes a file under it, so that a deleted chat leaves none behind. */
async function insertNewSession(
  client: PoolClient,
  chatId: string,
  sessionId: string | undefined,
): Promise<string | undefined> {
  if (sessionId !== undefined) return undefined;
  const newSessionId = randomUUID();
  await client.query('insert into chat_sessions (session_id, chat_id) values ($1, $2)', [
    newSessionId,
    chatId,
  ]);
  return newSessionId;
}

/** A chat with a new reply is in use again, so it leaves the archive. */
async function insertReply(
  client: PoolClient,
  chatId: string,
  { model, effort }: { model: string; effort: string },
): Promise<string> {
  const { rows } = await client.query(
    `insert into messages (chat_id, role, status, model, effort)
     values ($1, 'assistant', 'running', $2, $3) returning id`,
    [chatId, model, effort],
  );
  await client.query('update chats set archived_at = null where id = $1', [chatId]);
  return rows[0].id;
}

/** The cost counts also when the chat was deleted meanwhile. Says whether the chat is still there. */
async function insertSideCall(
  client: PoolClient,
  call: { chatId: string; kind: string; model: string; costUsd: number | undefined },
): Promise<boolean> {
  const chat = await client.query('select id from chats where id = $1 for key share', [
    call.chatId,
  ]);
  const chatId = chat.rows[0]?.id ?? null;
  await client.query(
    'insert into side_calls (chat_id, kind, model, cost_usd) values ($1, $2, $3, $4)',
    [chatId, call.kind, call.model, call.costUsd ?? null],
  );
  return chatId !== null;
}

/** Gives the chat's session. The lock is held until the transaction ends. */
async function lockChat(client: PoolClient, chatId: string): Promise<string | undefined> {
  const { rows } = await client.query('select session_id from chats where id = $1 for update', [
    chatId,
  ]);
  if (!rows[0]) throw new ChatNotFoundError(`Chat ${chatId} does not exist`);
  return rows[0].session_id ?? undefined;
}

/** Of a chat that exists. A loop is gone 7 days after its delete, and can then not be set again. */
async function readRunFacts(
  client: PoolClient,
  chatId: string,
): Promise<{ isRun: boolean; isLoopGone: boolean }> {
  const { rows } = await client.query(
    `select loop_id is not null as "isRun",
       coalesce(deleted_at <= now() - interval '7 days', false) as "isLoopGone"
     from chats left join loops on loops.id = loop_id where chats.id = $1`,
    [chatId],
  );
  return rows[0];
}

async function refuseBusyChat(client: PoolClient, chatId: string) {
  const replyId = await readRunningReplyId(client, chatId);
  if (replyId !== undefined) {
    throw new ChatBusyError(`Chat ${chatId} already has a reply running`, replyId);
  }
}

/** Without an id nothing is refused, as for a page that was opened before it sent one. */
async function refuseChatThatMovedOn(
  client: PoolClient,
  chatId: string,
  lastMessageId: string | undefined,
) {
  if (lastMessageId === undefined) return;
  const { rows } = await client.query(
    'select id from messages where chat_id = $1 order by id desc limit 1',
    [chatId],
  );
  if (rows[0]?.id !== lastMessageId) {
    throw new ChatMovedOnError(`Chat ${chatId} has a newer message than ${lastMessageId}`);
  }
}

async function readRunningReplyId(client: PoolClient, chatId: string): Promise<string | undefined> {
  const { rows } = await client.query(
    "select id from messages where chat_id = $1 and status = 'running'",
    [chatId],
  );
  return rows[0]?.id;
}

async function attachFiles(
  client: PoolClient,
  messageId: string,
  files: { id: string; name: string }[],
): Promise<void> {
  const attached = await client.query(
    `update files set message_id = $1, name = sent.name
     from unnest($2::bigint[], $3::text[]) as sent (id, name)
     where files.id = sent.id and message_id is null`,
    [messageId, files.map((file) => file.id), files.map((file) => cleanText(file.name))],
  );
  // An id listed twice changes one row, so it is missing from the count too.
  if (attached.rowCount !== files.length) {
    throw new FileNotFreeError('A file is unknown, listed twice or already sent');
  }
}

async function refuseTooLargeFiles(
  client: PoolClient,
  chatId: string,
  messageId: string,
): Promise<void> {
  // Only sizes are read here, so files that are refused never fill the memory.
  const { rows } = await client.query(
    `select
       sum(octet_length(bytes)) filter (
         where media_type = 'text/plain' and message_id = $2
       ) as text_bytes,
       sum(octet_length(bytes)) filter (where media_type = 'application/pdf') as pdf_bytes
     from files where message_id in (
       select id from messages where chat_id = $1 and ${IS_AFTER_LAST_CLEAR}
     )`,
    [chatId, messageId],
  );
  // A sum over no files is null, which counts as 0.
  if (Number(rows[0].text_bytes) > MESSAGE_TEXT_FILE_BYTES_LIMIT) {
    throw new FilesTooLargeError(
      'The text files of one message may be at most 400,000 bytes together',
    );
  }
  if (Number(rows[0].pdf_bytes) > CHAT_PDF_BYTES_LIMIT) {
    throw new FilesTooLargeError(
      'The PDF files of a chat may be at most 14 MiB together. Clearing the chat makes room',
    );
  }
}

async function readSentFiles(client: PoolClient, messageId: string): Promise<SentFile[]> {
  const { rows } = await client.query(
    'select name, media_type as "mediaType", bytes from files where message_id = $1 order by id',
    [messageId],
  );
  return rows;
}

/**
 * The end of the chat up to the limit, from its last clear on, oldest first. A message with neither
 * text nor files is left out.
 */
async function readEarlierMessages(client: PoolClient, chatId: string): Promise<EarlierMessage[]> {
  const { rows } = await client.query(
    `select role, right(text, ($2 - length_after)::int) as text,
       array(select name from files where message_id = message.id order by id) as "fileNames"
     from (
       select id, role, text,
         sum(length(text)) over (order by id desc) - length(text) as length_after
       from messages where chat_id = $1 and ${IS_AFTER_LAST_CLEAR}
         and (text <> '' or exists (select from files where message_id = messages.id))
     ) as message where length_after < $2 order by id`,
    [chatId, EARLIER_CHARACTERS],
  );
  return rows;
}

// Also locks the reply, so its events are written one at a time and it cannot end in between.
async function takeEventNumber(client: PoolClient, replyId: string): Promise<number> {
  const counted = await client.query(
    `update messages set event_count = event_count + 1
     where id = $1 and status = 'running' returning event_count`,
    [replyId],
  );
  if (counted.rows[0]) return counted.rows[0].event_count;
  const found = await client.query(
    "select status from messages where id = $1 and role = 'assistant'",
    [replyId],
  );
  const error = notRunningError(`Reply ${replyId}`, found.rows[0]?.status);
  throw found.rows[0] ? new ReplyEndedError(error.message) : error;
}

function notRunningError(subject: string, status: string | undefined): Error {
  if (status === undefined) return new Error(`${subject} does not exist`);
  return new Error(`${subject} is ${status}, only a running one can change`);
}

async function insertEvent(
  client: PoolClient,
  replyId: string,
  number: number,
  kind: EventKind,
  payload: object,
): Promise<void> {
  await client.query(
    'insert into reply_events (reply_id, number, kind, payload) values ($1, $2, $3, $4)',
    [replyId, number, kind, JSON.stringify(payload)],
  );
}

async function endReply(
  client: PoolClient,
  replyId: string,
  status: Exclude<ReplyStatus, 'running'>,
  error?: string,
): Promise<number> {
  const eventNumber = await takeEventNumber(client, replyId);
  await client.query(
    'update messages set status = $2, error = $3, finished_at = now() where id = $1',
    [replyId, status, error ?? null],
  );
  await client.query(
    `update tool_calls set status = 'interrupted', finished_at = now()
     where reply_id = $1 and status = 'running'`,
    [replyId],
  );
  await insertEvent(client, replyId, eventNumber, 'finished', { status, error });
  return eventNumber;
}

/**
 * The chat's totals stay as they were. Raised by an estimate, they could pass what the session tells
 * next, and all of the session would then be counted again.
 */
async function saveEstimatedCost(
  client: PoolClient,
  replyId: string,
  costSoFarUsd?: number,
): Promise<void> {
  await client.query(
    `update messages set cost_usd = greatest(cost_so_far_usd, $2, $3), cost_is_estimate = true
     where id = $1`,
    [replyId, LEAST_ESTIMATE_USD, costSoFarUsd ?? null],
  );
}

// The reply's own usage is worked out in SQL, where costs are exact decimals.
async function saveSession(
  client: PoolClient,
  replyId: string,
  { sessionId, totals }: Session,
): Promise<void> {
  const reply = await client.query('select chat_id from messages where id = $1', [replyId]);
  const values = [
    reply.rows[0].chat_id,
    sessionId,
    totals.inputTokens,
    totals.outputTokens,
    totals.cacheReadTokens,
    totals.cacheWriteTokens,
    totals.costUsd,
  ];
  // Totals only grow within a session, so another session or a lower total counts from zero.
  await client.query(
    `update chats set input_tokens = 0, output_tokens = 0, cache_read_tokens = 0,
       cache_write_tokens = 0, cost_usd = 0
     where id = $1 and (session_id is distinct from $2 or input_tokens > $3
       or output_tokens > $4 or cache_read_tokens > $5 or cache_write_tokens > $6
       or cost_usd > $7)`,
    values,
  );
  await client.query(
    `update messages set input_tokens = $2 - chats.input_tokens,
       output_tokens = $3 - chats.output_tokens,
       cache_read_tokens = $4 - chats.cache_read_tokens,
       cache_write_tokens = $5 - chats.cache_write_tokens,
       cost_usd = $6 - chats.cost_usd
     from chats where messages.id = $1 and chats.id = messages.chat_id`,
    [
      replyId,
      totals.inputTokens,
      totals.outputTokens,
      totals.cacheReadTokens,
      totals.cacheWriteTokens,
      totals.costUsd,
    ],
  );
  await client.query(
    `update chats set session_id = $2, input_tokens = $3, output_tokens = $4,
       cache_read_tokens = $5, cache_write_tokens = $6, cost_usd = $7
     where id = $1`,
    values,
  );
}
