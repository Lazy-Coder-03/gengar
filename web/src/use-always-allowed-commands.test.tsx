import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { createApi } from './api.ts';
import type { AlwaysAllowedCommand, Answer, Api } from './types.ts';
import { useAlwaysAllowedCommands } from './use-always-allowed-commands.ts';

const LOST =
  'The server’s answer did not come. The command may already be removed. Press Remove to try again.';

function entry(id: string): AlwaysAllowedCommand {
  return { id, command: `rm ${id}.txt`, createdAt: '2026-12-25T10:00:00.000Z' };
}

const done = { ok: true, value: undefined } as const;
const noConnection = { ok: false, failure: { kind: 'no-connection' } } as const;
const loginEnded = { ok: false, failure: { kind: 'login-ended' } } as const;
const alreadyRemoved = refused(404, 'This always allowed command does not exist');

function refused(status: number, sentence: string) {
  return { ok: false, failure: { kind: 'refused', status, sentence } } as const;
}

function listOf(...ids: string[]): Answer<AlwaysAllowedCommand[]> {
  return { ok: true, value: ids.map(entry) };
}

afterEach(() => vi.unstubAllGlobals());

// Each request waits until the test answers it. Reads and removals are numbered from 0.
function setUp() {
  const waitingReads: ((answer: Answer<AlwaysAllowedCommand[]>) => void)[] = [];
  const waitingRemovals: ((answer: Answer<undefined>) => void)[] = [];
  const listAlwaysAllowedCommands = vi.fn<Api['listAlwaysAllowedCommands']>(
    () => new Promise((resolve) => waitingReads.push(resolve)),
  );
  const removeAlwaysAllowedCommand = vi.fn<Api['removeAlwaysAllowedCommand']>(
    () => new Promise((resolve) => waitingRemovals.push(resolve)),
  );
  const onLoginEnded = vi.fn();
  const api = { listAlwaysAllowedCommands, removeAlwaysAllowedCommand } as unknown as Api;
  const { result } = renderHook(() => useAlwaysAllowedCommands({ api, onLoginEnded }), {
    wrapper: StrictMode,
  });

  return {
    listAlwaysAllowedCommands,
    removeAlwaysAllowedCommand,
    onLoginEnded,
    result,
    ids: () => result.current.commands.map(({ id }) => id),
    // Not awaited, so that the test goes on while the request is out.
    read: () => act(() => void result.current.read()),
    remove: (id: string) => act(() => void result.current.remove(id)),
    answerRead: (read: number, answer: Answer<AlwaysAllowedCommand[]>) =>
      act(async () => waitingReads[read]?.(answer)),
    answerRemoval: (removal: number, answer: Answer<undefined>) =>
      act(async () => waitingRemovals[removal]?.(answer)),
  };
}

/** A list whose read 0 has been answered, the last id being the newest. */
async function setUpWith(...ids: string[]) {
  const list = setUp();
  list.read();
  await list.answerRead(0, listOf(...ids));
  return list;
}

test('nothing is read before the first read is asked for', () => {
  const { listAlwaysAllowedCommands, result } = setUp();
  expect(result.current).toMatchObject({ status: 'unread', commands: [], removals: {} });
  expect(listAlwaysAllowedCommands).not.toHaveBeenCalled();
});

test('the list is newest first', async () => {
  const { read, answerRead, ids, result } = setUp();
  read();
  expect(result.current.status).toBe('loading');
  await answerRead(0, listOf('1', '2', '3'));
  expect(result.current.status).toBe('loaded');
  expect(ids()).toEqual(['3', '2', '1']);
});

test('a later read keeps the list until its answer', async () => {
  const { read, answerRead, ids, result } = await setUpWith('1');
  read();
  expect(result.current.status).toBe('loaded');
  expect(ids()).toEqual(['1']);
  await answerRead(1, listOf('1', '2'));
  expect(ids()).toEqual(['2', '1']);
});

test('the later of two reads counts', async () => {
  const { read, answerRead, ids, result } = setUp();
  read();
  read();
  await answerRead(1, listOf('2'));
  await answerRead(0, listOf('1'));
  expect(ids()).toEqual(['2']);

  read();
  read();
  await answerRead(2, noConnection);
  expect(result.current.status).toBe('loaded');
});

test('a read begun before the removal does not bring the entry back', async () => {
  const { read, remove, answerRead, answerRemoval, ids } = await setUpWith('1', '2');
  remove('1');
  read();
  await answerRemoval(0, done);
  await answerRead(1, listOf('1', '2'));
  expect(ids()).toEqual(['2']);
});

// The command would run without asking while the list says that it is gone.
test('a read begun after the removal shows what the server has', async () => {
  const { read, remove, answerRead, answerRemoval, ids } = await setUpWith('1', '2');
  remove('1');
  await answerRemoval(0, done);
  read();
  await answerRead(1, listOf('1', '2'));
  expect(ids()).toEqual(['2', '1']);
});

test('a failed read shows no list', async () => {
  const { read, answerRead, onLoginEnded, result } = await setUpWith('1');
  read();
  await answerRead(1, noConnection);
  expect(result.current).toMatchObject({ status: 'failed', commands: [] });
  expect(onLoginEnded).not.toHaveBeenCalled();

  read();
  expect(result.current.status).toBe('loading');
  await answerRead(2, loginEnded);
  expect(result.current.status).toBe('failed');
  expect(onLoginEnded).toHaveBeenCalledTimes(1);
});

test('a read that breaks off is a failed one', async () => {
  const { read, listAlwaysAllowedCommands, result } = setUp();
  listAlwaysAllowedCommands.mockRejectedValueOnce(new Error('The storage is refused'));
  read();
  await act(async () => {});
  expect(result.current.status).toBe('failed');
});

test('a removal takes the entry out', async () => {
  const { remove, answerRemoval, removeAlwaysAllowedCommand, ids, result } = await setUpWith(
    '1',
    '2',
  );
  remove('1');
  remove('1');
  expect(removeAlwaysAllowedCommand.mock.calls).toEqual([['1']]);
  expect(result.current.removals).toEqual({ 1: { phase: 'removing' } });
  expect(ids()).toEqual(['2', '1']);
  expect(result.current.said.words).toBe('');

  await answerRemoval(0, done);
  expect(ids()).toEqual(['2']);
  expect(result.current.removals).toEqual({});
  expect(result.current.said.words).toBe('Removed');

  remove('1');
  expect(removeAlwaysAllowedCommand).toHaveBeenCalledTimes(1);
});

test('a command another tab removed reads as removed', async () => {
  const { remove, answerRemoval, listAlwaysAllowedCommands, ids, result } = await setUpWith('1');
  remove('1');
  await answerRemoval(0, alreadyRemoved);
  expect(ids()).toEqual([]);
  expect(result.current.said.words).toBe('Removed');
  expect(listAlwaysAllowedCommands).toHaveBeenCalledTimes(1);
});

test('two removals at once', async () => {
  const { remove, answerRemoval, removeAlwaysAllowedCommand, ids, result } = await setUpWith(
    '1',
    '2',
    '3',
  );
  remove('1');
  remove('3');
  expect(removeAlwaysAllowedCommand.mock.calls).toEqual([['1'], ['3']]);
  await answerRemoval(1, done);
  const { count } = result.current.said;
  expect(ids()).toEqual(['2', '1']);
  expect(result.current.removals).toEqual({ 1: { phase: 'removing' } });

  await answerRemoval(0, done);
  expect(ids()).toEqual(['2']);
  // The same word again, which the count makes heard again.
  expect(result.current.said).toEqual({ words: 'Removed', count: count + 1 });
});

test.each([
  ['no connection', noConnection],
  ['a 5xx', refused(502, 'The server answered 502')],
  ['a 5xx with the words of a 404', refused(500, alreadyRemoved.failure.sentence)],
  ['an answer that cannot be read', refused(200, 'The server answered 200')],
  ['a 404 of something in front of the server', refused(404, 'The server answered 404')],
])('a lost answer says so and reads the list: %s', async (_name, lost) => {
  const list = await setUpWith('1', '2');
  const { remove, answerRemoval, answerRead, listAlwaysAllowedCommands, ids, result } = list;
  remove('1');
  await answerRemoval(0, lost);
  expect(result.current.removals).toEqual({ 1: { phase: 'failed', sentence: LOST } });
  expect(result.current.said.words).toBe(LOST);
  expect(ids()).toEqual(['2', '1']);
  expect(listAlwaysAllowedCommands).toHaveBeenCalledTimes(2);

  await answerRead(1, listOf('2'));
  expect(ids()).toEqual(['2']);
  expect(result.current.removals).toEqual({});
  // The page did not hear that this removal was done.
  expect(result.current.said.words).toBe(LOST);
  expect(listAlwaysAllowedCommands).toHaveBeenCalledTimes(2);
});

test.each([
  ['no connection', noConnection, 0],
  ['an ended login', loginEnded, 1],
  ['no failure, and the entry is still there', listOf('1'), 0],
])('a lost answer whose read fails keeps the entry and its sentence: %s', async (...given) => {
  const [, answerToRead, loginsEnded] = given;
  const { remove, answerRemoval, answerRead, ids, result, onLoginEnded } = await setUpWith('1');
  remove('1');
  await answerRemoval(0, noConnection);
  await answerRead(1, answerToRead);
  expect(result.current.status).toBe('loaded');
  expect(ids()).toEqual(['1']);
  expect(result.current.removals).toEqual({ 1: { phase: 'failed', sentence: LOST } });
  expect(onLoginEnded).toHaveBeenCalledTimes(loginsEnded);
});

test('a lost answer whose read fails while the list loads does not leave it loading', async () => {
  const { read, remove, answerRemoval, answerRead, result } = await setUpWith('1');
  remove('1');
  read();
  await answerRead(1, noConnection);
  read();
  expect(result.current.status).toBe('loading');
  await answerRemoval(0, noConnection);
  await answerRead(3, noConnection);
  expect(result.current.status).toBe('failed');

  // The entry comes back with what became of its removal.
  read();
  await answerRead(4, listOf('1'));
  expect(result.current.removals).toEqual({ 1: { phase: 'failed', sentence: LOST } });
});

test('a removal goes on through a list that did not load', async () => {
  const { read, remove, answerRead, result } = await setUpWith('1');
  remove('1');
  read();
  await answerRead(1, noConnection);
  read();
  await answerRead(2, listOf('1'));
  expect(result.current.removals).toEqual({ 1: { phase: 'removing' } });
});

test('a failure for an entry that a read no longer has is not told', async () => {
  const { read, remove, answerRead, answerRemoval, listAlwaysAllowedCommands, result } =
    await setUpWith('1', '2');
  remove('1');
  read();
  await answerRead(1, listOf('2'));
  await answerRemoval(0, noConnection);
  expect(result.current.removals).toEqual({});
  expect(result.current.said.words).toBe('');
  expect(listAlwaysAllowedCommands).toHaveBeenCalledTimes(2);
});

test('a refusal names its sentence', async () => {
  const { remove, answerRemoval, listAlwaysAllowedCommands, ids, result } = await setUpWith('1');
  remove('1');
  await answerRemoval(0, refused(403, 'This account is not allowed'));
  const sentence = 'Not removed. This account is not allowed.';
  expect(result.current.removals).toEqual({ 1: { phase: 'failed', sentence } });
  expect(result.current.said.words).toBe(sentence);
  expect(ids()).toEqual(['1']);
  expect(listAlwaysAllowedCommands).toHaveBeenCalledTimes(1);
});

test('an ended login', async () => {
  const { remove, answerRemoval, onLoginEnded, result } = await setUpWith('1');
  remove('1');
  await answerRemoval(0, loginEnded);
  const sentence = 'Not removed. Your login has ended.';
  expect(result.current.removals).toEqual({ 1: { phase: 'failed', sentence } });
  expect(result.current.said.words).toBe(sentence);
  expect(onLoginEnded).toHaveBeenCalledTimes(1);
});

test('Remove again after a failure', async () => {
  const { remove, answerRemoval, removeAlwaysAllowedCommand, ids, result } = await setUpWith('1');
  remove('1');
  await answerRemoval(0, refused(403, 'This account is not allowed'));
  remove('1');
  expect(removeAlwaysAllowedCommand).toHaveBeenCalledTimes(2);
  expect(result.current.removals).toEqual({ 1: { phase: 'removing' } });
  expect(result.current.said.words).toBe('');
  await answerRemoval(1, done);
  expect(ids()).toEqual([]);
});

test.each([
  ['the server’s own', '{"error":"This always allowed command does not exist"}', []],
  ['a page in front of it', '<h1>Not found</h1>', ['1']],
])('a 404 is a removed command only from the server: %s', async (_name, body, left) => {
  const list = JSON.stringify({ alwaysAllowedCommands: [entry('1')] });
  vi.stubGlobal('fetch', async (_address: string, { method }: RequestInit) =>
    method === 'DELETE' ? new Response(body, { status: 404 }) : new Response(list),
  );
  const options = { api: createApi(), onLoginEnded: vi.fn() };
  const { result } = renderHook(() => useAlwaysAllowedCommands(options));
  await act(() => result.current.read());
  await act(() => result.current.remove('1'));
  expect(result.current.commands.map(({ id }) => id)).toEqual(left);
});
