import { createCipheriv, createECDH, ECDH, hkdfSync, randomBytes, sign } from 'node:crypto';
import type { PushKey } from './push-key.ts';

const CURVE = 'prime256v1';
const POINT_BYTES = 65;
const AUTH_BYTES = 16;
/** A push service need not take a longer body. */
const LONGEST_BODY_BYTES = 4096;
/** Stands behind the text of the last record, and a push message has one record (RFC 8188). */
const END_OF_TEXT = Buffer.of(2);

const TOKEN_LIFE_SECONDS = 12 * 60 * 60;
// Apple asks for no new token within an hour.
const TOKEN_USE_MILLISECONDS = 60 * 60 * 1000;

/** What a browser gives for the sealing: its public key and a secret, both in Base64 for addresses. */
export type DeviceKeys = { p256dh: string; auth: string };

/** Tokens by which a push service knows that a message comes from the holder of the key (RFC 8292). */
export type PushTokens = { tokenFor(origin: string): string };

export function createPushTokens(input: {
  key: PushKey;
  publicAddress: string;
  now: () => Date;
}): PushTokens {
  const { key, publicAddress, now } = input;
  const tokens = new Map<string, { token: string; madeAt: number }>();

  return {
    tokenFor(origin) {
      const madeAt = now().getTime();
      const known = tokens.get(origin);
      if (known !== undefined && madeAt - known.madeAt < TOKEN_USE_MILLISECONDS) return known.token;
      const token = signedToken(key, {
        aud: origin,
        exp: Math.floor(madeAt / 1000) + TOKEN_LIFE_SECONDS,
        sub: publicAddress,
      });
      tokens.set(origin, { token, madeAt });
      return token;
    },
  };
}

function signedToken(key: PushKey, claims: { aud: string; exp: number; sub: string }): string {
  const parts = [{ typ: 'JWT', alg: 'ES256' }, claims];
  const text = parts
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');
  // A token takes the two numbers of the signature side by side, not in the form Node gives first.
  const signature = sign('sha256', Buffer.from(text), {
    key: key.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${text}.${signature.toString('base64url')}`;
}

export function isUsableDevice({ p256dh, auth }: DeviceKeys): boolean {
  return isPoint(p256dh) && bytesFrom(auth, AUTH_BYTES) !== undefined;
}

function isPoint(text: string): boolean {
  const point = bytesFrom(text, POINT_BYTES);
  // 4 begins the whole form of a point, the only one that a browser gives.
  if (point?.[0] !== 4) return false;
  try {
    ECDH.convertKey(point, CURVE);
    return true;
  } catch {
    // Node has no other way to ask whether a point lies on the curve.
    return false;
  }
}

/** Undefined for another length, and for signs that Node would leave out without a word. */
function bytesFrom(text: string, length: number): Buffer | undefined {
  const bytes = Buffer.from(text, 'base64url');
  return bytes.length === length && bytes.toString('base64url') === text ? bytes : undefined;
}

/** The body of a push request, which only the device can open (RFC 8291). */
export function sealedMessage(payload: string, device: DeviceKeys): Buffer<ArrayBuffer> {
  // Both new for each message: one key and nonce for two texts would give the texts away.
  const sender = createECDH(CURVE);
  sender.generateKeys();
  return sealWith(payload, device, { salt: randomBytes(16), sender });
}

/** Apart from `sealedMessage` only so that a test can seal the published example. */
export function sealWith(
  payload: string,
  device: DeviceKeys,
  { salt, sender }: { salt: Buffer; sender: ECDH },
): Buffer<ArrayBuffer> {
  if (!isUsableDevice(device)) throw new Error('The keys of the device are not usable');
  const devicePublicKey = Buffer.from(device.p256dh, 'base64url');
  const senderPublicKey = sender.getPublicKey();

  const info = Buffer.concat([Buffer.from('WebPush: info\0'), devicePublicKey, senderPublicKey]);
  const shared = sender.computeSecret(devicePublicKey);
  const auth = Buffer.from(device.auth, 'base64url');
  const secret = derive({ secret: shared, salt: auth, info, length: 32 });
  const key = derive({ secret, salt, info: 'Content-Encoding: aes128gcm\0', length: 16 });
  const nonce = derive({ secret, salt, info: 'Content-Encoding: nonce\0', length: 12 });

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(LONGEST_BODY_BYTES);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  const body = Buffer.concat([
    salt,
    recordSize,
    Buffer.of(senderPublicKey.length),
    senderPublicKey,
    cipher.update(payload, 'utf8'),
    cipher.update(END_OF_TEXT),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  if (body.length > LONGEST_BODY_BYTES) {
    throw new Error(`The sealed message is longer than ${LONGEST_BODY_BYTES} bytes`);
  }
  return body;
}

function derive(input: {
  secret: Buffer;
  salt: Buffer;
  info: string | Buffer;
  length: number;
}): Buffer {
  return Buffer.from(hkdfSync('sha256', input.secret, input.salt, input.info, input.length));
}
