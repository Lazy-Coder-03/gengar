import { Readable } from 'node:stream';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { COMMAND_CHARACTERS_LIMIT } from './command-gate.ts';
import type { Credit } from './credit.ts';
import {
  AgentUnavailableError,
  ExplanationFailedError,
  type Explanations,
} from './explanations.ts';
import { checkFile, FILE_BYTES_LIMIT } from './file-check.ts';
import { readLastBackup } from './last-backup.ts';
import { addLoopRoutes, type LoopParts } from './loop-routes.ts';
import type { LoopRuns } from './loop-runs.ts';
import type { MeetingLists } from './meeting-lists.ts';
import { addMeetingRoutes } from './meeting-routes.ts';
import type { MeetingSaving } from './meeting-saving.ts';
import type { Meetings } from './meetings.ts';
import type { Memories, Refusal } from './memory.ts';
import {
  type ChatMemories,
  ChatMemoriesChangedError,
  ChatMemoriesUnconfirmedError,
} from './memory-delete.ts';
import type { MemoryExport } from './memory-export.ts';
import type { OwnerChanges } from './memory-owner.ts';
import type { MemoryReads } from './memory-reads.ts';
import { EFFORTS, MODEL_NAMES, type ModelChoice } from './model.ts';
import type { PushDevices } from './push-devices.ts';
import { addPushRoutes } from './push-routes.ts';
import { addReminderRoutes } from './reminder-routes.ts';
import type { Reminders } from './reminders.ts';
import { errorKind, type Replies, ShuttingDownError } from './replies.ts';
import type { SessionFiles } from './session-files.ts';
import {
  ChatBusyError,
  ChatMovedOnError,
  ChatNotFoundError,
  CommandCannotRunError,
  CommandDecidedError,
  CommandNotFoundError,
  FileNotFreeError,
  FilesTooLargeError,
  NothingToCompactError,
  PaidCallRefusedError,
  RunChatError,
  SendIdReusedError,
  type Store,
} from './store.ts';

const COMMENT_MILLISECONDS = 15_000;
// The longest wait a timer takes. A longer one would end at once.
const LONGEST_TIMER_MILLISECONDS = 2 ** 31 - 1;
// 100,000 characters written as JSON escapes take up to 1.2 MB.
const MESSAGE_BODY_LIMIT = 2 * 1024 * 1024;
const FILES_PER_MESSAGE_LIMIT = 5;

const NOT_SENT_AS_FILE =
  'A file is sent as the body of the request, with Content-Type: application/octet-stream';
// A file can hold text or markup someone else wrote. With these a browser saves it, never shows
// it as a page of this server, and no other site can load it.
const FILE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'content-disposition': 'attachment',
  'content-security-policy': "default-src 'none'; sandbox",
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
};

const idSchema = {
  type: 'object',
  properties: { id: { type: 'string', pattern: '^[0-9]{1,18}$' } },
};

// `null` is a request without a body.
const actSchema = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: { lastMessageId: { type: 'string', pattern: '^[0-9]{1,18}$' } },
};
type ActBody = { lastMessageId?: string } | null | undefined;

// `null` is a request without a body.
const explainSchema = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: { skipIfFailed: { type: 'boolean' } },
};
type ExplainBody = { skipIfFailed?: boolean } | null | undefined;

const memoryIdsSchema = {
  type: 'array',
  maxItems: 10_000,
  items: { type: 'string', pattern: '^[0-9]{1,18}$' },
};

// `null` is a request without a body, which confirms nothing.
const confirmationSchema = {
  type: ['object', 'null'],
  required: ['deletedMemoryIds', 'keptMemoryIds'],
  additionalProperties: false,
  properties: {
    deletedMemoryIds: memoryIdsSchema,
    keptMemoryIds: memoryIdsSchema,
    pinnedMemoryIds: memoryIdsSchema,
  },
};
type ConfirmationBody =
  | { deletedMemoryIds: string[]; keptMemoryIds: string[]; pinnedMemoryIds?: string[] }
  | null
  | undefined;

const NOT_A_CONFIRMATION =
  'A delete takes no body or { deletedMemoryIds, keptMemoryIds, pinnedMemoryIds }: lists of at most 10,000 memory ids each, as strings, the last one optional';

const OLDER_VERSIONS_NOTE =
  'An older version that is not listed is deleted with the memory that replaced it, and stays when that one is kept.';

const pinSchema = {
  type: 'object',
  required: ['isPinned'],
  additionalProperties: false,
  properties: { isPinned: { type: 'boolean' } },
};

const undoSchema = {
  type: 'object',
  required: ['saveId'],
  additionalProperties: false,
  properties: { saveId: { type: 'string', pattern: '^[0-9]{1,18}$' } },
};

const NOT_AN_UNDO = 'An undo must be { saveId }: the id of a save, as a string';

const NOT_A_PIN = 'A pin must be { isPinned }: true or false';

const memoryDeletionSchema = {
  type: 'object',
  required: ['olderVersions'],
  additionalProperties: false,
  properties: { olderVersions: { type: 'integer', minimum: 0 } },
};

const NOT_A_MEMORY_DELETION =
  'A delete must be { olderVersions }: the number of older versions that the memory had when it was read';

const correctionSchema = {
  type: 'object',
  required: ['text'],
  additionalProperties: false,
  properties: { text: { type: 'string' } },
};

const NOT_A_CORRECTION = 'A correction must be { text }: the new text of the memory';

const memorySearchSchema = {
  type: 'object',
  required: ['query'],
  additionalProperties: false,
  properties: { query: { type: 'string', minLength: 1, maxLength: 300 } },
};

const NOT_A_MEMORY_SEARCH = 'A search must be { query }: a text of 1 to 300 characters';

const memoryExportSchema = {
  type: 'object',
  required: ['withReplaced'],
  additionalProperties: false,
  properties: { withReplaced: { type: 'boolean' } },
};

const NOT_A_MEMORY_EXPORT = 'An export must be { withReplaced }: true or false';

const messageFileSchema = {
  type: 'object',
  required: ['id', 'name'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: '^[0-9]{1,18}$' },
    name: {
      type: 'string',
      minLength: 1,
      maxLength: 255,
      pattern: '^[^\\u0000-\\u001F\\u007F]*$',
    },
  },
};

const messageSchema = {
  type: 'object',
  required: ['text', 'sendId'],
  additionalProperties: false,
  properties: {
    // Postgres refuses NUL characters in text.
    text: { type: 'string', maxLength: 100_000, pattern: '^[^\\u0000]*$' },
    sendId: { type: 'string', pattern: '^[A-Za-z0-9-]{1,64}$' },
    model: { enum: MODEL_NAMES },
    effort: { enum: EFFORTS },
    files: { type: 'array', maxItems: FILES_PER_MESSAGE_LIMIT, items: messageFileSchema },
  },
  // Files can be sent without words, but a message is never empty.
  anyOf: [
    { properties: { text: { type: 'string', minLength: 1 } } },
    { required: ['files'], properties: { files: { type: 'array', minItems: 1 } } },
  ],
};

const NO_SUCH_CHAT = 'This chat does not exist';
const NO_SUCH_STEP = 'This step does not exist';
const NO_SUCH_COMMAND = 'This command does not exist';
const NO_LOOPS = 'This server runs no loops, so this command cannot be decided';
const NO_SUCH_MEMORY = 'This memory does not exist';

const decisionSchema = {
  type: 'object',
  required: ['decision'],
  additionalProperties: false,
  properties: {
    decision: { enum: ['allow', 'deny'] },
    alwaysAllow: { type: 'boolean' },
  },
  // The two contradict each other, so neither is guessed to be the one that was meant.
  not: { required: ['alwaysAllow'], properties: { decision: { const: 'deny' } } },
};

const NOT_A_DECISION =
  'A decision must be { decision, alwaysAllow? }: a decision of allow or deny, and an alwaysAllow of true or false, which only goes with allow';

// What Postgres answers for a statement that ran over its time limit.
const STATEMENT_ENDED = '57014';

const eventNumberSchema = { type: 'string', pattern: '^[0-9]{1,18}$' };

const VALIDATION_ERRORS: Record<string, string> = {
  params: 'An id must be a number of 1 to 18 digits',
  body: `A message must be { text, sendId, files?, model?, effort? }: a text of up to 100,000 characters with no NUL character, empty only when there are files, at most ${FILES_PER_MESSAGE_LIMIT} files as { id, name } with the id its upload gave, as a string, and a name of 1 to 255 characters and no control character, a sendId of 1 to 64 letters, digits or "-", a model of ${either(MODEL_NAMES)}, and an effort of ${either(EFFORTS)}`,
  querystring: 'An event number must be 0 or a whole number above it',
  headers: 'An event number must be 0 or a whole number above it',
};

/** The answers hold private text and what tools returned. */
const ANSWER_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

type WithId = { Params: { id: string } };
type StopOutcome = 'stopped' | 'not_running' | 'unknown';
type DecisionBody = { decision: 'allow' | 'deny'; alwaysAllow?: boolean };
type MessageBody = {
  text: string;
  sendId: string;
  files?: { id: string; name: string }[];
} & Partial<ModelChoice>;

export function addChatRoutes(
  app: FastifyInstance,
  {
    store,
    replies,
    credit,
    explanations,
    sessionFiles,
    whyAgentCannotSend,
    memories,
    memoryReads,
    ownerChanges,
    memoryExport,
    meetings,
    meetingLists,
    meetingSaving,
    reminders,
    pushDevices,
    loopRuns,
    loops,
    isDevelopmentMode,
    wakeMeaningModel,
    lastBackupPath,
  }: {
    store: Pick<
      Store,
      | 'createChat'
      | 'listChats'
      | 'archiveChat'
      | 'unarchiveChat'
      | 'readChat'
      | 'hasChat'
      | 'isRunChat'
      | 'readChatMemories'
      | 'readMemorySaves'
      | 'readReply'
      | 'readReplyEvents'
      | 'readToolCall'
      | 'readStepCommand'
      | 'readCommandText'
      | 'saveFile'
      | 'readFile'
      | 'chatOfCommand'
      | 'denyCommand'
      | 'listAlwaysAllowedCommands'
      | 'removeAlwaysAllowedCommand'
    >;
    replies: Replies;
    credit: Credit;
    explanations: Explanations;
    sessionFiles: SessionFiles;
    whyAgentCannotSend: () => string | undefined;
    /** Without it the routes of the memories do not exist. */
    memories?: Memories;
    /** Without it the routes that list the memories, search them and read one do not exist. */
    memoryReads?: MemoryReads;
    /** Without it the routes that delete and correct a memory do not exist. */
    ownerChanges?: OwnerChanges;
    /** Without it the route that exports the memories does not exist. */
    memoryExport?: MemoryExport;
    /** Without it the routes of the first meeting do not exist. */
    meetings?: Meetings;
    /** Without it no meeting has a list. */
    meetingLists?: Pick<MeetingLists, 'current'>;
    /** Without it the route that saves a list of a meeting does not exist. */
    meetingSaving?: MeetingSaving;
    /** Without it the routes of the reminders do not exist. */
    reminders?: Reminders;
    /** Without it the routes of the devices that get notifications do not exist. */
    pushDevices?: PushDevices;
    /** Without it no command in a run of a loop can be decided. */
    loopRuns?: Pick<LoopRuns, 'allow' | 'deny' | 'stop'>;
    /** Without it the routes of the loops do not exist. */
    loops?: LoopParts;
    /** The first meeting then never opens by itself. */
    isDevelopmentMode?: boolean;
    /** Called when the page is looked at, because the model takes seconds to start. */
    wakeMeaningModel?: () => void;
    /** The file with the time of the last good backup. Without it none is expected. */
    lastBackupPath?: string;
  },
) {
  /** Never waited for: a page opens the same without the model. */
  async function wakeModel() {
    try {
      // The type also lets a function through that returns a promise, which can fail later.
      await wakeMeaningModel?.();
    } catch (error) {
      console.error(`The meaning model could not be woken (${errorKind(error)})`);
    }
  }

  /**
   * Before the act, because the delete of a chat stops its reply before the store can refuse it. A
   * clear needs none of this: the store refuses it before anything else.
   */
  async function refuseRunChat(request: FastifyRequest<WithId>) {
    const chatId = plainId(request.params.id);
    if (await store.isRunChat(chatId)) throw new RunChatError(`Chat ${chatId} is a run of a loop`);
  }

  async function stopReply(replyId: string): Promise<StopOutcome> {
    const stored = await store.readReply(replyId);
    if (!stored) return 'unknown';
    const { chatId, status } = stored;
    if (loopRuns === undefined || !(await store.isRunChat(chatId))) {
      return (await replies.stop(replyId)) ? 'stopped' : 'not_running';
    }
    // An older reply of the run must not stop the one that runs now.
    if (status !== 'running') return 'not_running';
    // It notes the stop first, or the run would end as cut off by the server.
    return (await loopRuns.stop(chatId, store.denyCommand)) ? 'stopped' : 'not_running';
  }

  // Runs before the app closes its connections, and event streams with them.
  app.addHook('preClose', async () => {
    await Promise.all([replies.stopAll(), explanations.stopAll()]);
  });

  app.register(async (routes) => {
    routes.setErrorHandler(sendError);
    // Runs last on every answer of this group, also on an error or a refused login.
    routes.addHook('onSend', async (_request, reply) => {
      reply.headers(ANSWER_HEADERS);
    });

    routes.post('/api/chats', async (_request, reply) => {
      return reply.code(201).send({ id: await store.createChat() });
    });

    routes.get('/api/credit', () => credit.read());

    routes.get('/api/last-backup', () => readLastBackup(lastBackupPath, new Date()));

    routes.get('/api/chats', async () => {
      wakeModel();
      return { chats: await store.listChats() };
    });

    routes.get<WithId>(
      '/api/chats/:id',
      { schema: { params: idSchema } },
      async (request, reply) => {
        wakeModel();
        const messages = await store.readChat(request.params.id);
        if (!messages) return reply.code(404).send({ error: NO_SUCH_CHAT });
        return { messages };
      },
    );

    // A group of their own, because a body that is no confirmation has another refusal.
    routes.register(async (deletion) => {
      deletion.setErrorHandler(sendDeletionError);

      deletion.get<WithId>(
        '/api/chats/:id/memories',
        { schema: { params: idSchema } },
        async (request, reply) => {
          const chatId = plainId(request.params.id);
          const lists = await store.readChatMemories(chatId);
          // Asked after the lists, which are also empty when the chat was deleted before them.
          if (!(await store.hasChat(chatId))) return reply.code(404).send({ error: NO_SUCH_CHAT });
          return memoryLists(lists);
        },
      );

      deletion.delete<WithId & { Body: ConfirmationBody }>(
        '/api/chats/:id',
        { schema: { params: idSchema, body: confirmationSchema }, preHandler: refuseRunChat },
        async (request, reply) => {
          const { body } = request;
          const confirmed = body
            ? {
                deletedMemoryIds: body.deletedMemoryIds.map(plainId),
                keptMemoryIds: body.keptMemoryIds.map(plainId),
                pinnedMemoryIds: body.pinnedMemoryIds?.map(plainId),
                now: new Date(),
              }
            : undefined;
          await replies.deleteChat(plainId(request.params.id), confirmed);
          await sessionFiles.removeLeft();
          return reply.code(204).send();
        },
      );
    });

    routes.get<WithId>(
      '/api/chats/:id/memory-saves',
      { schema: { params: idSchema } },
      async (request, reply) => {
        const chatId = plainId(request.params.id);
        const memorySaves = await store.readMemorySaves(chatId);
        // Asked after the saves, which are also missing when the chat was deleted before them.
        if (!(await store.hasChat(chatId))) return reply.code(404).send({ error: NO_SUCH_CHAT });
        return { memorySaves };
      },
    );

    if (memories) routes.register(async (group) => addMemoryRoutes(group, memories));
    if (memoryReads) routes.register(async (group) => addMemoryReadRoutes(group, memoryReads));
    if (ownerChanges) routes.register(async (group) => addOwnerRoutes(group, ownerChanges));
    if (memoryExport) routes.register(async (group) => addExportRoute(group, memoryExport));
    if (meetings) {
      addMeetingRoutes(routes, {
        meetings,
        meetingLists,
        meetingSaving,
        credit,
        whyAgentCannotSend,
        isDevelopmentMode,
      });
    }
    if (reminders) addReminderRoutes(routes, reminders);
    if (pushDevices) addPushRoutes(routes, pushDevices);
    if (loops) {
      const { denyCommand } = store;
      addLoopRoutes(routes, { ...loops, denyCommand, stopReply: replies.stop });
    }

    routes.post<WithId>(
      '/api/chats/:id/archive',
      { schema: { params: idSchema }, preHandler: refuseRunChat },
      async (request, reply) => {
        const isArchived = await store.archiveChat(plainId(request.params.id), new Date());
        if (!isArchived) return reply.code(404).send({ error: NO_SUCH_CHAT });
        return reply.code(204).send();
      },
    );

    routes.post<WithId>(
      '/api/chats/:id/unarchive',
      { schema: { params: idSchema }, preHandler: refuseRunChat },
      async (request, reply) => {
        const isUnarchived = await store.unarchiveChat(plainId(request.params.id));
        if (!isUnarchived) return reply.code(404).send({ error: NO_SUCH_CHAT });
        return reply.code(204).send();
      },
    );

    routes.post<WithId & { Body: MessageBody }>(
      '/api/chats/:id/messages',
      {
        bodyLimit: MESSAGE_BODY_LIMIT,
        schema: { params: idSchema, body: messageSchema },
        preHandler: refuseRunChat,
      },
      async (request, reply) => {
        const refusal = whyAgentCannotSend();
        if (refusal) return reply.code(503).send({ error: refusal });
        try {
          const chatId = plainId(request.params.id);
          const replyId = await replies.start({
            ...request.body,
            chatId,
            files: request.body.files?.map(({ id, name }) => ({ id: plainId(id), name })),
            refusal: await credit.whyUsedUp(),
          });
          return reply.code(202).send({ replyId });
        } catch (error) {
          if (error instanceof SendIdReusedError) {
            const message = 'This sendId was already used for another message';
            return reply.code(409).send({ error: message });
          }
          throw error;
        }
      },
    );

    routes.post<WithId & { Body: ActBody }>(
      '/api/chats/:id/compact',
      { schema: { params: idSchema, body: actSchema }, preHandler: refuseRunChat },
      async (request, reply) => {
        const refusal = whyAgentCannotSend();
        if (refusal) return reply.code(503).send({ error: refusal });
        const replyId = await replies.compact(plainId(request.params.id), {
          refusal: await credit.whyUsedUp(),
          lastMessageId: request.body?.lastMessageId,
        });
        return reply.code(202).send({ replyId });
      },
    );

    routes.post<WithId & { Body: ActBody }>(
      '/api/chats/:id/clear',
      { schema: { params: idSchema, body: actSchema } },
      async (request, reply) => {
        await replies.clear(plainId(request.params.id), {
          lastMessageId: request.body?.lastMessageId,
        });
        return reply.code(204).send();
      },
    );

    routes.get<WithId & { Querystring: { after?: string } }>(
      '/api/replies/:id/events',
      {
        schema: {
          params: idSchema,
          querystring: { type: 'object', properties: { after: eventNumberSchema } },
          headers: { type: 'object', properties: { 'last-event-id': eventNumberSchema } },
        },
      },
      async (request, reply) => {
        const pageLeft = new AbortController();
        reply.raw.once('close', () => pageLeft.abort());

        const replyId = plainId(request.params.id);
        if (!(await store.readReply(replyId))) {
          return reply.code(404).send({ error: 'This reply does not exist' });
        }
        const after = Number(request.headers['last-event-id'] ?? request.query.after ?? 0);
        const events = streamEvents({
          store,
          replies,
          replyId,
          after,
          loginExpiresAt: request.loginExpiresAt,
          pageLeft: pageLeft.signal,
        });
        return reply.header('content-type', 'text/event-stream').send(Readable.from(events));
      },
    );

    routes.get<WithId>(
      '/api/tool-calls/:id',
      { schema: { params: idSchema } },
      async (request, reply) => {
        const toolCall = await store.readToolCall(plainId(request.params.id));
        if (!toolCall) return reply.code(404).send({ error: NO_SUCH_STEP });
        return toolCall;
      },
    );

    // Posts, because an explanation that is not stored yet costs a paid call.
    routes.post<WithId & { Body: ExplainBody }>(
      '/api/tool-calls/:id/explanation',
      { schema: { params: idSchema, body: explainSchema } },
      async (request, reply) => {
        const step = await store.readStepCommand(plainId(request.params.id));
        if (!step) return reply.code(404).send({ error: NO_SUCH_STEP });
        const { chatId, name, command } = step;
        if (name !== 'Bash' || typeof command !== 'string' || command.trim() === '') {
          return reply.code(409).send({ error: 'This step has no command to explain' });
        }
        // A step holds the text also when the gate refused it for its length.
        if (command.length > COMMAND_CHARACTERS_LIMIT) {
          return reply.code(409).send({ error: 'This command is too long to explain' });
        }
        const skipIfFailed = request.body?.skipIfFailed;
        return { explanation: await explanations.explain({ chatId, command, skipIfFailed }) };
      },
    );

    routes.post<WithId & { Body: ExplainBody }>(
      '/api/commands/:id/explanation',
      { schema: { params: idSchema, body: explainSchema } },
      async (request, reply) => {
        const command = await store.readCommandText(plainId(request.params.id));
        if (!command) return reply.code(404).send({ error: NO_SUCH_COMMAND });
        const skipIfFailed = request.body?.skipIfFailed;
        return { explanation: await explanations.explain({ ...command, skipIfFailed }) };
      },
    );

    // A group of their own, because a body that is not a decision has another refusal.
    routes.register(async (commands) => {
      commands.setErrorHandler(sendCommandError);

      commands.post<WithId & { Body: DecisionBody }>(
        '/api/commands/:id/decision',
        { schema: { params: idSchema, body: decisionSchema } },
        async (request, reply) => {
          const commandId = plainId(request.params.id);
          const { decision, alwaysAllow = false } = request.body;
          const chatId = await store.chatOfCommand(commandId);
          if (chatId === undefined) {
            throw new CommandNotFoundError(`Command ${commandId} does not exist`);
          }
          const isRun = await store.isRunChat(chatId);
          if (isRun && loopRuns === undefined) {
            return reply.code(409).send({ error: NO_LOOPS });
          }
          if (decision === 'deny') {
            if (isRun) await loopRuns?.deny({ commandId, chatId }, store.denyCommand);
            else await store.denyCommand(commandId, new Date());
            return reply.code(204).send();
          }

          const refusal = whyAgentCannotSend();
          if (refusal) return reply.code(503).send({ error: refusal });
          if (isRun && loopRuns) {
            const approval = { commandId, chatId, alwaysAllow };
            const outcome = await loopRuns.allow(approval, replies.approve);
            if ('refused' in outcome) return reply.code(409).send({ error: outcome.sentence });
            return reply.code(202).send(outcome);
          }
          const replyId = await replies.approve({
            commandId,
            chatId,
            alwaysAllow,
            refusal: await credit.whyUsedUp(),
          });
          return reply.code(202).send({ replyId });
        },
      );

      commands.get('/api/always-allowed-commands', async () => ({
        alwaysAllowedCommands: await store.listAlwaysAllowedCommands(),
      }));

      commands.delete<WithId>(
        '/api/always-allowed-commands/:id',
        { schema: { params: idSchema } },
        async (request, reply) => {
          const isRemoved = await store.removeAlwaysAllowedCommand(request.params.id);
          if (!isRemoved) {
            return reply.code(404).send({ error: 'This always allowed command does not exist' });
          }
          return reply.code(204).send();
        },
      );
    });

    // A group of their own, so only these routes take bytes, and they take nothing else.
    routes.register(async (files) => {
      files.setErrorHandler(sendFileError);
      files.removeAllContentTypeParsers();
      files.addContentTypeParser(
        'application/octet-stream',
        { parseAs: 'buffer' },
        async (_request: FastifyRequest, body: Buffer) => body,
      );

      files.post('/api/files', { bodyLimit: FILE_BYTES_LIMIT }, async (request, reply) => {
        const bytes = request.body;
        // A request with no body reaches this without one.
        if (!Buffer.isBuffer(bytes)) return reply.code(415).send({ error: NOT_SENT_AS_FILE });
        const check = checkFile(bytes);
        if ('refusal' in check) return reply.code(check.status).send({ error: check.refusal });

        const { mediaType } = check;
        const id = await store.saveFile({ mediaType, bytes }, new Date());
        return reply.code(201).send({ id, mediaType, sizeBytes: bytes.length });
      });

      files.get<WithId>(
        '/api/files/:id',
        { schema: { params: idSchema } },
        async (request, reply) => {
          const file = await store.readFile(request.params.id);
          if (!file) return reply.code(404).send({ error: 'This file does not exist' });
          const isText = file.mediaType === 'text/plain';
          return reply
            .headers(FILE_HEADERS)
            .header('content-type', isText ? 'text/plain; charset=utf-8' : file.mediaType)
            .send(file.bytes);
        },
      );
    });

    routes.post<WithId>(
      '/api/replies/:id/stop',
      { schema: { params: idSchema } },
      async (request, reply) => {
        const replyId = plainId(request.params.id);
        let outcome: StopOutcome;
        try {
          outcome = await stopReply(replyId);
        } catch (error) {
          // The owner wants no more of it, also when the store does not answer.
          if (!(await replies.stop(replyId))) throw error;
          console.error(`A reply was stopped though the store failed (${errorKind(error)})`);
          return reply.code(204).send();
        }
        if (outcome === 'stopped') return reply.code(204).send();
        if (outcome === 'unknown') {
          return reply.code(404).send({ error: 'This reply does not exist' });
        }
        return reply.code(409).send({ error: 'This reply is not running' });
      },
    );
  });
}

function addMemoryRoutes(routes: FastifyInstance, memories: Memories) {
  routes.setErrorHandler(sendMemoryError);

  routes.get('/api/memories/pin-suggestions', async () => ({
    pinSuggestions: await memories.pinSuggestions(),
  }));

  routes.post<WithId & { Body: { saveId: string } }>(
    '/api/memories/:id/undo',
    { schema: { params: idSchema, body: undoSchema }, errorHandler: sendUndoError },
    async (request, reply) => {
      const memoryId = plainId(request.params.id);
      const refusal = await memories.undo(memoryId, plainId(request.body.saveId), new Date());
      if (refusal) return sendRefusal(refusal, reply);
      return reply.code(204).send();
    },
  );

  routes.put<WithId & { Body: { isPinned: boolean } }>(
    '/api/memories/:id/pin',
    { schema: { params: idSchema, body: pinSchema } },
    async (request, reply) => {
      const memoryId = plainId(request.params.id);
      const refusal = await memories.setPinned(memoryId, request.body.isPinned, new Date());
      if (refusal) return sendRefusal(refusal, reply);
      return reply.code(204).send();
    },
  );
}

function addMemoryReadRoutes(routes: FastifyInstance, memoryReads: MemoryReads) {
  routes.setErrorHandler(sendReadError);

  routes.get('/api/memories', () => memoryReads.all(new Date()));

  // The query stands in the body, because an address can end up in a log.
  routes.post<{ Body: { query: string } }>(
    '/api/memories/search',
    { schema: { body: memorySearchSchema } },
    async (request) => ({ memories: await memoryReads.search(request.body.query, new Date()) }),
  );

  routes.get<WithId>(
    '/api/memories/:id',
    { schema: { params: idSchema } },
    async (request, reply) => {
      const memory = await memoryReads.one(plainId(request.params.id), new Date());
      if (!memory) return reply.code(404).send({ error: NO_SUCH_MEMORY });
      return memory;
    },
  );
}

function addOwnerRoutes(routes: FastifyInstance, ownerChanges: OwnerChanges) {
  routes.delete<WithId & { Body: { olderVersions: number } }>(
    '/api/memories/:id',
    {
      schema: { params: idSchema, body: memoryDeletionSchema },
      errorHandler: sendMemoryDeletionError,
    },
    async (request, reply) => {
      const memoryId = plainId(request.params.id);
      const refusal = await ownerChanges.delete(memoryId, request.body.olderVersions, new Date());
      if (!refusal) return reply.code(204).send();
      const { sentence, ...reason } = refusal;
      if (reason.refused === 'unknown_memory') return reply.code(404).send({ error: sentence });
      return reply.code(409).send({ error: sentence, ...reason });
    },
  );

  routes.put<WithId & { Body: { text: string } }>(
    '/api/memories/:id/text',
    { schema: { params: idSchema, body: correctionSchema }, errorHandler: sendCorrectionError },
    async (request, reply) => {
      const memoryId = plainId(request.params.id);
      const outcome = await ownerChanges.correct(memoryId, request.body.text, new Date());
      if (!('refused' in outcome)) return outcome;
      const { sentence, ...reason } = outcome;
      if (reason.refused === 'unknown_memory') return reply.code(404).send({ error: sentence });
      return reply.code(409).send({ error: sentence, ...reason });
    },
  );
}

function addExportRoute(routes: FastifyInstance, memoryExport: MemoryExport) {
  routes.setErrorHandler(sendExportError);

  // A post, because it takes the server seconds, which no link of another page may start.
  routes.post<{ Body: { withReplaced: boolean } }>(
    '/api/memories/export',
    { schema: { body: memoryExportSchema } },
    async (request, reply) => {
      const pageLeft = new AbortController();
      reply.raw.once('close', () => pageLeft.abort());

      // The connection can have closed before this began to listen.
      if (reply.raw.destroyed) pageLeft.abort();

      const { withReplaced } = request.body;
      const made = await memoryExport.make(withReplaced, new Date(), pageLeft.signal);
      if ('refused' in made) {
        const { refused, sentence } = made;
        return reply.code(refused === 'too_much' ? 413 : 503).send({ error: sentence, refused });
      }
      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="${made.name}"`)
        .send(made.zip);
    },
  );
}

function sendRefusal({ refused, sentence }: Refusal, reply: FastifyReply) {
  if (refused === 'unknown_memory') return reply.code(404).send({ error: sentence });
  return reply.code(409).send({ error: sentence, refused });
}

function memoryLists({ deleted, staying }: ChatMemories) {
  return { deleted, staying, olderVersionsNote: OLDER_VERSIONS_NOTE };
}

// Replies and chats are looked up by id as text, where `007` is not `7`.
function plainId(id: string): string {
  return BigInt(id).toString();
}

function sendCommandError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext === 'body') return reply.code(400).send({ error: NOT_A_DECISION });
  if (error instanceof CommandNotFoundError) {
    return reply.code(404).send({ error: NO_SUCH_COMMAND });
  }
  if (error instanceof CommandDecidedError) {
    return reply.code(409).send({ error: 'This command no longer waits for a decision' });
  }
  if (error instanceof CommandCannotRunError) {
    return reply.code(409).send({ error: error.message });
  }
  return sendError(error, request, reply);
}

function sendDeletionError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext === 'body') {
    return reply.code(400).send({ error: NOT_A_CONFIRMATION });
  }
  if (error instanceof ChatMemoriesUnconfirmedError) {
    const message =
      error.count === 1
        ? 'This chat has 1 memory that would be deleted with it, and the request does not say whether to keep it'
        : `This chat has ${error.count} memories that would be deleted with it, and the request does not say which to keep`;
    return reply.code(428).send({ error: message });
  }
  if (error instanceof ChatMemoriesChangedError) {
    const message = 'The memories of this chat have changed';
    return reply.code(409).send({ error: message, ...memoryLists(error.memories) });
  }
  return sendError(error, request, reply);
}

function sendUndoError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext === 'body') return reply.code(400).send({ error: NOT_AN_UNDO });
  return sendError(error, request, reply);
}

function sendMemoryError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext === 'body') return reply.code(400).send({ error: NOT_A_PIN });
  return sendError(error, request, reply);
}

function sendMemoryDeletionError(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (error.validationContext === 'body') {
    return reply.code(400).send({ error: NOT_A_MEMORY_DELETION });
  }
  return sendError(error, request, reply);
}

function sendCorrectionError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext === 'body') return reply.code(400).send({ error: NOT_A_CORRECTION });
  return sendError(error, request, reply);
}

function sendReadError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext === 'body')
    return reply.code(400).send({ error: NOT_A_MEMORY_SEARCH });
  if (error.code === STATEMENT_ENDED) {
    console.error(`A read of the memories took too long (${errorKind(error)})`);
    return reply.code(503).send({ error: 'The memories could not be read in time' });
  }
  return sendError(error, request, reply);
}

function sendExportError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext === 'body') {
    return reply.code(400).send({ error: NOT_A_MEMORY_EXPORT });
  }
  // The page closed the connection, so nobody reads this answer and nothing has failed.
  if (error.name === 'AbortError') return reply.code(503).send({ error: 'The export was ended' });
  return sendReadError(error, request, reply);
}

function sendFileError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    return reply.code(413).send({ error: 'A file may be at most 7 MiB' });
  }
  if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
    return reply.code(415).send({ error: NOT_SENT_AS_FILE });
  }
  return sendError(error, request, reply);
}

function sendError(error: FastifyError, _request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext) {
    return reply.code(400).send({ error: VALIDATION_ERRORS[error.validationContext] });
  }
  if (error instanceof ChatNotFoundError) {
    return reply.code(404).send({ error: NO_SUCH_CHAT });
  }
  if (error instanceof ChatBusyError) {
    return reply.code(409).send({ error: 'This chat already has a reply running' });
  }
  if (error instanceof RunChatError) {
    const message = 'This chat is a run of a loop. It takes no message and cannot be changed';
    return reply.code(409).send({ error: message });
  }
  if (error instanceof ChatMovedOnError) {
    return reply.code(409).send({ error: 'This chat has a newer message' });
  }
  if (error instanceof FileNotFreeError) {
    const message = 'A file of this message does not exist or already belongs to a message';
    return reply.code(409).send({ error: message });
  }
  if (error instanceof FilesTooLargeError) {
    return reply.code(413).send({ error: error.message });
  }
  if (error instanceof PaidCallRefusedError) {
    return reply.code(402).send({ error: error.message });
  }
  if (error instanceof NothingToCompactError) {
    return reply.code(409).send({ error: 'This chat has nothing to compact' });
  }
  if (error instanceof AgentUnavailableError) {
    return reply.code(503).send({ error: error.message });
  }
  if (error instanceof ExplanationFailedError) {
    return reply.code(502).send({ error: 'This command was not explained' });
  }
  if (error instanceof ShuttingDownError) {
    return reply.code(503).send({ error: 'The server is shutting down' });
  }
  // Fastify's own refusals, such as a body that is not JSON.
  if (error.statusCode !== undefined && error.statusCode < 500) {
    return reply.code(error.statusCode).send({ error: error.message });
  }
  console.error(`A chat request failed (${errorKind(error)})`);
  return reply.code(500).send({ error: 'Something went wrong on the server' });
}

/** Sends the stored events after a number, then each new one until the reply ends. */
async function* streamEvents(input: {
  store: Pick<Store, 'readReply' | 'readReplyEvents'>;
  replies: Replies;
  replyId: string;
  after: number;
  loginExpiresAt: number | undefined;
  pageLeft: AbortSignal;
}): AsyncGenerator<string, void, void> {
  const { store, replies, replyId, loginExpiresAt, pageLeft } = input;
  const pause = createPause();
  let lastNumber = input.after;
  let hasChanged = false;
  let hasEnded = pageLeft.aborted;
  let lost: { error: string } | undefined;

  function end() {
    hasEnded = true;
    pause.wake();
  }

  // Timers stand still while the machine sleeps, so the clock is read as well.
  function isOver(): boolean {
    return hasEnded || (loginExpiresAt !== undefined && Date.now() >= loginExpiresAt);
  }

  pageLeft.addEventListener('abort', end);
  let loginTimer: NodeJS.Timeout | undefined;
  if (loginExpiresAt !== undefined) {
    const remaining = loginExpiresAt - Date.now();
    loginTimer = setTimeout(end, Math.min(remaining, LONGEST_TIMER_MILLISECONDS));
  }
  const unsubscribe = replies.subscribe(replyId, (failure) => {
    lost = failure;
    hasChanged = true;
    pause.wake();
  });

  try {
    // The first bytes make the server send its headers, so the page knows the stream is open.
    yield ': open\n\n';
    while (!isOver()) {
      hasChanged = false;
      // A loss that comes during the reads waits for the next round, which sends what was saved.
      const lostBefore = lost;
      // The status is read first: once a reply has ended, the events read after it are complete.
      const reply = await store.readReply(replyId);
      if (isOver()) return;
      for (const event of await store.readReplyEvents(replyId, lastNumber)) {
        if (isOver()) return;
        yield `id: ${event.number}\n${eventText(event.kind, event.payload)}`;
        // An end saved late can come before the status that was read, and nothing follows it.
        if (event.kind === 'finished') return;
        lastNumber = event.number;
      }
      if (reply?.status !== 'running' || isOver()) return;
      if (lostBefore) {
        yield lostText(lostBefore);
        return;
      }

      while (!hasChanged && !isOver()) {
        await pause.wait();
        if (!hasChanged && !isOver()) yield ': waiting\n\n';
      }
    }
  } catch (error) {
    // The page sees the stream end and connects again.
    console.error(`An event stream broke off (${errorKind(error)})`);
    // What loses a reply's end often makes the store unreadable too.
    if (lost && !isOver()) yield lostText(lost);
  } finally {
    clearTimeout(loginTimer);
    pageLeft.removeEventListener('abort', end);
    unsubscribe();
  }
}

/** `wait` resolves at the next `wake`, or when a comment is due. */
function createPause(): { wait: () => Promise<void>; wake: () => void } {
  let wake = () => {};
  return {
    wait: () =>
      new Promise((resolve) => {
        const commentTimer = setTimeout(resolve, COMMENT_MILLISECONDS);
        wake = () => {
          clearTimeout(commentTimer);
          resolve();
        };
      }),
    wake: () => wake(),
  };
}

function lostText({ error }: { error: string }): string {
  return eventText('finished', { status: 'failed', error });
}

function eventText(kind: string, payload: object): string {
  return `event: ${kind}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function either(names: readonly string[]): string {
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}
