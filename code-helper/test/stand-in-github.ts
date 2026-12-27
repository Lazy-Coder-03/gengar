import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type StandInRequest = {
  method: string;
  /** Without the query, and as it was sent: `%2F` stays `%2F`. */
  path: string;
  query: Record<string, string>;
  headers: IncomingHttpHeaders;
};

export type StandInAnswer = {
  /** 200 when left out. */
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as it is, in place of `body`. */
  rawBody?: string | Buffer;
  delayMilliseconds?: number;
};

export type StandInGithub = {
  url: string;
  /** Every request so far, the oldest first. */
  requests: StandInRequest[];
  /** What a path answers from now on. A path without an answer gives a 404. */
  answer(path: string, answer: StandInAnswer | ((request: StandInRequest) => StandInAnswer)): void;
  close(): Promise<void>;
};

const NOTHING_THERE: StandInAnswer = { status: 404, body: { message: 'Not Found' } };

/** Answers in the place of GitHub's API, on a free port of this machine. */
export async function createStandInGithub(): Promise<StandInGithub> {
  const requests: StandInRequest[] = [];
  const answers = new Map<string, (request: StandInRequest) => StandInAnswer>();

  const server = createServer((incoming, response) => {
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
    const request = {
      method: incoming.method ?? '',
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: incoming.headers,
    };
    requests.push(request);

    const answer = answers.get(request.path)?.(request) ?? NOTHING_THERE;
    if (answer.delayMilliseconds === undefined) {
      send(response, answer);
      return;
    }
    const timer = setTimeout(() => send(response, answer), answer.delayMilliseconds);
    response.once('close', () => clearTimeout(timer));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    answer(path, answer) {
      answers.set(path, typeof answer === 'function' ? answer : () => answer);
    },
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

function send(response: ServerResponse, answer: StandInAnswer): void {
  response.statusCode = answer.status ?? 200;
  if (answer.statusText !== undefined) response.statusMessage = answer.statusText;
  response.setHeader('content-type', 'application/json; charset=utf-8');
  for (const [name, value] of Object.entries(answer.headers ?? {})) response.setHeader(name, value);
  response.end(answer.rawBody ?? JSON.stringify(answer.body ?? {}));
}
