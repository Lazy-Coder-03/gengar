import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWTVerifyGetKey,
  SignJWT,
  UnsecuredJWT,
} from 'jose';
import { afterEach, expect, test, vi } from 'vitest';
import { buildApp } from './app.ts';
import type { LoginSettings } from './login-settings.ts';

const settings = {
  mode: 'access',
  publicOrigin: 'https://gengar.example.com',
  team: 'https://example.cloudflareaccess.com',
  audience: 'audience-1',
  email: 'owner@example.com',
} satisfies LoginSettings;

const real = await generateKeyPair('RS256');
const other = await generateKeyPair('RS256');
const keys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(real.publicKey)), kid: 'key-1', alg: 'RS256' }],
});

const apps: ReturnType<typeof buildApp>[] = [];

function open(login: LoginSettings = settings, loginKeys: JWTVerifyGetKey = keys) {
  const app = buildApp(login, loginKeys);
  app.post('/change', async () => ({ changed: true }));
  apps.push(app);
  return app;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

interface TokenChange {
  claims?: Record<string, unknown>;
  issuer?: string;
  audience?: string;
  expires?: number;
  key?: typeof real.privateKey;
}

function token(change: TokenChange = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(change.claims ?? { email: 'owner@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
    .setIssuer(change.issuer ?? settings.team)
    .setAudience(change.audience ?? settings.audience)
    .setExpirationTime(change.expires ?? now + 600)
    .sign(change.key ?? real.privateKey);
}

function withToken(value: string, more: Record<string, string> = {}) {
  return { 'cf-access-jwt-assertion': value, ...more };
}

test('a valid token for the allowed email gets in, whatever its letter case', async () => {
  const app = open();
  for (const email of ['owner@example.com', 'Owner@Example.com']) {
    const headers = withToken(await token({ claims: { email } }));
    expect((await app.inject({ url: '/healthz', headers })).statusCode).toBe(200);
  }
});

test('no token is refused on every kind of path', async () => {
  const app = open();
  for (const url of ['/healthz', '/', '/index.html', '/no-such-path']) {
    expect((await app.inject(url)).statusCode).toBe(401);
  }
});

test('an email header or a cookie is never trusted', async () => {
  const headers = {
    'cf-access-authenticated-user-email': 'owner@example.com',
    cookie: `CF_Authorization=${await token()}`,
  };
  expect((await open().inject({ url: '/healthz', headers })).statusCode).toBe(401);
});

test.each([
  ['another audience', { audience: 'audience-2' }],
  ['another issuer', { issuer: 'https://other.cloudflareaccess.com' }],
  ['a past expiry', { expires: 1_000_000_000 }],
  ['a signature by another key', { key: other.privateKey }],
  ['no email', { claims: {} }],
])('a token with %s is refused', async (_name, change) => {
  const headers = withToken(await token(change));
  expect((await open().inject({ url: '/healthz', headers })).statusCode).toBe(401);
});

test('a token with no expiry is refused', async () => {
  const endless = await new SignJWT({ email: 'owner@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
    .setIssuer(settings.team)
    .setAudience(settings.audience)
    .sign(real.privateKey);
  const reply = await open().inject({ url: '/healthz', headers: withToken(endless) });
  expect(reply.statusCode).toBe(401);
});

test('an unsigned token is refused', async () => {
  const unsigned = new UnsecuredJWT({ email: 'owner@example.com' })
    .setIssuer(settings.team)
    .setAudience(settings.audience)
    .setExpirationTime('10m')
    .encode();
  const reply = await open().inject({ url: '/healthz', headers: withToken(unsigned) });
  expect(reply.statusCode).toBe(401);
});

test('text that is not a token is refused', async () => {
  const reply = await open().inject({ url: '/healthz', headers: withToken('hello') });
  expect(reply.statusCode).toBe(401);
});

test.each([
  ['another address', 'someone@example.com'],
  ['a list holding the allowed address', ['owner@example.com']],
])('a token for %s is refused', async (_name, email) => {
  const headers = withToken(await token({ claims: { email } }));
  expect((await open().inject({ url: '/healthz', headers })).statusCode).toBe(403);
});

test('nobody gets in while the keys cannot be fetched', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = open(settings, async () => {
    throw new TypeError('fetch failed');
  });
  const value = await token();
  const reply = await app.inject({ url: '/healthz', headers: withToken(value) });
  expect(reply.statusCode).toBe(503);
  expect(log.mock.calls).toEqual([['Could not fetch the Cloudflare Access keys (TypeError)']]);
});

test("the keys come from the team's own address", async () => {
  const jwk = { ...(await exportJWK(real.publicKey)), kid: 'key-1', alg: 'RS256' };
  const fetchKeys = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({ keys: [jwk] }));
  const app = buildApp(settings);
  apps.push(app);
  const reply = await app.inject({ url: '/healthz', headers: withToken(await token()) });
  expect(reply.statusCode).toBe(200);
  expect(String(fetchKeys.mock.calls[0]?.[0])).toBe(
    'https://example.cloudflareaccess.com/cdn-cgi/access/certs',
  );
});

test('a change is accepted only from the page itself', async () => {
  const app = open();
  const value = await token();
  const send = async (origin?: string) => {
    const headers = withToken(value, origin === undefined ? {} : { origin });
    return (await app.inject({ method: 'POST', url: '/change', headers })).statusCode;
  };
  expect(await send(settings.publicOrigin)).toBe(200);
  expect(await send()).toBe(403);
  expect(await send('null')).toBe(403);
  expect(await send('https://example.com')).toBe(403);
  expect(await send('https://gengar.example.com.example.net')).toBe(403);
  expect(await send('http://gengar.example.com')).toBe(403);
});

test('a change from the page still needs a token', async () => {
  const headers = { origin: settings.publicOrigin };
  const reply = await open().inject({ method: 'POST', url: '/change', headers });
  expect(reply.statusCode).toBe(401);
});

test('development mode answers local requests only', async () => {
  const app = open({ mode: 'development' });
  const status = async (host: string, origin: string) => {
    const headers = { host, origin };
    return (await app.inject({ method: 'POST', url: '/change', headers })).statusCode;
  };
  expect(await status('127.0.0.1:4310', 'http://localhost:5173')).toBe(200);
  expect(await status('gengar.example.com', 'http://localhost:5173')).toBe(403);
  expect(await status('127.0.0.1:4310', 'https://example.com')).toBe(403);
});

test('a request knows when its login expires', async () => {
  const seen: (number | undefined)[] = [];
  const expires = Math.floor(Date.now() / 1000) + 600;
  for (const login of [settings, { mode: 'development' }] satisfies LoginSettings[]) {
    const app = open(login);
    app.get('/expiry', async (request) => {
      seen.push(request.loginExpiresAt);
      return {};
    });
    await app.inject({ url: '/expiry', headers: withToken(await token({ expires })) });
  }
  expect(seen).toEqual([expires * 1000, undefined]);
});
