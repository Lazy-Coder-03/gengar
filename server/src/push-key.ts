import { createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { Pool } from 'pg';
import { errorKind } from './replies.ts';

/** The one key pair that the browsers tie their devices to. */
export type PushKey = {
  /** An object of `node:crypto`, because a printed one does not show the key. */
  privateKey: KeyObject;
  /** The point of the curve in Base64 for addresses, as a browser and a push service take it. */
  publicKey: string;
};

type StoredKey = { private_key: string; public_key: string };

export function createPushKey({ pool }: { pool: Pool }): { read(): Promise<PushKey> } {
  return {
    /** Makes the pair when there is none yet. */
    async read() {
      try {
        const stored = (await readStoredKey(pool)) ?? (await makeKey(pool));
        return keyFrom(stored);
      } catch (error) {
        // Without the error itself: Postgres quotes the row that it refuses, with the private key.
        throw new Error(`The push key could not be read or made (${errorKind(error)})`);
      }
    },
  };
}

async function readStoredKey(pool: Pool): Promise<StoredKey | undefined> {
  const { rows } = await pool.query<StoredKey>('select private_key, public_key from push_settings');
  return rows[0];
}

/** Gives the pair of another server when that one stored its own first. */
async function makeKey(pool: Pool): Promise<StoredKey> {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { d, x = '', y = '' } = privateKey.export({ format: 'jwk' });
  const point = [Buffer.of(4), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')];
  await pool.query(
    'insert into push_settings (private_key, public_key) values ($1, $2) on conflict do nothing',
    [d, Buffer.concat(point).toString('base64url')],
  );
  const stored = await readStoredKey(pool);
  if (stored === undefined) throw new Error('The push key is not stored');
  return stored;
}

function keyFrom(stored: StoredKey): PushKey {
  const point = Buffer.from(stored.public_key, 'base64url');
  const privateKey = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: stored.private_key,
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33).toString('base64url'),
    },
  });
  return { privateKey, publicKey: stored.public_key };
}
