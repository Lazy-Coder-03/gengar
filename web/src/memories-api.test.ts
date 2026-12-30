import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  changedMemoryIn,
  createMemoriesApi,
  isMemoryGone,
  newerMemoryIn,
  refusedTextIn,
} from './memories-api.ts';
import { memoryRow, oneMemory } from './memories-api-fake.ts';

const fetchFake = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchFake);
});

afterEach(() => {
  fetchFake.mockReset();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function answerWith(status: number, body: unknown) {
  fetchFake.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
}

const { readMemories, readMemory, searchMemories, setMemoryPinned, deleteMemory, correctMemory } =
  createMemoriesApi();
const older = oneMemory('7', {
  state: 'older',
  newerId: '9',
  lastUsedAt: '2026-02-01T08:00:00.000Z',
  endsOn: '2027-03-31',
  history: [{ what: 'corrected', at: '2026-02-01T08:00:00.000Z', before: ['Likes tea'] }],
});

test.each([
  ['/api/memories', readMemories, { memories: [memoryRow('7'), memoryRow('8')], count: 2431 }],
  ['/api/memories/7', () => readMemory('7'), older],
  [
    '/api/memories/8',
    () => readMemory('8'),
    oneMemory('8', { sources: [], sourcesGone: 'chat_deleted' }),
  ],
])('%s is read', async (address, read, value) => {
  answerWith(200, value);
  expect(await read()).toEqual({ ok: true, value });
  expect(fetchFake.mock.calls[0]?.[0]).toBe(address);
  expect(fetchFake.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', redirect: 'manual' });
});

test('a search sends its words in the body alone', async () => {
  answerWith(200, { memories: [memoryRow('8'), memoryRow('7')] });
  const found = await searchMemories('green tea');
  expect(found).toEqual({ ok: true, value: [memoryRow('8'), memoryRow('7')] });
  const [address, options] = fetchFake.mock.calls[0] ?? [];
  expect(address).toBe('/api/memories/search');
  expect(options).toMatchObject({ method: 'POST', body: '{"query":"green tea"}' });
});

test.each([{ memories: [{ ...memoryRow('7'), strength: 'high' }] }, {}, null])(
  'found memories that are not as they should be are none: %j',
  async (body) => {
    answerWith(200, body);
    expect(await searchMemories('tea')).toMatchObject(notAsPromised);
  },
);

test.each([true, false])(
  'a pin is sent as %s, and only an empty answer says done',
  async (isPinned) => {
    fetchFake.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await setMemoryPinned('7', isPinned)).toEqual({ ok: true, value: undefined });
    const [address, options] = fetchFake.mock.calls[0] ?? [];
    expect(address).toBe('/api/memories/7/pin');
    expect(options).toMatchObject({ method: 'PUT', body: `{"isPinned":${isPinned}}` });
    answerWith(200, {});
    expect(await setMemoryPinned('7', isPinned)).toMatchObject(notAsPromised);
  },
);

test('a delete sends the number of older versions, and only an empty answer says done', async () => {
  fetchFake.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await deleteMemory('7', 2)).toEqual({ ok: true, value: undefined });
  const [address, options] = fetchFake.mock.calls[0] ?? [];
  expect(address).toBe('/api/memories/7');
  expect(options).toMatchObject({ method: 'DELETE', body: '{"olderVersions":2}' });
  answerWith(200, {});
  expect(await deleteMemory('7', 2)).toMatchObject(notAsPromised);
});

test('a delete of a missing memory has a sentence of its own', async () => {
  answerWith(404, { error: 'Not deleted: this memory does not exist.' });
  const missing = await deleteMemory('7', 0);
  expect(!missing.ok && isMemoryGone(missing.failure)).toBe(true);
});

test('a correction sends its text in the body, and gets the id of the new version', async () => {
  answerWith(200, { id: '12' });
  expect(await correctMemory('7', 'Drinks coffee')).toEqual({ ok: true, value: '12' });
  const [address, options] = fetchFake.mock.calls[0] ?? [];
  expect(address).toBe('/api/memories/7/text');
  expect(options).toMatchObject({ method: 'PUT', body: '{"text":"Drinks coffee"}' });
  answerWith(200, { id: 12 });
  expect(await correctMemory('7', 'Drinks coffee')).toMatchObject(notAsPromised);
  answerWith(404, { error: 'Not saved: this memory does not exist.' });
  const missing = await correctMemory('7', 'Drinks coffee');
  expect(!missing.ok && isMemoryGone(missing.failure)).toBe(true);
});

test('a refused correction tells what the memory has become, or what is wrong with the text', async () => {
  async function told(status: number, body: object) {
    answerWith(status, { error: 'Not saved: no.', ...body });
    const answer = await correctMemory('7', 'Tea');
    if (answer.ok) return 'saved';
    return [newerMemoryIn(answer.failure), refusedTextIn(answer.failure)];
  }
  const current = { id: '9', text: 'Drinks coffee', isPinned: true };
  expect(await told(409, { refused: 'changed', current })).toEqual([current, undefined]);
  expect(await told(409, { refused: 'changed', current: null })).toEqual([null, undefined]);
  for (const refused of ['text', 'secret', 'same_text']) {
    expect(await told(409, { refused })).toEqual([undefined, 'Not saved: no.']);
  }
  const wrong = { ...current, isPinned: 1 };
  expect(await told(409, { refused: 'changed', current: wrong })).toEqual([undefined, undefined]);
  expect(await told(500, { refused: 'secret' })).toEqual([undefined, undefined]);
});

test('a delete of a changed memory tells what it has become', async () => {
  const current = { id: '9', text: 'Drinks coffee', olderVersions: 1, isPinned: true };
  async function changedFrom(status: number, body: object) {
    answerWith(status, { error: 'Not deleted', ...body });
    const answer = await deleteMemory('7', 0);
    return answer.ok ? 'deleted' : changedMemoryIn(answer.failure);
  }
  expect(await changedFrom(409, { refused: 'changed', current })).toEqual(current);
  expect(await changedFrom(409, { refused: 'changed', current: null })).toBeNull();
  for (const wrong of [
    {},
    { refused: 'changed' },
    { refused: 'other', current },
    { refused: 'changed', current: { ...current, id: 9 } },
    { refused: 'changed', current: { ...current, text: null } },
    { refused: 'changed', current: { ...current, olderVersions: '1' } },
    { refused: 'changed', current: { ...current, isPinned: null } },
  ]) {
    expect(await changedFrom(409, wrong)).toBeUndefined();
  }
  expect(await changedFrom(500, { refused: 'changed', current: null })).toBeUndefined();
});

const notAsPromised = { ok: false, failure: { kind: 'refused', status: 200 } };

test.each(Object.keys(memoryRow('7')))('a list with a wrong %s is no list', async (field) => {
  answerWith(200, { memories: [memoryRow('8'), { ...memoryRow('7'), [field]: {} }], count: 2 });
  expect(await readMemories()).toMatchObject(notAsPromised);
});

test.each([{ memories: [] }, { count: 0 }, { memories: null, count: 0 }, null])(
  'a list without all its parts is no list: %j',
  async (body) => {
    answerWith(200, body);
    expect(await readMemories()).toMatchObject(notAsPromised);
  },
);

test.each(Object.keys(older))('one memory with a wrong %s is none', async (field) => {
  answerWith(200, { ...older, [field]: {} });
  expect(await readMemory('7')).toMatchObject(notAsPromised);
});

test.each([
  { sources: [{ chatId: 1, addedAt: older.createdAt }] },
  { sources: [{ chatId: '1', addedAt: 'soon' }] },
  { history: [{ what: 'linked', at: older.createdAt, before: [] }] },
  { history: [{ what: 'pinned', at: 'soon', before: [] }] },
  { history: [{ what: 'pinned', at: older.createdAt, before: [null] }] },
])('one memory with a wrong entry is none: %j', async (changes) => {
  answerWith(200, { ...older, ...changes });
  expect(await readMemory('7')).toMatchObject(notAsPromised);
});

test('a missing memory, an ended login and no connection are told apart', async () => {
  answerWith(404, { error: 'This memory does not exist' });
  const missing = await readMemory('7');
  expect(!missing.ok && isMemoryGone(missing.failure)).toBe(true);
  // From something in front of the server.
  for (const [status, error] of [
    [404, 'Not found'],
    [502, 'This memory does not exist'],
  ] as const) {
    answerWith(status, { error });
    const other = await readMemory('7');
    expect(!other.ok && isMemoryGone(other.failure)).toBe(false);
  }
  answerWith(401, {});
  expect(await readMemory('7')).toEqual({ ok: false, failure: { kind: 'login-ended' } });
  fetchFake.mockRejectedValueOnce(new TypeError('offline'));
  expect(await readMemory('7')).toEqual({ ok: false, failure: { kind: 'no-connection' } });
});

test.each([
  ['the list', readMemories],
  ['one memory', () => readMemory('7')],
  ['a search', () => searchMemories('tea')],
  ['a pin', () => setMemoryPinned('7', true)],
  ['a delete', () => deleteMemory('7', 0)],
  ['a correction', () => correctMemory('7', 'Tea')],
])('%s is waited for 20 s at most', async (_, read) => {
  fetchFake.mockImplementationOnce(
    (_address, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(options.signal?.reason));
      }),
  );
  const settled = vi.fn();
  read().then(settled);
  await vi.advanceTimersByTimeAsync(19_999);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledWith({ ok: false, failure: { kind: 'no-connection' } });
});
