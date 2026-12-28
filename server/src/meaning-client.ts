import { createConnection, type Socket } from 'node:net';
import type { Embedder } from './memory.ts';
import { errorKind } from './replies.ts';

/** The first answer after a start of the meaning process has taken up to 2.8 seconds. */
export const MEANING_WAIT_MILLISECONDS = 3_500;

// The longest answer, 32 vectors of 384 numbers, takes about 300,000 bytes.
const ANSWER_BYTES_LIMIT = 1_000_000;
const LOG_PAUSE_MILLISECONDS = 60_000;
const VECTOR_NUMBERS = 384;

/** Its message is for the log, so it holds nothing of the texts or the answer. */
class UnusableAnswerError extends Error {}

/** Never throws for what the meaning process does: the answer is then undefined. */
export function createMeaningClient(input: {
  /** Undefined when no meaning model is set. */
  socketPath?: string;
  waitMilliseconds: number;
}): Embedder {
  const { socketPath, waitMilliseconds } = input;
  let lastId = 0;
  let lastLoggedAt: number | undefined;

  function logFailure(error: unknown): void {
    const now = performance.now();
    if (lastLoggedAt !== undefined && now - lastLoggedAt < LOG_PAUSE_MILLISECONDS) return;
    lastLoggedAt = now;
    const kind = error instanceof UnusableAnswerError ? error.message : errorKind(error);
    console.error(`The meaning model gave no usable answer (${kind})`);
  }

  return {
    async embed(texts, as) {
      if (socketPath === undefined) return undefined;
      if (texts.length === 0) return [];
      lastId += 1;
      const id = lastId;
      try {
        const request = `${JSON.stringify({ id, as, texts })}\n`;
        const line = await exchange(socketPath, request, waitMilliseconds);
        return vectorsFrom(line, id, texts.length);
      } catch (error) {
        logFailure(error);
        return undefined;
      }
    },
  };
}

/** One connection for one request. It stays open on this side until the answer has come. */
async function exchange(
  socketPath: string,
  request: string,
  waitMilliseconds: number,
): Promise<string> {
  const connection = createConnection(socketPath);
  const timer = setTimeout(() => {
    connection.destroy(new UnusableAnswerError('no answer in time'));
  }, waitMilliseconds);
  try {
    connection.write(request);
    return await readLine(connection);
  } finally {
    clearTimeout(timer);
    connection.destroy();
  }
}

async function readLine(connection: Socket): Promise<string> {
  const pieces: Buffer[] = [];
  let byteCount = 0;
  for await (const piece of connection) {
    byteCount += piece.length;
    if (byteCount > ANSWER_BYTES_LIMIT) {
      throw new UnusableAnswerError('an answer that is too long');
    }
    const lineEnd = piece.indexOf('\n');
    if (lineEnd !== -1) {
      pieces.push(piece.subarray(0, lineEnd));
      return Buffer.concat(pieces).toString('utf8');
    }
    pieces.push(piece);
  }
  throw new UnusableAnswerError('a close without a whole answer');
}

function vectorsFrom(line: string, id: number, textCount: number): number[][] {
  const answer: unknown = JSON.parse(line);
  if (typeof answer !== 'object' || answer === null) {
    throw new UnusableAnswerError('an answer in another form');
  }
  if ('error' in answer) throw new UnusableAnswerError('an error from the meaning process');
  if (!('id' in answer) || answer.id !== id) {
    throw new UnusableAnswerError('an answer to another request');
  }
  if (!('vectors' in answer) || !Array.isArray(answer.vectors)) {
    throw new UnusableAnswerError('an answer in another form');
  }
  if (answer.vectors.length !== textCount || !answer.vectors.every(isUsableVector)) {
    throw new UnusableAnswerError('unusable vectors');
  }
  return answer.vectors;
}

/** Whether it can be stored in a vector column and compared with others. */
export function isUsableVector(vector: unknown): vector is number[] {
  if (!Array.isArray(vector) || vector.length !== VECTOR_NUMBERS) return false;
  // Postgres keeps half the digits of a number, and one such as 1e300 is too large for that.
  const areStorable = vector.every(
    (number) => typeof number === 'number' && Number.isFinite(Math.fround(number)),
  );
  // A vector of zeros is at no distance from anything.
  return areStorable && vector.some((number) => Math.fround(number) !== 0);
}
