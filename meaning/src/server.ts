import { createServer, type Server, type Socket } from 'node:net';
import type { Embed } from './model.ts';
import { type Answer, answerTo } from './requests.ts';

// Over 32 texts of 2,000 characters when each byte of them is written as an escape.
const LINE_BYTES_LIMIT = 1_000_000;
const CONNECTIONS_LIMIT = 16;
// From the connection or the last answer to the end of the next line.
const LINE_TIME_LIMIT_MILLISECONDS = 30_000;
// From the moment the answer is ready until the connection has taken all of it.
const ANSWER_TIME_LIMIT_MILLISECONDS = 10_000;
const NEWLINE = 0x0a;

type MeaningServer = {
  server: Server;
  /** Ends every connection. It resolves when the server is closed. */
  stop(): Promise<void>;
};

/** Each line is a request and gets one line as its answer. A connection's requests run in turn. */
export function createMeaningServer(options: {
  embed: Embed;
  idleSeconds: number;
  /** Called when no request has run for `idleSeconds`. */
  onIdle: () => void;
}): MeaningServer {
  const { embed, idleSeconds, onIdle } = options;
  const connections = new Set<Socket>();
  let runningRequests = 0;
  let idleTimer: NodeJS.Timeout | undefined;

  function startIdleCount(): void {
    idleTimer = setTimeout(onIdle, idleSeconds * 1_000);
  }

  async function answerLine(connection: Socket, line: string | undefined): Promise<void> {
    clearTimeout(idleTimer);
    runningRequests += 1;
    const answer =
      line === undefined
        ? { id: null, error: `A line must have at most ${LINE_BYTES_LIMIT} bytes` }
        : await answerTo(line, embed, () => !connection.writable);
    if (answer !== undefined) await send(connection, answer);
    runningRequests -= 1;
    if (runningRequests === 0 && server.listening) startIdleCount();
  }

  async function serve(connection: Socket): Promise<void> {
    let lineTimer = endLater(connection, LINE_TIME_LIMIT_MILLISECONDS);
    try {
      for await (const line of linesFrom(connection)) {
        clearTimeout(lineTimer);
        await answerLine(connection, line);
        lineTimer = endLater(connection, LINE_TIME_LIMIT_MILLISECONDS);
      }
    } catch (error) {
      // An error of the connection arrives here, also one of sending. Nobody waits for an answer then.
      if (!connection.destroyed) throw error;
    } finally {
      clearTimeout(lineTimer);
    }
  }

  // When a client ends its side, Node ends this one too. It is then no longer writable, which stops the
  // work for a client that has left.
  const server = createServer((connection) => {
    connections.add(connection);
    connection.once('close', () => connections.delete(connection));
    serve(connection);
  });
  server.maxConnections = CONNECTIONS_LIMIT;
  server.once('listening', startIdleCount);

  function stop(): Promise<void> {
    clearTimeout(idleTimer);
    return new Promise((resolve) => {
      server.close(() => resolve());
      for (const connection of connections) connection.destroy();
    });
  }

  return { server, stop };
}

function endLater(connection: Socket, milliseconds: number): NodeJS.Timeout {
  return setTimeout(() => connection.destroy(), milliseconds);
}

/** Each whole line, or undefined for one over the limit, of which nothing is kept. */
async function* linesFrom(connection: Socket): AsyncGenerator<string | undefined> {
  let pieces: Buffer[] = [];
  let byteCount = 0;

  function add(piece: Buffer): void {
    byteCount += piece.length;
    if (byteCount > LINE_BYTES_LIMIT) pieces = [];
    else pieces.push(piece);
  }

  for await (const chunk of connection) {
    let rest: Buffer = chunk;
    let lineEnd = rest.indexOf(NEWLINE);
    while (lineEnd !== -1) {
      add(rest.subarray(0, lineEnd));
      const line =
        byteCount > LINE_BYTES_LIMIT ? undefined : Buffer.concat(pieces).toString('utf8');
      pieces = [];
      byteCount = 0;
      yield line;
      rest = rest.subarray(lineEnd + 1);
      lineEnd = rest.indexOf(NEWLINE);
    }
    add(rest);
  }
}

/** Ends when the connection has taken the whole answer or is closed. */
async function send(connection: Socket, answer: Answer): Promise<void> {
  const timer = endLater(connection, ANSWER_TIME_LIMIT_MILLISECONDS);
  await new Promise<void>((resolve) => {
    connection.write(`${JSON.stringify(answer)}\n`, () => resolve());
  });
  clearTimeout(timer);
}
