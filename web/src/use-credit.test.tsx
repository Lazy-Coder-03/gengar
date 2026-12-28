import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { expect, test, vi } from 'vitest';
import type { Answer, Api, Credit } from './types.ts';
import { useCredit } from './use-credit.ts';

const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };

function credit(usedUsd: number): Credit {
  const cycleStart = '2026-12-01T00:00:00.000Z';
  return { usedUsd, sizeUsd: 200, cycleStart, cycleEnd: '2027-01-01T00:00:00.000Z' };
}

function known(usedUsd: number): Answer<Credit> {
  return { ok: true, value: credit(usedUsd) };
}

// Each read waits until the test answers it. Reads are numbered from 0.
function setUp() {
  const waiting: ((answer: Answer<Credit>) => void)[] = [];
  const readCredit = vi.fn<Api['readCredit']>(
    () => new Promise((resolve) => waiting.push(resolve)),
  );
  const onLoginEnded = vi.fn();
  const api = { readCredit } as unknown as Api;
  const { result, rerender } = renderHook(() => useCredit({ api, onLoginEnded }), {
    wrapper: StrictMode,
  });

  return {
    readCredit,
    onLoginEnded,
    result,
    rerender,
    // Not awaited, so that the test goes on while the request is out.
    read: () => act(() => void result.current.read()),
    answer: (read: number, given: Answer<Credit>) => act(async () => waiting[read]?.(given)),
  };
}

test('the first read', async () => {
  const hook = setUp();
  expect(hook.result.current).toMatchObject({
    state: 'unread',
    credit: undefined,
    failure: undefined,
  });
  expect(hook.readCredit).not.toHaveBeenCalled();

  await hook.read();
  expect(hook.result.current.state).toBe('loading');
  await hook.answer(0, known(41.2));
  expect(hook.result.current).toMatchObject({
    state: 'known',
    credit: credit(41.2),
    failure: undefined,
  });
});

test('a first read that fails', async () => {
  const hook = setUp();
  await hook.read();
  await hook.answer(0, noConnection);
  expect(hook.result.current).toMatchObject({
    state: 'failed',
    credit: undefined,
    failure: { kind: 'no-connection' },
  });
});

test('a failed read keeps the older credit', async () => {
  const hook = setUp();
  await hook.read();
  await hook.answer(0, known(41.2));

  await hook.read();
  expect(hook.result.current).toMatchObject({ state: 'loading', credit: credit(41.2) });
  await hook.answer(1, noConnection);
  expect(hook.result.current).toMatchObject({
    state: 'failed',
    credit: credit(41.2),
    failure: { kind: 'no-connection' },
  });

  // The failure stays while the next read asks, so that what offers to try again stays too.
  await hook.read();
  expect(hook.result.current).toMatchObject({
    state: 'loading',
    credit: credit(41.2),
    failure: { kind: 'no-connection' },
  });
  await hook.answer(2, known(42));
  expect(hook.result.current).toMatchObject({
    state: 'known',
    credit: credit(42),
    failure: undefined,
  });
});

test('an older answer does not replace a newer one', async () => {
  const hook = setUp();
  await hook.read();
  await hook.read();
  await hook.answer(1, known(2));
  await hook.answer(0, known(1));
  expect(hook.result.current).toMatchObject({ state: 'known', credit: credit(2) });

  await hook.read();
  await hook.read();
  await hook.answer(2, loginEnded);
  expect(hook.result.current.state).toBe('loading');
  expect(hook.onLoginEnded).not.toHaveBeenCalled();
});

test('the login ends at a read', async () => {
  const hook = setUp();
  await hook.read();
  await hook.answer(0, loginEnded);
  expect(hook.onLoginEnded).toHaveBeenCalledOnce();
  expect(hook.result.current).toMatchObject({
    state: 'unread',
    credit: undefined,
    failure: undefined,
  });

  await hook.read();
  await hook.answer(1, known(41.2));
  await hook.read();
  await hook.answer(2, noConnection);
  await hook.read();
  await hook.answer(3, loginEnded);
  expect(hook.result.current).toMatchObject({
    state: 'known',
    credit: credit(41.2),
    failure: undefined,
  });
});

test('what the hook gives stays the same until a read changes it', async () => {
  const hook = setUp();
  const before = hook.result.current;
  hook.rerender();
  expect(hook.result.current).toBe(before);
});

test('what the hook does at an ended login is taken from its last drawing', async () => {
  const before = vi.fn();
  const after = vi.fn();
  const api = { readCredit: async () => loginEnded } as unknown as Api;
  const { result, rerender } = renderHook(({ onLoginEnded }) => useCredit({ api, onLoginEnded }), {
    initialProps: { onLoginEnded: before },
  });
  rerender({ onLoginEnded: after });
  await act(() => result.current.read());
  expect(before).not.toHaveBeenCalled();
  expect(after).toHaveBeenCalledOnce();
});
