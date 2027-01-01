import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { failedRemindersCount, useFailedRemindersNotice } from './failed-reminders.ts';
import { electrician, oven, plants, reminder } from './reminders-api-fake.ts';
import type { Reminder } from './reminders-types.ts';
import type { RemindersRead } from './use-reminders.ts';

const NO_DEVICE: Reminder = { ...electrician, sendResult: 'no_device' };
const NOT_DELIVERED: Reminder = { ...electrician, id: '8', sendResult: 'not_delivered' };

function read(...reminders: Reminder[]): RemindersRead {
  return { list: { nowWords: 'Thu 31 Dec 2026, 18:04', reminders } };
}

afterEach(() => vi.useRealTimers());

test('only a due reminder that reached no device counts', () => {
  expect(failedRemindersCount(read(NO_DEVICE, NOT_DELIVERED))).toBe(2);
  const none = [electrician, oven, plants, { ...electrician, sendResult: null }];
  expect(failedRemindersCount(read(...none))).toBe(0);
  for (const state of ['snoozed', 'coming', 'paused', 'done', 'deleted'] as const) {
    expect(failedRemindersCount(read({ ...NO_DEVICE, state })), state).toBe(0);
  }
});

test('without a list, or after a read that failed, none counts', () => {
  expect(failedRemindersCount({})).toBe(0);
  for (const problem of ['failed', 'login-ended'] as const) {
    expect(failedRemindersCount({ ...read(NO_DEVICE), problem })).toBe(0);
  }
});

type NoticeProps = { reminders: RemindersRead; isHeldBack?: boolean; isCovered?: boolean };

function renderNotice(first: RemindersRead) {
  const onShow = vi.fn();
  const hook = renderHook(
    ({ reminders, isHeldBack = false, isCovered = false }: NoticeProps) =>
      useFailedRemindersNotice(reminders, { isHeldBack, isCovered }, onShow),
    { initialProps: { reminders: first } as NoticeProps },
  );
  return { ...hook, onShow };
}

test('the sentence for one and for several, which is no plain notice', () => {
  const one = renderNotice(read(NO_DEVICE)).result.current;
  expect(one?.text).toBe('A reminder is due and did not reach you.');
  expect(one?.tone).toBeUndefined();
  expect(one?.action?.label).toBe('Show reminders');
  const several = read(NO_DEVICE, NOT_DELIVERED, reminder('9', { ...NO_DEVICE, id: '9' }));
  expect(renderNotice(several).result.current?.text).toBe(
    '3 reminders are due and did not reach you.',
  );
});

test('under a dialog none comes or tells more, and one that stands there stays', () => {
  const two = read(NO_DEVICE, NOT_DELIVERED);
  const { result, rerender } = renderNotice(read());
  rerender({ reminders: read(NO_DEVICE), isCovered: true });
  expect(result.current).toBeUndefined();
  rerender({ reminders: read(NO_DEVICE) });
  const one = result.current;
  expect(one).toBeDefined();
  rerender({ reminders: read(NO_DEVICE), isCovered: true });
  rerender({ reminders: two, isCovered: true });
  expect(result.current).toBe(one);
  rerender({ reminders: two });
  expect(result.current?.text).toContain('2 reminders');
  // What is done goes at once.
  rerender({ reminders: read(NO_DEVICE), isCovered: true });
  expect(result.current?.text).toContain('A reminder');
  rerender({ reminders: read(), isCovered: true });
  rerender({ reminders: read(NO_DEVICE), isCovered: true });
  expect(result.current).toBeUndefined();
});

// The message box would else grow anew, and say it again, at each look.
test('a read that finds the same gives the same notice', () => {
  const { result, rerender } = renderNotice(read(NO_DEVICE));
  const before = result.current;
  rerender({ reminders: read(NOT_DELIVERED) });
  expect(result.current).toBe(before);
  rerender({ reminders: read(NOT_DELIVERED), isHeldBack: true });
  expect(result.current).toBeUndefined();
});

test('a press counts from 400 ms after it came, also when it comes again', () => {
  vi.useFakeTimers();
  const { result, rerender, onShow } = renderNotice(read(NO_DEVICE));
  const press = () => act(() => result.current?.action?.onPress());
  vi.advanceTimersByTime(399);
  press();
  expect(onShow).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  press();
  expect(onShow).toHaveBeenCalledOnce();

  rerender({ reminders: read(NO_DEVICE), isHeldBack: true });
  rerender({ reminders: read(NO_DEVICE) });
  press();
  expect(onShow).toHaveBeenCalledOnce();
});
