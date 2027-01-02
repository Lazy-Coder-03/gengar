import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createLoopsApi } from './loops-api.ts';
import { createLoopsApiFake, loop, loopRow, loopsList, run, runRow } from './loops-api-fake.ts';
import type { LoopWhen, LoopWish, RunResult, RunState } from './loops-types.ts';

const fetchFake = vi.fn<typeof fetch>();
const notAsPromised = { ok: false, failure: { kind: 'refused', status: 200 } };
const api = createLoopsApi();
const wish: LoopWish = {
  name: 'Free disk space',
  task: 'Say how full the disk is.',
  when: { kind: 'times', timeOfDay: '09:00', repeat: 'week', weekDays: [1] },
  model: 'haiku',
  monthLimitUsd: 5,
  lastDay: '2027-01-31',
};
const createId = '5b6f3c1e-8d0a-4c55-9b1f-2f6f0c1d7a10';
const list = loopsList([
  loopRow('1', { state: 'waiting', part: 'for_you', waitingRunId: '9' }),
  loopRow('2', { state: 'running', runningRunId: '10' }),
]).value;

beforeEach(() => {
  vi.stubGlobal('fetch', fetchFake);
});

afterEach(() => {
  fetchFake.mockReset();
  vi.unstubAllGlobals();
});

function answerWith(body: unknown, status = 200) {
  const text = body === undefined ? null : JSON.stringify(body);
  fetchFake.mockResolvedValueOnce(new Response(text, { status }));
}

function request() {
  const [address, options] = fetchFake.mock.calls.at(-1) ?? [];
  const body = options?.body && JSON.parse(String(options.body));
  return { address, method: options?.method, body };
}

test('the fake has every call of the api, and none other', () => {
  expect(Object.keys(createLoopsApiFake()).sort()).toEqual(Object.keys(api).sort());
});

test('the loops are read, in the order of the server', async () => {
  answerWith(list);
  expect(await api.readLoops()).toEqual({ ok: true, value: list });
  expect(request()).toEqual({ address: '/api/loops', method: 'GET', body: undefined });
});

test.each([
  null,
  {},
  { ...list, loops: null },
  { ...list, loops: [null] },
  { ...list, all: null },
  { ...list, all: { ...list.all, usedUsd: 'much' } },
  { ...list, all: { ...list.all, limitUsd: null } },
  { ...list, all: { ...list.all, line: 7 } },
  { ...list, zoneLine: 7 },
])('an answer that is no list is refused: %j', async (body) => {
  answerWith(body);
  expect(await api.readLoops()).toMatchObject(notAsPromised);
});

test.each([
  ['id', 7],
  ['name', null],
  ['part', 'other'],
  ['state', 'late'],
  ['pauseReason', 'bored'],
  ['stateLine', null],
  ['pausedLine', 7],
  ['lastLine', 7],
  ['costLine', null],
  ['waitingRunId', 7],
  ['runningRunId', 7],
  ['unreadRunId', 7],
  ['isLastLineUnread', null],
])('one loop whose %s is %j fails the whole list', async (field, wrong) => {
  for (const value of [wrong, undefined]) {
    answerWith({ ...list, loops: [loopRow('1'), { ...loopRow('2'), [field]: value }] });
    expect(await api.readLoops(), String(value)).toMatchObject(notAsPromised);
  }
});

test.each(['waiting', 'running'] as const)(
  'a %s loop without its run fails the list',
  async (state) => {
    answerWith({ ...list, loops: [loopRow('1', { state })] });
    expect(await api.readLoops()).toMatchObject(notAsPromised);
  },
);

test.each<LoopWhen>([
  { kind: 'interval', minutes: 15 },
  { kind: 'interval', minutes: 30 },
  { kind: 'interval', minutes: 60 },
  { kind: 'interval', minutes: 120 },
  { kind: 'interval', minutes: 180 },
  { kind: 'interval', minutes: 360 },
  { kind: 'interval', minutes: 720 },
  { kind: 'self' },
  { kind: 'times', timeOfDay: '09:00', repeat: 'month', monthDay: 31 },
  wish.when,
])('a loop is read with the when %j', async (when) => {
  const value = loop('3', { when, saidLast: { runId: '9', timeLine: 'Fri', words: '82 %' } });
  answerWith({ loop: value });
  expect(await api.readLoop('3')).toEqual({ ok: true, value });
  expect(request()).toEqual({ address: '/api/loops/3', method: 'GET', body: undefined });
});

test.each([
  ['task', 7],
  ['when', null],
  ['when', { kind: 'interval' }],
  ['when', { kind: 'times', repeat: 'day' }],
  ['when', { kind: 'times', timeOfDay: '09:00', repeat: 'year' }],
  ['when', { kind: 'times', timeOfDay: '09:00', repeat: 'week', weekDays: ['Monday'] }],
  ['when', { kind: 'times', timeOfDay: '09:00', repeat: 'month', monthDay: '1' }],
  ['when', { kind: 'never' }],
  ['when', { kind: 'interval', minutes: -7 }],
  ['when', { kind: 'interval', minutes: 45 }],
  ['when', { kind: 'times', timeOfDay: '09:00', repeat: 'week' }],
  ['when', { kind: 'times', timeOfDay: '09:00', repeat: 'week', weekDays: [] }],
  ['when', { kind: 'times', timeOfDay: '09:00', repeat: 'month' }],
  ['model', 'other'],
  ['monthLimitUsd', '5'],
  ['monthUsedUsd', undefined],
  ['monthUsedUsd', '0.42'],
  ['lastDay', null],
  ['version', null],
  ['madeBesideOtherText', null],
  ['whenLine', null],
  ['monthLine', null],
  ['totalLine', null],
  ['lastDayLine', null],
  ['saidLast', { runId: '9', timeLine: 'Fri' }],
  ['saidLast', { runId: 9, timeLine: 'Fri', words: '82 %' }],
  ['saidLast', { runId: '9', words: '82 %' }],
  ['name', 7],
])('a loop whose %s is %j is refused', async (field, wrong) => {
  for (const value of [wrong, undefined]) {
    answerWith({ loop: { ...loop('3'), [field]: value } });
    expect(await api.readLoop('3'), String(value)).toMatchObject(notAsPromised);
  }
});

test.each<[string, () => Promise<unknown>, string, string, unknown]>([
  ['Start loop', () => api.createLoop({ ...wish, createId }), 'POST', '/api/loops', { createId }],
  ['Save', () => api.changeLoop('3', { ...wish, version: 2 }), 'PUT', '/api/loops/3', {}],
  ['Delete', () => api.deleteLoop('3'), 'DELETE', '/api/loops/3', undefined],
  ['Pause', () => api.pauseLoop('3'), 'POST', '/api/loops/3/pause', undefined],
  ['Resume', () => api.resumeLoop('3'), 'POST', '/api/loops/3/resume', undefined],
  ['Set again', () => api.setLoopAgain('3', wish), 'POST', '/api/loops/3/set-again', {}],
])('%s sends one request and gives the loop', async (press, send, method, address, extra) => {
  const value = loop('3');
  answerWith({ loop: value });
  expect(await send()).toEqual({ ok: true, value });
  expect(fetchFake).toHaveBeenCalledOnce();
  const sent = press === 'Save' ? { ...wish, version: 2 } : extra && { ...wish, ...extra };
  expect(request()).toEqual({ address, method, body: sent });

  answerWith({});
  expect(await send()).toMatchObject(notAsPromised);
});

test('the runs are read, the newest or those before one', async () => {
  const value = {
    runs: [runRow('9', { state: 'waiting', result: null, costLine: null }), runRow('8')],
    hasMore: true,
  };
  answerWith(value);
  expect(await api.readRuns('3')).toEqual({ ok: true, value });
  expect(request()).toMatchObject({ address: '/api/loops/3/runs', method: 'GET' });
  answerWith({ runs: [], hasMore: false });
  await api.readRuns('3', '8');
  expect(request().address).toBe('/api/loops/3/runs?before=8');
});

test('100 runs can be all there are', async () => {
  const value = { runs: Array.from({ length: 100 }, (_, i) => runRow(`${i}`)), hasMore: false };
  answerWith(value);
  expect(await api.readRuns('3')).toEqual({ ok: true, value });
});

test.each([undefined, null, 'no'])('runs whose hasMore is %j are refused', async (hasMore) => {
  answerWith({ runs: [runRow('9')], hasMore });
  expect(await api.readRuns('3')).toMatchObject(notAsPromised);
});

test.each([
  ['id', 8],
  ['timeLine', null],
  ['state', 'done'],
  ['result', 'lost'],
  ['resultLine', null],
  ['costLine', 7],
])('a run whose %s is %j fails the runs', async (field, wrong) => {
  for (const value of [wrong, undefined]) {
    answerWith({ runs: [runRow('9'), { ...runRow('8'), [field]: value }], hasMore: false });
    expect(await api.readRuns('3'), String(value)).toMatchObject(notAsPromised);
  }
  answerWith({ hasMore: false });
  expect(await api.readRuns('3')).toMatchObject(notAsPromised);
});

test.each<[RunState, RunResult | null]>([
  ['ended', null],
  ['running', 'said'],
  ['waiting', 'nothing'],
])('a run that is %s with the result %j is refused', async (state, result) => {
  answerWith({ runs: [runRow('9', { state, result })], hasMore: false });
  expect(await api.readRuns('3')).toMatchObject(notAsPromised);
  answerWith(run({ state, result }));
  expect(await api.readRun('3', '9')).toMatchObject(notAsPromised);
});

test('a run is read', async () => {
  const value = run({ state: 'running', result: null, statusLine: null, costLine: null });
  answerWith(value);
  expect(await api.readRun('3', '9')).toEqual({ ok: true, value });
  expect(request()).toMatchObject({ address: '/api/loops/3/runs/9', method: 'GET' });
});

test.each([
  ['chatId', 40],
  ['markerLine', null],
  ['state', 'done'],
  ['result', 'lost'],
  ['statusLine', 7],
  ['costLine', 7],
])('a run read whose %s is %j is refused', async (field, wrong) => {
  for (const value of [wrong, undefined]) {
    answerWith({ ...run(), [field]: value });
    expect(await api.readRun('3', '9'), String(value)).toMatchObject(notAsPromised);
  }
});

test.each<[string, () => Promise<unknown>, string, string, unknown]>([
  ['Stop', () => api.stopRun('3', '9'), 'POST', '/api/loops/3/runs/9/stop', undefined],
  ['Read', () => api.markRunRead('3', '9'), 'POST', '/api/loops/3/runs/9/read', undefined],
  ['Save limit', () => api.setLimitForAll(30), 'PUT', '/api/loops/limit', { usd: 30 }],
  [
    'Quiet hours',
    () => api.setQuietHours({ from: '22:00', to: '07:00' }),
    'PUT',
    '/api/push/quiet-hours',
    { from: '22:00', to: '07:00' },
  ],
  [
    'Turn off',
    () => api.setQuietHours({ off: true }),
    'PUT',
    '/api/push/quiet-hours',
    { off: true },
  ],
])('%s sends one request that says done', async (_, send, method, address, body) => {
  answerWith(undefined, 204);
  expect(await send()).toEqual({ ok: true, value: undefined });
  expect(request()).toEqual({ address, method, body });
  answerWith({ page: 'of a proxy' });
  expect(await send()).toMatchObject(notAsPromised);
});

test.each([400, 404, 409])('a %i is a refusal with the sentence', async (status) => {
  answerWith({ error: 'Not saved.' }, status);
  expect(await api.pauseLoop('3')).toMatchObject({
    ok: false,
    failure: { kind: 'refused', status, sentence: 'Not saved.' },
  });
});

test('no answer and an ended login are told as such', async () => {
  fetchFake.mockRejectedValueOnce(new TypeError('offline'));
  expect(await api.readLoops()).toEqual({ ok: false, failure: { kind: 'no-connection' } });
  const redirected = new Response(null);
  Object.defineProperty(redirected, 'type', { value: 'opaqueredirect' });
  fetchFake.mockResolvedValueOnce(redirected);
  expect(await api.readLoops()).toEqual({ ok: false, failure: { kind: 'login-ended' } });
});
