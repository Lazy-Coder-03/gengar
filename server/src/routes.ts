import type { ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { errorKind, type Replies, ShuttingDownError } from './replies.ts';
import { ChatBusyError, ChatNotFoundError, type Store } from './store.ts';

const COMMENT_MILLISECONDS = 15_000;
// The longest wait a timer takes. A longer one would end at once.
const LONGEST_TIMER_MILLISECONDS = 2 ** 31 - 1;
// 100,000 characters written as JSON escapes take up to 1.2 MB.
const MESSAGE_BODY_LIMIT = 2 * 1024 * 1024;

const idSchema = {
  type: 'object',
  properties: { id: { type: 'string', pattern: '^[0-9]{1,18}$' } },
};

const messageSchema = {
  type: 'object',
  required: ['text'],
  // Fastify would drop properties that `additionalProperties` refuses, and accept the rest.
  propertyNames: { enum: ['text'] },
  properties: {
    // Postgres refuses NUL characters in text.
    text: { type: 'string', minLength: 1, maxLength: 100_000, pattern: '^[^\\u0000]*$' },
  },
};

const eventNumberSchema = { type: 'string', pattern: '^[0-9]{1,18}$' };

const VALIDATION_ERRORS: Record<string, string> = {
  params: 'An id must be a number of 1 to 18 digits',
  body: 'A message must be a text of 1 to 100,000 characters, and nothing else',
  querystring: 'An event number must be 0 or a whole number above it',
  headers: 'An event number must be 0 or a whole number above it',
};

type WithId = { Params: { id: string } };

export function addChatRoutes(
  app: FastifyInstance,
  {
    store,
    replies,
    whyAgentCannotSend,
  }: {
    store: Pick<Store, 'createChat' | 'listChats' | 'readChat' | 'readReply' | 'readReplyEvents'>;
    replies: Replies;
    whyAgentCannotSend: () => string | undefined;
  },
) {
  const openStreams = new Set<ServerResponse>();

  // Closing waits for open requests before `onClose` runs, so both have to end here.
  app.addHook('preClose', async () => {
    await replies.stopAll();
    for (const response of openStreams) response.destroy();
  });

  app.register(async (routes) => {
    routes.setErrorHandler(sendError);

    routes.post('/api/chats', async (_request, reply) => {
      return reply.code(201).send({ id: await store.createChat() });
    });

    routes.get('/api/chats', async () => ({ chats: await store.listChats() }));

    routes.get<WithId>(
      '/api/chats/:id',
      { schema: { params: idSchema } },
      async (request, reply) => {
        const messages = await store.readChat(request.params.id);
        if (!messages) return reply.code(404).send({ error: 'This chat does not exist' });
        return { messages };
      },
    );

    routes.post<WithId & { Body: { text: string } }>(
      '/api/chats/:id/messages',
      {
        bodyLimit: MESSAGE_BODY_LIMIT,
        schema: { params: idSchema, body: messageSchema },
        preValidation: refuseOtherTypesOfText,
      },
      async (request, reply) => {
        const refusal = whyAgentCannotSend();
        if (refusal) return reply.code(503).send({ error: refusal });
        try {
          const { text } = request.body;
          const replyId = await replies.start({ chatId: request.params.id, text });
          return reply.code(202).send({ replyId });
        } catch (error) {
          if (error instanceof ChatNotFoundError) {
            return reply.code(404).send({ error: 'This chat does not exist' });
          }
          if (error instanceof ChatBusyError) {
            return reply.code(409).send({ error: 'This chat already has a reply running' });
          }
          if (error instanceof ShuttingDownError) {
            return reply.code(503).send({ error: 'The server is shutting down' });
          }
          throw error;
        }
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
        const response = reply.raw;
        const pageLeft = new AbortController();
        openStreams.add(response);
        response.once('close', () => {
          openStreams.delete(response);
          pageLeft.abort();
        });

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
        return reply
          .header('content-type', 'text/event-stream')
          .header('cache-control', 'no-store')
          .send(Readable.from(events));
      },
    );

    routes.post<WithId>(
      '/api/replies/:id/stop',
      { schema: { params: idSchema } },
      async (request, reply) => {
        const replyId = plainId(request.params.id);
        if (await replies.stop(replyId)) return reply.code(204).send();
        if (await store.readReply(replyId)) {
          return reply.code(409).send({ error: 'This reply is not running' });
        }
        return reply.code(404).send({ error: 'This reply does not exist' });
      },
    );
  });
}

// Running replies are looked up by id as text, where `007` is not `7`.
function plainId(id: string): string {
  return BigInt(id).toString();
}

// The schema check comes after this and would turn a number into text instead of refusing it.
async function refuseOtherTypesOfText(request: FastifyRequest, reply: FastifyReply) {
  const body = request.body as { text?: unknown } | null | undefined;
  if (typeof body?.text !== 'string') {
    return reply.code(400).send({ error: VALIDATION_ERRORS.body });
  }
}

function sendError(error: FastifyError, _request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext) {
    return reply.code(400).send({ error: VALIDATION_ERRORS[error.validationContext] });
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
  let lastNumber = input.after;
  let hasChanged = false;
  let hasEnded = pageLeft.aborted;
  let lost: { error: string } | undefined;
  let wake = () => {};

  function end() {
    hasEnded = true;
    wake();
  }

  pageLeft.addEventListener('abort', end);
  const loginTimer =
    loginExpiresAt === undefined
      ? undefined
      : setTimeout(end, Math.min(loginExpiresAt - Date.now(), LONGEST_TIMER_MILLISECONDS));
  const unsubscribe = replies.subscribe(replyId, (failure) => {
    lost = failure;
    hasChanged = true;
    wake();
  });

  try {
    // The first bytes make the server send its headers, so the page knows the stream is open.
    yield ': open\n\n';
    while (!hasEnded) {
      hasChanged = false;
      // The status is read first: once a reply has ended, the events read after it are complete.
      const reply = await store.readReply(replyId);
      if (hasEnded) return;
      for (const event of await store.readReplyEvents(replyId, lastNumber)) {
        if (hasEnded) return;
        yield `id: ${event.number}\n${eventText(event.kind, event.payload)}`;
        lastNumber = event.number;
      }
      if (reply?.status !== 'running') return;
      if (lost) {
        yield eventText('finished', { status: 'failed', error: lost.error });
        return;
      }

      while (!hasChanged && !hasEnded) {
        await new Promise<void>((resolve) => {
          const commentTimer = setTimeout(resolve, COMMENT_MILLISECONDS);
          wake = () => {
            clearTimeout(commentTimer);
            resolve();
          };
        });
        if (!hasChanged && !hasEnded) yield ': waiting\n\n';
      }
    }
  } catch (error) {
    // The page sees the stream end and connects again.
    console.error(`An event stream broke off (${errorKind(error)})`);
  } finally {
    clearTimeout(loginTimer);
    pageLeft.removeEventListener('abort', end);
    unsubscribe();
  }
}

function eventText(kind: string, payload: object): string {
  return `event: ${kind}\ndata: ${JSON.stringify(payload)}\n\n`;
}
