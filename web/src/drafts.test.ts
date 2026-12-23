import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createDrafts } from './drafts.ts';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function refuseWrites() {
  return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
}

test('a chat without a draft has an empty one', () => {
  expect(createDrafts().read('7')).toEqual({ text: '' });
});

test('a draft survives a reload with its sendId and chatId', () => {
  createDrafts().write('new', { text: 'Leeks?\n', sendId: 'send-1', chatId: '9' });
  expect(createDrafts().read('new')).toEqual({ text: 'Leeks?\n', sendId: 'send-1', chatId: '9' });
  expect(localStorage.getItem('gengar.draft.new')).not.toBeNull();
});

test('each chat and the new chat keep their own draft', () => {
  const drafts = createDrafts();
  drafts.write('7', { text: 'seven' });
  drafts.write('77', { text: 'seventy-seven' });
  drafts.write('new', { text: 'new' });
  drafts.clear('7');
  expect(drafts.read('7')).toEqual({ text: '' });
  expect(drafts.read('77')).toEqual({ text: 'seventy-seven' });
  expect(drafts.read('new')).toEqual({ text: 'new' });
});

test.each(['', 'not JSON', 'null', '7', '"text"', '[]', '{}', '{"text":7}'])(
  'stored content that reads %j counts as no draft',
  (stored) => {
    localStorage.setItem('gengar.draft.7', stored);
    expect(createDrafts().read('7')).toEqual({ text: '' });
  },
);

test.each([
  { sendId: 7, chatId: 9 },
  { sendId: 'a b', chatId: '../replies/2' },
  { sendId: '', chatId: '' },
  { sendId: 'a'.repeat(65), chatId: '1234567890123456789' },
])('ids the server never takes are left out and the text stays: %j', (ids) => {
  localStorage.setItem('gengar.draft.new', JSON.stringify({ text: 'Leeks?', ...ids }));
  expect(createDrafts().read('new')).toEqual({ text: 'Leeks?' });
});

test('a write the storage refuses is kept in the page', () => {
  const drafts = createDrafts();
  drafts.write('7', { text: 'first' });
  const setItem = refuseWrites();
  drafts.write('7', { text: 'second', sendId: 'send-2' });
  expect(drafts.read('7')).toEqual({ text: 'second', sendId: 'send-2' });
  expect(drafts.read('8')).toEqual({ text: '' });

  setItem.mockRestore();
  drafts.write('7', { text: 'third' });
  expect(drafts.read('7')).toEqual({ text: 'third' });
  expect(createDrafts().read('7')).toEqual({ text: 'third' });
});

test('clearing also forgets a draft the storage refused', () => {
  const drafts = createDrafts();
  refuseWrites();
  drafts.write('7', { text: 'second' });
  drafts.clear('7');
  expect(drafts.read('7')).toEqual({ text: '' });
});

test('drafts work in the page when the browser refuses its storage altogether', () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('refused', 'SecurityError');
  });
  const drafts = createDrafts();
  expect(drafts.read('7')).toEqual({ text: '' });
  drafts.write('7', { text: 'kept' });
  expect(drafts.read('7')).toEqual({ text: 'kept' });
  drafts.clear('7');
  expect(drafts.read('7')).toEqual({ text: '' });
});

test('the chat made for a message is known in every tab', () => {
  const drafts = createDrafts();
  expect(drafts.madeChat('send-1')).toBeUndefined();
  drafts.keepMadeChat('send-1', '9');
  expect(createDrafts().madeChat('send-1')).toBe('9');
  expect(createDrafts().madeChat('send-2')).toBeUndefined();
});

test('the chat made for a message is known in the page when the storage refuses it', () => {
  const drafts = createDrafts();
  drafts.keepMadeChat('send-1', '9');
  const setItem = refuseWrites();
  drafts.keepMadeChat('send-2', '10');
  expect(drafts.madeChat('send-2')).toBe('10');
  setItem.mockRestore();
  drafts.keepMadeChat('send-3', '11');
  expect(drafts.madeChat('send-3')).toBe('11');
});

/** What this tab's browser tells it when another tab changed the storage. */
function tellChange(key: string | null, oldValue: string | null, newValue: string | null) {
  window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }));
}

test('a followed draft tells what another tab changed, until it is let go', () => {
  const listener = { onChanged: vi.fn(), onAllCleared: vi.fn() };
  const letGo = createDrafts().follow('7', listener);
  tellChange('gengar.draft.7', null, JSON.stringify({ text: 'L', sendId: 'send-1' }));
  expect(listener.onChanged).toHaveBeenLastCalledWith(
    { text: '' },
    { text: 'L', sendId: 'send-1' },
  );
  tellChange('gengar.draft.7', JSON.stringify({ text: 'L' }), 'not JSON');
  expect(listener.onChanged).toHaveBeenLastCalledWith({ text: 'L' }, { text: '' });
  tellChange('gengar.draft.77', null, JSON.stringify({ text: 'other' }));
  expect(listener.onChanged).toHaveBeenCalledTimes(2);

  expect(listener.onAllCleared).not.toHaveBeenCalled();
  tellChange(null, null, null);
  expect(listener.onAllCleared).toHaveBeenCalledTimes(1);
  expect(listener.onChanged).toHaveBeenCalledTimes(2);

  letGo();
  tellChange('gengar.draft.7', null, JSON.stringify({ text: 'L' }));
  tellChange(null, null, null);
  expect(listener.onChanged).toHaveBeenCalledTimes(2);
  expect(listener.onAllCleared).toHaveBeenCalledTimes(1);
});

test("another tab's change replaces a refused draft of the same text, and no other", () => {
  const drafts = createDrafts();
  const letGo = drafts.follow('7', { onChanged: vi.fn(), onAllCleared: vi.fn() });
  const setItem = refuseWrites();
  drafts.write('7', { text: 'Leeks?', sendId: 'send-1' });
  tellChange('gengar.draft.7', JSON.stringify({ text: 'Rice?' }), null);
  expect(drafts.read('7')).toEqual({ text: 'Leeks?', sendId: 'send-1' });
  tellChange('gengar.draft.7', JSON.stringify({ text: 'Leeks?' }), null);
  expect(drafts.read('7')).toEqual({ text: '' });
  setItem.mockRestore();
  letGo();
});
