import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';

const TAKEN: StandInPushAnswer = { status: 201 };
const PIECE = Buffer.alloc(64 * 1024);

export type StandInPushAnswer =
  | {
      status: number;
      headers?: Record<string, string>;
      /** How long the body is. `Infinity` for one that never ends. */
      bodyBytes?: number;
      /** The answer comes once this has resolved. */
      after?: Promise<void>;
    }
  | 'no answer'
  | 'broken connection';

export type StandInPushRequest = {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
  /** How much of the answer has been given to the connection so far. */
  answeredBytes(): number;
  isConnectionClosed(): boolean;
};

export type StandInPushService = {
  /** Its origin, for `GENGAR_DEV_PUSH_SERVICE`. */
  url: string;
  /** Every request so far, the oldest first. */
  requests: StandInPushRequest[];
  /** What the next requests get, one answer each. Without one a request gets a 201. */
  answerNext(...answers: StandInPushAnswer[]): void;
  close(): Promise<void>;
};

/** Answers in the place of a push service, on a free port of this machine. */
export async function createStandInPushService(): Promise<StandInPushService> {
  const requests: StandInPushRequest[] = [];
  const script: StandInPushAnswer[] = [];

  const server = createServer(async (incoming, response) => {
    const { socket } = incoming;
    const body = await buffer(incoming);
    requests.push({
      method: incoming.method ?? '',
      path: incoming.url ?? '',
      headers: incoming.headers,
      body,
      answeredBytes: () => socket.bytesWritten,
      isConnectionClosed: () => socket.destroyed,
    });
    const answer = script.shift() ?? TAKEN;
    if (typeof answer === 'object') await answer.after;
    send(response, answer);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    answerNext(...answers) {
      script.push(...answers);
    },
    async close() {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

function send(response: ServerResponse, answer: StandInPushAnswer): void {
  if (answer === 'no answer') return;
  if (answer === 'broken connection') {
    response.destroy();
    return;
  }
  response.writeHead(answer.status, answer.headers);
  const body = Readable.from(piecesOf(answer.bodyBytes ?? 0));
  // Whoever asked may leave in the middle of the body.
  response.once('close', () => body.destroy());
  body.pipe(response);
}

function* piecesOf(byteCount: number): Generator<Buffer> {
  for (let left = byteCount; left > 0; left -= PIECE.length) yield PIECE.subarray(0, left);
}

export type StandInDevice = {
  /** Its public key and its secret, as a browser gives them to the page. */
  p256dh: string;
  auth: string;
  /** Gives the text of a sealed body, and throws when the body is not for this device. */
  open(sealed: Buffer): string;
};

/** Stands in for a browser that takes notifications. Its keys are made anew each time. */
export function createStandInDevice(): StandInDevice {
  const receiver = createECDH('prime256v1');
  const receiverPublicKey = receiver.generateKeys();
  const auth = randomBytes(16);

  return {
    p256dh: receiverPublicKey.toString('base64url'),
    auth: auth.toString('base64url'),
    // Reads the body from its bytes on, so that a wrong head is seen as well (RFC 8188, 2.1).
    open(sealed) {
      const salt = sealed.subarray(0, 16);
      const recordSize = sealed.readUInt32BE(16);
      const keyEnd = 21 + sealed.readUInt8(20);
      const senderPublicKey = sealed.subarray(21, keyEnd);
      const record = sealed.subarray(keyEnd);
      if (record.length > recordSize) throw new Error('The body has more than one record');

      const shared = receiver.computeSecret(senderPublicKey);
      const info = Buffer.concat([
        Buffer.from('WebPush: info\0'),
        receiverPublicKey,
        senderPublicKey,
      ]);
      const secret = Buffer.from(hkdfSync('sha256', shared, auth, info, 32));
      const key = hkdfSync('sha256', secret, salt, 'Content-Encoding: aes128gcm\0', 16);
      const nonce = hkdfSync('sha256', secret, salt, 'Content-Encoding: nonce\0', 12);

      const decipher = createDecipheriv('aes-128-gcm', Buffer.from(key), Buffer.from(nonce));
      decipher.setAuthTag(record.subarray(-16));
      const text = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
      if (text.at(-1) !== 2) throw new Error('The text does not end as the last record does');
      return text.subarray(0, -1).toString('utf8');
    },
  };
}
