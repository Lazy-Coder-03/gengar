import { act, renderHook } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { Answer, LastBackup } from './types.ts';
import { useLateBackup } from './use-late-backup.ts';

const late: LastBackup = { isLate: true, lastGoodAt: new Date(2026, 11, 26, 2, 41).toISOString() };

async function shown(...answers: (LastBackup | 'lost')[]) {
  const readLastBackup = vi.fn<() => Promise<Answer<LastBackup>>>();
  for (const answer of answers) {
    if (answer === 'lost') readLastBackup.mockRejectedValueOnce(new Error('lost'));
    else readLastBackup.mockResolvedValueOnce({ ok: true, value: answer });
  }
  const api = { readLastBackup };
  const { result } = renderHook(() => useLateBackup(api));
  const sentences: (string | undefined)[] = [];
  for (const [index] of answers.entries()) {
    await act(async () => {
      if (index > 0) window.dispatchEvent(new Event('focus'));
    });
    sentences.push(result.current);
  }
  expect(readLastBackup).toHaveBeenCalledTimes(answers.length);
  return sentences;
}

test('a late backup is told with the day of the last good one', async () => {
  const [sentence] = await shown(late);
  expect(sentence).toMatch(/^The nightly backup fails. The last good one is from .*2026.*\.$/);
  expect(sentence).toContain('26');
});

test('without a known one it says so', async () => {
  const none = { isLate: true, lastGoodAt: null };
  expect(await shown(none)).toEqual(['No backup of your chats is known.']);
});

test('it goes once a look at the page finds a new one, and stays when that look fails', async () => {
  const [first, afterLost, afterGood] = await shown(late, 'lost', { ...late, isLate: false });
  expect(afterLost).toBe(first);
  expect(afterGood).toBeUndefined();
});
