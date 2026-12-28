import { type IncomingMessage, request } from 'node:http';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { errorKind } from './replies.ts';

// The agent's call should end with an answer, while a fetch can go on for 20 minutes.
const WAIT_MILLISECONDS = 50_000;
// The longest answer of the code helper has about 2,720,000 characters, and JSON writes one in at
// most six bytes. No more than that, because many small values can take 30 times their bytes in
// memory once parsed.
const ANSWER_BYTES_LIMIT = 17_000_000;

const HELPER_AWAY = {
  ok: false,
  refusal: 'helper_away',
  message: 'The code helper gave no usable answer; ask again once after a minute, then stop.',
} as const;
const STILL_WORKING = {
  ok: false,
  refusal: 'still_working',
  message: 'The code helper is still working on this; ask the same again in a minute.',
} as const;

export type HelperAnswer =
  | { ok: true; [member: string]: unknown }
  | { ok: false; refusal: string; message: string; [member: string]: unknown };

export type CodeHelperClient = {
  /** Never throws for what the code helper does: that gives the refusal `helper_away`. */
  ask(operation: string, body: Record<string, unknown>): Promise<HelperAnswer>;
};

/** Its message is for the log, so it holds nothing of the answer. */
class UnusableAnswerError extends Error {}

export function createCodeHelperClient(input: {
  socketPath: string;
  copiesDirectory: string;
  waitMilliseconds?: number;
}): CodeHelperClient {
  const { socketPath, copiesDirectory, waitMilliseconds = WAIT_MILLISECONDS } = input;
  const reposFolder = join(resolve(copiesDirectory), 'repos');

  return {
    async ask(operation, body) {
      const signal = AbortSignal.timeout(waitMilliseconds);
      try {
        const response = await post({ socketPath, operation, body, signal });
        const answer = answerFrom(await readText(response));
        if (operation === 'open' && answer.ok && !isInside(reposFolder, answer.folder)) {
          throw new UnusableAnswerError('a folder outside the copies');
        }
        return answer;
      } catch (error) {
        if (signal.aborted) return { ...STILL_WORKING };
        const reason = error instanceof UnusableAnswerError ? error.message : errorKind(error);
        console.error(`The code helper gave no usable answer (${reason})`);
        return { ...HELPER_AWAY };
      }
    },
  };
}

function post(input: {
  socketPath: string;
  operation: string;
  body: Record<string, unknown>;
  signal: AbortSignal;
}): Promise<IncomingMessage> {
  const { socketPath, operation, body, signal } = input;
  return new Promise((resolveResponse, reject) => {
    // Without an agent, because the code helper takes one request a connection.
    const asked = request({
      socketPath,
      path: `/${operation}`,
      method: 'POST',
      agent: false,
      signal,
    });
    asked.on('response', resolveResponse);
    asked.on('error', reject);
    // A change to another protocol (status 101) ends in neither a response nor an error.
    asked.on('close', () => reject(new UnusableAnswerError('a close without an answer')));
    asked.end(JSON.stringify(body));
  });
}

async function readText(response: IncomingMessage): Promise<string> {
  if (response.statusCode !== 200) {
    response.destroy();
    throw new UnusableAnswerError(`status ${response.statusCode}`);
  }
  const pieces: Buffer[] = [];
  let size = 0;
  // Leaving the loop early closes the connection.
  for await (const piece of response) {
    size += piece.length;
    if (size > ANSWER_BYTES_LIMIT) throw new UnusableAnswerError('an answer that is too long');
    pieces.push(piece);
  }
  return Buffer.concat(pieces).toString('utf8');
}

function answerFrom(text: string): HelperAnswer {
  const answer: unknown = JSON.parse(text);
  if (!isHelperAnswer(answer)) throw new UnusableAnswerError('an answer in another form');
  return answer;
}

function isHelperAnswer(value: unknown): value is HelperAnswer {
  if (typeof value !== 'object' || value === null || !('ok' in value)) return false;
  if (value.ok === true) return true;
  if (value.ok !== false || !('refusal' in value) || !('message' in value)) return false;
  return typeof value.refusal === 'string' && typeof value.message === 'string';
}

function isInside(parent: string, folder: unknown): boolean {
  if (typeof folder !== 'string' || !isAbsolute(folder)) return false;
  return resolve(folder).startsWith(parent + sep);
}
