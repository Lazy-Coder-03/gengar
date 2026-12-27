import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { expect, test, vi } from 'vitest';
import type { AlwaysAllowedCommand, Answer, Api } from './types.ts';
import { useAlwaysAllowedCommands } from './use-always-allowed-commands.ts';
import {
  alreadyRemoved,
  done,
  loginEnded,
  noConnection,
  refused,
} from './use-always-allowed-commands-test-answers.ts';

const LOST =
  'The server’s answer did not come. The command may already be removed. Press Remove to try again.';

const STILL_THERE = 'Not removed. Press Remove to try again.';

function entry(id: string): AlwaysAllowedCommand {
  return { id, command: `rm ${id}.txt`, createdAt: '2026-12-25T10:00:00.000Z' };
}

function listOf(...ids: string[]): Answer<AlwaysAllowedCommand[]> {
  return { ok: true, value: ids.map(entry) };
}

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
  const onGone = vi.fn();
  const api = { listAlwaysAllowedCommands, removeAlwaysAllowedCommand } as unknown as Api;
  const { result } = renderHook(() => useAlwaysAllowedCommands({ api, onLoginEnded, onGone }), {
    wrapper: StrictMode,
  });

  return {
    listAlwaysAllowedCommands,
    removeAlwaysAllowedCommand,
    onLoginEnded,
    onGone,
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

// The same text can be on the list again under a new id.
test('a command another tab removed reads as removed, and the list is read once more', async () => {
  const { remove, answerRemoval, answerRead, ids, result } = await setUpWith('1', '2');
  remove('1');
  await answerRemoval(0, alreadyRemoved);
  expect(ids()).toEqual(['2']);
  expect(result.current.said.words).toBe('Removed');
  await answerRead(1, listOf('2', '3'));
  expect(ids()).toEqual(['3', '2']);

  // No sentence says that the list may be out of date, so without that read none is shown.
  remove('2');
  await answerRemoval(1, alreadyRemoved);
  await answerRead(2, noConnection);
  expect(result.current).toMatchObject({ status: 'failed', commands: [] });
});

test('an empty list is not shown while it is read again', async () => {
  const { read, answerRead, result } = await setUpWith();
  expect(result.current.status).toBe('loaded');
  read();
  expect(result.current.status).toBe('loading');
  await answerRead(1, listOf());
  expect(result.current.status).toBe('loaded');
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
  ['a 5xx', refused(502, 'The server answered 502')],
  ['a 5xx with the words of a 404', refused(500, alreadyRemoved.failure.sentence)],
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
  expect(result.current.removals).toEqual({ 1: { phase: 'failed', sentence: STILL_THERE } });
});

test('a failure for an entry that a read no longer has is not told', async () => {
  const { read, remove, answerRead, answerRemoval, result } = await setUpWith('1');
  remove('1');
  read();
  await answerRead(1, listOf());
  // The empty list is being read again when the answer comes.
  read();
  await answerRemoval(0, noConnection);
  expect(result.current.removals).toEqual({});
  expect(result.current.said.words).toBe('');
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

test('an empty list that is still being read is not shown after the last entry was removed', async () => {
  const { read, remove, answerRemoval, answerRead, result } = await setUpWith('1');
  remove('1');
  read();
  await answerRemoval(0, done);
  expect(result.current).toMatchObject({ status: 'loading', commands: [] });
  await answerRead(1, listOf('1'));
  expect(result.current).toMatchObject({ status: 'loaded', commands: [] });
});

// The read that was overtaken could have brought a text that was allowed elsewhere.
test('a lost answer whose failed read overtook another one keeps no older list', async () => {
  const { read, remove, answerRemoval, answerRead, result } = await setUpWith('1', '2');
  remove('1');
  read();
  await answerRemoval(0, noConnection);
  await answerRead(2, noConnection);
  expect(result.current).toMatchObject({ status: 'failed', commands: [] });
});

test('two lost answers side by side keep the entries and their sentences', async () => {
  const { remove, answerRemoval, answerRead, ids, result } = await setUpWith('1', '2');
  remove('1');
  remove('2');
  await answerRemoval(0, noConnection);
  await answerRemoval(1, noConnection);
  await answerRead(2, noConnection);
  expect(ids()).toEqual(['2', '1']);
  expect(Object.keys(result.current.removals)).toEqual(['1', '2']);
});

test('every way an entry goes is told once', async () => {
  const list = await setUpWith('1', '2', '3', '4', '5');
  const { read, remove, answerRemoval, answerRead, onGone } = list;
  onGone.mockClear();
  remove('1');
  await answerRemoval(0, done);
  expect(onGone).toHaveBeenCalledTimes(1);

  remove('2');
  await answerRemoval(1, alreadyRemoved);
  expect(onGone).toHaveBeenCalledTimes(2);
  await answerRead(1, listOf('3', '4', '5'));
  expect(onGone).toHaveBeenCalledTimes(2);

  remove('3');
  await answerRemoval(2, noConnection);
  expect(onGone).toHaveBeenCalledTimes(2);
  await answerRead(2, listOf('4', '5'));
  expect(onGone).toHaveBeenCalledTimes(3);

  // Removed in another tab.
  read();
  await answerRead(3, listOf('5'));
  expect(onGone).toHaveBeenCalledTimes(4);
});

test('an entry whose lost removal is confirmed only after a failed read is told too', async () => {
  const { read, remove, answerRemoval, answerRead, onGone } = await setUpWith('1');
  onGone.mockClear();
  remove('1');
  await answerRemoval(0, noConnection);
  read();
  await answerRead(2, noConnection);
  read();
  await answerRead(3, listOf());
  expect(onGone).toHaveBeenCalledTimes(1);
});

test('a later read that still has the entry says that it was not removed', async () => {
  const { read, remove, answerRemoval, answerRead, result } = await setUpWith('1', '2');
  remove('1');
  remove('2');
  // This read is under way when the answer gets lost, so what it has proves nothing.
  read();
  await answerRemoval(0, noConnection);
  await answerRead(1, listOf('1', '2'));
  await answerRead(2, listOf('1', '2'));
  const lost = { phase: 'failed', sentence: LOST };
  expect(result.current.removals).toEqual({ 1: lost, 2: { phase: 'removing' } });

  read();
  await answerRead(3, listOf('1', '2'));
  const notRemoved = { phase: 'failed', sentence: STILL_THERE };
  expect(result.current.removals).toEqual({ 1: notRemoved, 2: { phase: 'removing' } });
  expect(result.current.said.words).toBe(STILL_THERE);
  const { count } = result.current.said;
  read();
  await answerRead(4, listOf('1', '2'));
  expect(result.current.said.count).toBe(count);
});

test('a later read leaves the sentence of a refusal', async () => {
  const { read, remove, answerRemoval, answerRead, result } = await setUpWith('1');
  remove('1');
  await answerRemoval(0, refused(403, 'This account is not allowed'));
  read();
  await answerRead(1, listOf('1'));
  const sentence = 'Not removed. This account is not allowed.';
  expect(result.current.removals).toEqual({ 1: { phase: 'failed', sentence } });
});

// Which entries there were is not known any more, so one can have gone unseen.
test('the first list after a failed read counts as one in which an entry may have gone', async () => {
  const { read, answerRead, onGone } = await setUpWith('1');
  onGone.mockClear();
  read();
  await answerRead(1, noConnection);
  expect(onGone).not.toHaveBeenCalled();
  read();
  await answerRead(2, listOf());
  expect(onGone).toHaveBeenCalledTimes(1);
});

// A command can have gone in another tab before this page knew of any.
test('the first answered read counts as one in which an entry may have gone', async () => {
  const { read, answerRead, onGone } = setUp();
  read();
  await answerRead(0, noConnection);
  expect(onGone).not.toHaveBeenCalled();
  read();
  await answerRead(1, listOf('1'));
  expect(onGone).toHaveBeenCalledTimes(1);
  read();
  await answerRead(2, listOf('1'));
  expect(onGone).toHaveBeenCalledTimes(1);
});
