import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { buildApp } from './app.ts';
import type { LoginSettings } from './login-settings.ts';
import { addPage } from './page.ts';

const pageDocument = '<!doctype html><title>Gengar</title>';
const script = 'console.log("Hello from the page");';
const secret = 'Not part of the page';

const policyHeaders = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const memoriesAddresses = [
  '/memories',
  '/memories/map',
  '/memories/list',
  '/memories/7',
  `/memories/${'9'.repeat(18)}`,
];

const remindersAddresses = ['/reminders', '/reminders/7', `/reminders/${'9'.repeat(18)}`];

const loopsAddresses = [
  '/loops',
  '/loops/3',
  `/loops/${'9'.repeat(18)}`,
  '/loops/3/7',
  `/loops/3/${'9'.repeat(18)}`,
];

let folder: string;
let pageFolder: string;
const apps: FastifyInstance[] = [];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'page-'));
  pageFolder = join(folder, 'dist');
  await mkdir(join(pageFolder, 'assets'), { recursive: true });
  await writeFile(join(pageFolder, 'index.html'), pageDocument);
  await writeFile(join(pageFolder, 'assets', 'index-1a2b.js'), script);
  await writeFile(join(folder, 'secret.txt'), secret);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await rm(folder, { recursive: true });
});

function open() {
  const app = buildApp({ mode: 'development' });
  addPage(app, pageFolder);
  apps.push(app);
  return app;
}

test('the page document answers at its addresses', async () => {
  const app = open();
  const chats = ['/', '/chats/7', `/chats/${'9'.repeat(18)}`, '/chats/7?from=list'];
  for (const address of [...chats, ...memoriesAddresses]) {
    const response = await app.inject(address);
    expect(response.statusCode, address).toBe(200);
    expect(response.body).toBe(pageDocument);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-cache');
  }
});

test('the addresses of the reminders and the loops are served with the page document', async () => {
  const app = open();
  for (const address of [...remindersAddresses, ...loopsAddresses]) {
    const response = await app.inject(address);
    expect(response.statusCode, address).toBe(200);
    expect(response.body).toBe(pageDocument);
    expect(response.headers['cache-control']).toBe('no-cache');
  }
});

test('the files of the page are served', async () => {
  const response = await open().inject('/assets/index-1a2b.js');
  expect(response.statusCode).toBe(200);
  expect(response.body).toBe(script);
  expect(response.headers['content-type']).toContain('javascript');
});

test.each([
  '/chats',
  '/chats/',
  '/chats/abc',
  '/chats/7a',
  '/chats/-7',
  `/chats/${'1'.repeat(19)}`,
  '/chats/7/more',
  '/memories/',
  '/memories/abc',
  '/memories/7a',
  '/memories/-7',
  `/memories/${'1'.repeat(19)}`,
  '/memories/7/more',
  '/memories/map/7',
  '/memories/maps',
  '/memories/Map',
  '/reminders/',
  '/reminders/abc',
  '/reminders/7a',
  '/reminders/-7',
  `/reminders/${'1'.repeat(19)}`,
  '/reminders/7/more',
  '/Reminders',
  '/loops/',
  '/loops/abc',
  '/loops/-3',
  `/loops/${'1'.repeat(19)}`,
  '/loops/3/',
  '/loops/3/abc',
  '/loops/abc/7',
  `/loops/3/${'1'.repeat(19)}`,
  '/loops/3/7/more',
  '/Loops',
  '/unknown',
  '/assets/',
  '/assets/unknown.js',
  '/api/unknown',
])('%s keeps its 404', async (address) => {
  const response = await open().inject(address);
  expect(response.statusCode).toBe(404);
  expect(response.json()).toEqual({
    message: `Route GET:${address} not found`,
    error: 'Not Found',
    statusCode: 404,
  });
});

// Asks with the path as written. `inject` and `fetch` take the dots out before they send it.
function readRawPath(port: number, path: string): Promise<{ status?: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = get({ host: '127.0.0.1', port, path }, async (response) => {
      const chunks: Buffer[] = await response.toArray();
      resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() });
    });
    request.on('error', reject);
  });
}

test('a path that climbs out of the folder gives no file', async () => {
  const app = open();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  expect((await readRawPath(port, '/assets/index-1a2b.js')).body).toBe(script);

  const paths = [
    '/../secret.txt',
    '/%2e%2e/secret.txt',
    '/..%2fsecret.txt',
    '/..%5csecret.txt',
    '/assets/../../secret.txt',
    '/assets/%2e%2e%2f%2e%2e%2fsecret.txt',
    '/chats/..%2f..%2fsecret.txt',
    `/${join(folder, 'secret.txt')}`,
  ];
  for (const path of paths) {
    const { status, body } = await readRawPath(port, path);
    expect(status, path).toBe(404);
    expect(body).not.toContain(secret);
  }
});

test('page answers carry the policy', async () => {
  const app = open();
  const etag = (await app.inject('/')).headers.etag;
  const requests = [
    { url: '/', status: 200 },
    { url: '/chats/7', status: 200 },
    ...[...memoriesAddresses, ...remindersAddresses].map((url) => ({ url, status: 200 })),
    { url: '/index.html', status: 200 },
    { url: '/assets/index-1a2b.js', status: 200 },
    { url: '/', method: 'HEAD', status: 200 },
    { url: '/', headers: { 'if-none-match': etag }, status: 304 },
    { url: '/assets/index-1a2b.js', headers: { range: 'bytes=9999-' }, status: 416 },
  ] as const;
  for (const { status, ...request } of requests) {
    const response = await app.inject(request);
    expect(response.statusCode).toBe(status);
    expect(response.headers).toMatchObject(policyHeaders);
  }
});

test('page files need a login', async () => {
  const settings = {
    mode: 'access',
    publicOrigin: 'https://gengar.example.com',
    team: 'https://example.cloudflareaccess.com',
    audience: 'audience-1',
    email: 'owner@example.com',
  } satisfies LoginSettings;
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: 'RS256' }] });
  const token = await new SignJWT({ email: settings.email })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(settings.team)
    .setAudience(settings.audience)
    .setExpirationTime('10 minutes')
    .sign(privateKey);
  const app = buildApp(settings, keys);
  addPage(app, pageFolder);
  apps.push(app);

  for (const address of [
    '/',
    '/chats/7',
    ...memoriesAddresses,
    ...remindersAddresses,
    '/index.html',
    '/assets/index-1a2b.js',
  ]) {
    const refused = await app.inject(address);
    expect(refused.statusCode, address).toBe(401);
    expect(refused.json()).toEqual({ error: 'Login needed' });
    const headers = { 'cf-access-jwt-assertion': token };
    expect((await app.inject({ url: address, headers })).statusCode, address).toBe(200);
  }
});

test('a folder with no page document stops the start', async () => {
  const app = buildApp({ mode: 'development' });
  apps.push(app);
  const emptyFolder = join(folder, 'empty');
  expect(() => addPage(app, emptyFolder)).toThrow('npm run build');
  await mkdir(emptyFolder);
  expect(() => addPage(app, emptyFolder)).toThrow(emptyFolder);
});
