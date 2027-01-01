import { isPushEndpoint, type PushMode } from './push-endpoint.ts';
import type { PushKey } from './push-key.ts';
import { createPushTokens, type DeviceKeys, sealedMessage } from './push-message.ts';
import { errorKind } from './replies.ts';

// Longer than the 10 s that `fetch` gives a connection, so that one that never stood ends with a
// code of its own.
const SEND_LIMIT_MILLISECONDS = 15_000;

// With each of these there was no connection, so the push service cannot have the message. The
// system ends a connection that stood with `ETIMEDOUT` too, but only long after the limit above.
const NO_CONNECTION_CODES = [
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
];

export type PushDevice = DeviceKeys & { endpoint: string };

/**
 * `taken`: the push service has the message, which does not say that the device showed it.
 * `gone`: the device takes no more messages at this address.
 * `not-taken`: the push service does not have the message, so it can be sent again.
 * `unknown`: it may have it, or will never take it, so it must not be sent again.
 */
export type PushResult = 'taken' | 'gone' | 'not-taken' | 'unknown';

export type PushSender = {
  /** Throws when the keys of the device are not usable or the payload is too long. */
  send(
    device: PushDevice,
    payload: string,
    options: { ttlSeconds: number; topic: string },
    signal: AbortSignal,
  ): Promise<PushResult>;
};

export function createPushSender(input: {
  key: PushKey;
  publicAddress: string;
  mode: PushMode;
  now: () => Date;
}): PushSender {
  const { key, publicAddress, mode, now } = input;
  const tokens = createPushTokens({ key, publicAddress, now });

  return {
    async send(device, payload, { ttlSeconds, topic }, signal) {
      if (!isPushEndpoint(device.endpoint, mode)) {
        console.error(
          'A notification was not sent, because the address of its device is not allowed',
        );
        return 'unknown';
      }
      const headers = {
        authorization: `vapid t=${tokens.tokenFor(new URL(device.endpoint).origin)}, k=${key.publicKey}`,
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(ttlSeconds),
        urgency: 'high',
        topic,
      };
      return post({ url: device.endpoint, headers, body: sealedMessage(payload, device), signal });
    },
  };
}

async function post(request: {
  url: string;
  headers: Record<string, string>;
  body: Buffer<ArrayBuffer>;
  signal: AbortSignal;
}): Promise<PushResult> {
  const { url, headers, body } = request;
  const answered = new AbortController();
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(SEND_LIMIT_MILLISECONDS),
    answered.signal,
  ]);
  try {
    // A redirect could lead to an address that is not allowed.
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal,
    });
    return resultOf(response.status);
  } catch (error) {
    return resultOfFailure(error);
  } finally {
    // The status is all that is used, so the rest of the answer is cut off.
    answered.abort();
  }
}

function resultOf(status: number): PushResult {
  if (status === 201) return 'taken';
  if (status === 404 || status === 410) return 'gone';
  console.error(`A push service did not confirm a notification (status ${status})`);
  // Behind any other 5xx the message may have been taken all the same.
  return status === 429 || status === 503 ? 'not-taken' : 'unknown';
}

function resultOfFailure(error: unknown): PushResult {
  // `fetch` puts what happened into the cause. A signal that ended comes as it is.
  const reason = error instanceof TypeError ? error.cause : error;
  // The code of a signal's error is only a number.
  const kind = reason instanceof DOMException ? reason.name : errorKind(reason);
  console.error(`A push service gave no answer (${kind})`);
  return NO_CONNECTION_CODES.includes(kind) ? 'not-taken' : 'unknown';
}
