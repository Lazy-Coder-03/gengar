import { createECDH, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { decodeProtectedHeader, jwtVerify } from 'jose';
import { expect, test } from 'vitest';
import type { PushKey } from './push-key.ts';
import { createPushTokens, isUsableDevice, sealedMessage, sealWith } from './push-message.ts';
import { createStandInDevice } from './stand-in-push-service.ts';

const START = new Date('2027-01-01T03:30:00Z');
const MINUTE_MILLISECONDS = 60_000;
const ADDRESS = 'https://gengar.example.com';
const ORIGIN = 'https://push.example.net';

function testKey(): PushKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x = '', y = '' } = publicKey.export({ format: 'jwk' });
  const point = [Buffer.of(4), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')];
  return { privateKey, publicKey: Buffer.concat(point).toString('base64url') };
}

function tokensAt(clock: { now: Date }, key = testKey()) {
  return createPushTokens({ key, publicAddress: ADDRESS, now: () => clock.now });
}

test('jose accepts the token', async () => {
  const key = testKey();
  const token = tokensAt({ now: START }, key).tokenFor(ORIGIN);
  const { payload } = await jwtVerify(token, createPublicKey(key.privateKey), {
    algorithms: ['ES256'],
    currentDate: START,
  });
  expect(decodeProtectedHeader(token)).toEqual({ typ: 'JWT', alg: 'ES256' });
  expect(payload).toEqual({
    aud: ORIGIN,
    exp: START.getTime() / 1000 + 12 * 60 * 60,
    sub: ADDRESS,
  });
});

test('the end of a token is a whole second', async () => {
  const key = testKey();
  const now = new Date(START.getTime() + 789);
  const token = tokensAt({ now }, key).tokenFor(ORIGIN);
  const { payload } = await jwtVerify(token, createPublicKey(key.privateKey), { currentDate: now });
  expect(payload.exp).toBe(START.getTime() / 1000 + 12 * 60 * 60);
});

test('one token an hour', () => {
  const clock = { now: START };
  const tokens = tokensAt(clock);
  const first = tokens.tokenFor(ORIGIN);
  const other = tokens.tokenFor('https://other.example.net');
  expect(other).not.toBe(first);

  clock.now = new Date(START.getTime() + 60 * MINUTE_MILLISECONDS - 1);
  expect(tokens.tokenFor(ORIGIN)).toBe(first);
  expect(tokens.tokenFor('https://other.example.net')).toBe(other);

  clock.now = new Date(START.getTime() + 60 * MINUTE_MILLISECONDS);
  const second = tokens.tokenFor(ORIGIN);
  expect(second).not.toBe(first);
  clock.now = new Date(START.getTime() + 119 * MINUTE_MILLISECONDS);
  expect(tokens.tokenFor(ORIGIN)).toBe(second);
});

test('the example of the RFC', () => {
  // Published in section 5 of RFC 8291, so none of it is a secret. In pieces, as it is printed there.
  const sender = createECDH('prime256v1');
  const senderNumber = ['yfWPiYE-n46HLnH0', 'KqZOF1fJJU3MYrct', '3AELtAQ-oRw'].join('');
  sender.setPrivateKey(Buffer.from(senderNumber, 'base64url'));
  const device = {
    p256dh: [
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcx',
      'aOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    ].join(''),
    auth: ['BTBZMqHH6r4', 'Tts7J_aSIgg'].join(''),
  };
  const salt = Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url');
  const body = [
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml',
    'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT',
    'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  ].join('');

  const sealed = sealWith('When I grow up, I want to be a watermelon', device, { salt, sender });
  expect(sealed.toString('base64url')).toBe(body);
});

test('the device opens what was sealed for it, and another device does not', () => {
  const device = createStandInDevice();
  const payload = JSON.stringify({ title: 'Tee kochen ☕', body: 'चाय' });
  const sealed = sealedMessage(payload, device);
  expect(device.open(sealed)).toBe(payload);
  expect(sealed.includes('Tee')).toBe(false);
  expect(() => createStandInDevice().open(sealed)).toThrow();
});

test('two messages for one payload differ in salt, sender and text', () => {
  const device = createStandInDevice();
  const [first, second] = [sealedMessage('tea', device), sealedMessage('tea', device)];
  // The salt has 16 bytes, the public key of the sender the 65 after byte 21, and the text the rest.
  for (const [start, end] of [
    [0, 16],
    [21, 86],
    [86, undefined],
  ] as const) {
    expect(first.subarray(start, end).equals(second.subarray(start, end))).toBe(false);
  }
});

test('too long', () => {
  const device = createStandInDevice();
  // 86 bytes of head, one that ends the text and 16 that prove it stand beside the text.
  const longest = 'a'.repeat(4096 - 86 - 1 - 16);
  expect(sealedMessage(longest, device)).toHaveLength(4096);
  expect(device.open(sealedMessage(longest, device))).toBe(longest);
  expect(() => sealedMessage(`${longest}a`, device)).toThrow('longer than 4096 bytes');
  // Counted in bytes, not in characters.
  expect(() => sealedMessage('च'.repeat(1400), device)).toThrow('longer than 4096 bytes');
});

const point = Buffer.from(createStandInDevice().p256dh, 'base64url');
const lastByteChanged = Buffer.from(point);
lastByteChanged[64] = (lastByteChanged[64] ?? 0) ^ 1;
const hybridForm = Buffer.from(point);
hybridForm[0] = 6 + ((point[64] ?? 0) & 1);
const shortForm = Buffer.concat([Buffer.of(2 + ((point[64] ?? 0) & 1)), point.subarray(1, 33)]);

test.each([
  ['a key beside the curve', { p256dh: lastByteChanged.toString('base64url') }],
  ['only zeros', { p256dh: Buffer.concat([Buffer.of(4), Buffer.alloc(64)]).toString('base64url') }],
  ['the short form of a point', { p256dh: shortForm.toString('base64url') }],
  ['the hybrid form of a point', { p256dh: hybridForm.toString('base64url') }],
  ['an empty key', { p256dh: '' }],
  ['a key with a sign too many', { p256dh: `${point.toString('base64url')}!` }],
  ['an auth of 15 bytes', { auth: randomBytes(15).toString('base64url') }],
  ['an auth of 17 bytes', { auth: randomBytes(17).toString('base64url') }],
  ['an empty auth', { auth: '' }],
])('a key that is no point: %s is refused and not repeated', (_name, change) => {
  const device = { ...createStandInDevice(), ...change };
  expect(isUsableDevice(device)).toBe(false);
  expect(() => sealedMessage('tea', device)).toThrow(
    new Error('The keys of the device are not usable'),
  );
});

test('the keys of a device are usable', () => {
  expect(isUsableDevice(createStandInDevice())).toBe(true);
});
