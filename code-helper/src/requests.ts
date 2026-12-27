import { createServer, type IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import { errorKind, refusal } from './refusals.ts';
import type { CreateRequestServer, Operation } from './types.ts';

// The longest inputs of any operation fit in it.
const BODY_BYTES_LIMIT = 4_096;
// From the connection to the last byte of the request. The answer can take longer.
const REQUEST_TIME_LIMIT_MILLISECONDS = 10_000;
// From the moment the answer is ready until the connection has taken all of it.
const ANSWER_TIME_LIMIT_MILLISECONDS = 10_000;
// Of all operations together. It bounds the requests to GitHub, the calls that wait for a fetch and
// the answers in memory.
const PLACE_LIMIT = 32;
// Calls of `open` can wait long for a fetch, and the other operations still need places.
const SAME_OPERATION_LIMIT = 24;

type Call = { name: string; operation: Operation; body: Record<string, unknown> };

/** Each request is `POST /<operation>` with a JSON object. Every answer to one has status 200. */
export const createRequestServer: CreateRequestServer = (operations) => {
  const requestTimers = new WeakMap<Socket, NodeJS.Timeout>();
  /** The name of the operation in each place that is taken. */
  const takenPlaces: string[] = [];

  function hasPlaceFor(name: string): boolean {
    const placesOfThisOperation = takenPlaces.filter((taken) => taken === name);
    return takenPlaces.length < PLACE_LIMIT && placesOfThisOperation.length < SAME_OPERATION_LIMIT;
  }

  async function readCall(request: IncomingMessage): Promise<Call | undefined> {
    if (request.method !== 'POST' || !request.url?.startsWith('/')) return undefined;
    const name = request.url.slice(1);
    // Every object inherits members such as `constructor`, which are no operations.
    const operation = Object.hasOwn(operations, name) ? operations[name] : undefined;
    if (operation === undefined) return undefined;

    const text = await readText(request);
    if (text === undefined) return undefined;
    clearTimeout(requestTimers.get(request.socket));

    const body = parseObject(text);
    if (body === undefined) return undefined;
    const isNamed = (member: string) => operation.members.includes(member);
    return Object.keys(body).every(isNamed) ? { name, operation, body } : undefined;
  }

  const server = createServer(async (request, response) => {
    const { socket } = request;
    // Watched from the start, because the caller can go before its answer is ready.
    const closed = new Promise<void>((resolve) => response.once('close', () => resolve()));

    /** Ends when the connection has taken the whole answer or is closed. */
    async function send(answer: string): Promise<void> {
      const timer = setTimeout(() => socket.destroy(), ANSWER_TIME_LIMIT_MILLISECONDS);
      // The connection ends with its answer, also when a part of the request is not read.
      response.setHeader('connection', 'close');
      response.setHeader('content-type', 'application/json');
      response.end(answer);
      await closed;
      clearTimeout(timer);
    }

    const call = await readCall(request);
    if (call === undefined) return send(JSON.stringify(refusal('bad_request')));
    if (!hasPlaceFor(call.name)) return send(JSON.stringify(refusal('busy')));

    takenPlaces.push(call.name);
    await send(await run(call));
    takenPlaces.splice(takenPlaces.indexOf(call.name), 1);
  });
  // A second one sent along with the first would run, and its answer could not be sent.
  server.maxRequestsPerSocket = 1;
  // The server's own time limits begin again with each byte or are checked only now and then.
  server.on('connection', (socket) => {
    const timer = setTimeout(() => socket.destroy(), REQUEST_TIME_LIMIT_MILLISECONDS);
    requestTimers.set(socket, timer);
    socket.once('close', () => clearTimeout(timer));
  });
  return server;
};

/** Undefined when the body is over the limit, or when its caller goes before the end. */
async function readText(request: IncomingMessage): Promise<string | undefined> {
  const pieces: Buffer[] = [];
  let byteCount = 0;
  try {
    // Leaving the loop early must not end the connection, which the answer still needs.
    for await (const piece of request.iterator({ destroyOnReturn: false })) {
      byteCount += piece.length;
      if (byteCount > BODY_BYTES_LIMIT) return undefined;
      pieces.push(piece);
    }
  } catch (error) {
    if (request.destroyed) return undefined;
    throw error;
  }
  return Buffer.concat(pieces).toString('utf8');
}

/** Undefined when the text is not one JSON object. */
function parseObject(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    // The error quotes the text, so nothing of it is passed on.
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/** The answer as JSON. */
async function run({ name, operation, body }: Call): Promise<string> {
  try {
    return JSON.stringify(await operation.run(body));
  } catch (error) {
    console.error(`The operation ${name} failed (${errorKind(error)})`);
    return JSON.stringify(refusal('failed'));
  }
}
