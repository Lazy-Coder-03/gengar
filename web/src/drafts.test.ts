import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createDrafts, joinDrafts, withoutArrived, withoutChoice } from './drafts.ts';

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

const parts = [
  { text: 'Pie?', sendId: 'send-1' },
  { text: 'Rice?\nLeeks?', sendId: 'send-3', parts: [{ text: 'Rice?' }, { text: 'Leeks?' }] },
];

test('a joined draft survives a reload with its parts', () => {
  const draft = { text: 'Pie?\nRice?\nLeeks?', sendId: 'send-2', parts };
  createDrafts().write('7', draft);
  expect(createDrafts().read('7')).toEqual(draft);
});

test('an id the server never takes is left out of a part too', () => {
  const stored = {
    text: 'Pie?\nRice?',
    parts: [{ text: 'Pie?', sendId: 'a b' }, { text: 'Rice?' }],
  };
  localStorage.setItem('gengar.draft.7', JSON.stringify(stored));
  expect(createDrafts().read('7')).toEqual({
    text: 'Pie?\nRice?',
    parts: [{ text: 'Pie?' }, { text: 'Rice?' }],
  });
});

test.each([
  [7],
  [[]],
  [[{ text: 'Pie?\nRice?' }]],
  [[{ text: 'Pie?' }, null]],
  [[{ text: 'Pie?' }, { text: 7 }]],
  [[{ text: 'Pie?' }, { text: 'Leeks?' }]],
])('parts that do not make up the text are left out: %j', (stored) => {
  localStorage.setItem('gengar.draft.7', JSON.stringify({ text: 'Pie?\nRice?', parts: stored }));
  expect(createDrafts().read('7')).toEqual({ text: 'Pie?\nRice?' });
});

const opus = { model: 'opus', effort: 'high' } as const;

test('keeps the choice of a tried text and of a first send', () => {
  const drafts = createDrafts();
  const part = {
    text: 'Rice?',
    sendId: 'send-2',
    choice: { model: 'haiku', effort: 'low' },
  } as const;
  const tried = { text: 'Leeks?', sendId: 'send-1', choice: opus };
  drafts.write('7', tried);
  drafts.write('8', { text: 'Rice?\nPie?', parts: [part, { text: 'Pie?' }] });
  drafts.keepMadeChat('9', tried);
  expect(createDrafts().read('7')).toEqual(tried);
  expect(createDrafts().read('8').parts).toEqual([part, { text: 'Pie?' }]);
  expect(createDrafts().textsTriedIn('9')).toEqual([tried]);

  drafts.forgetTriedText('send-1');
  expect(localStorage.getItem('gengar.firstSends')).not.toContain('opus');
});

test.each([
  'opus',
  null,
  {},
  { model: 'opus' },
  { effort: 'high' },
  { model: 'gpt', effort: 'high' },
  { model: 'opus', effort: 'most' },
  { model: ['opus'], effort: 'high' },
])('a choice outside the lists is dropped: %j', (choice) => {
  const tried = { text: 'Leeks?', sendId: 'send-1' };
  localStorage.setItem('gengar.draft.7', JSON.stringify({ ...tried, choice }));
  localStorage.setItem('gengar.firstSends', JSON.stringify([{ ...tried, chatId: '9', choice }]));
  expect(createDrafts().read('7')).toEqual(tried);
  expect(createDrafts().textsTriedIn('9')).toEqual([tried]);
});

test('a choice without the id of a tried text is dropped', () => {
  const stored = { text: 'Leeks?', sendId: 'a b', choice: opus };
  localStorage.setItem('gengar.draft.7', JSON.stringify(stored));
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?' });
});

test('the choice goes with its text into a joined draft and out of it', () => {
  const leeks = { text: 'Leeks?', sendId: 'send-1', choice: opus };
  const both = joinDrafts({ text: 'Rice?' }, leeks);
  expect(both.parts).toEqual([{ text: 'Rice?' }, leeks]);
  expect(joinDrafts(joinDrafts(leeks, { text: 'Rice?' }), leeks).parts).toContainEqual(leeks);
  const three = joinDrafts({ text: 'Pie?', sendId: 'send-3' }, both);
  expect(withoutArrived(three, new Set(['send-3'])).parts).toEqual(both.parts);
});

test('only the refused message loses its choice, also as a part', () => {
  const leeks = { text: 'Leeks?', sendId: 'send-1', choice: opus };
  const rice = { text: 'Rice?', sendId: 'send-2', choice: opus };
  const refused = { text: 'Leeks?', sendId: 'send-1' };
  expect(withoutChoice(leeks, 'send-1')).toEqual(refused);
  expect(withoutChoice(rice, 'send-1')).toEqual(rice);
  const both = { ...joinDrafts(rice, leeks), sendId: 'send-3', choice: opus, chatId: '9' };
  expect(withoutChoice(both, 'send-1')).toEqual({ ...both, parts: [rice, refused] });
  expect(withoutChoice(both, 'send-3')).toEqual({ ...both, choice: undefined });
});

test('two drafts are joined, each as a part', () => {
  const above = { text: 'Rice?', sendId: 'send-2', chatId: '9' };
  const below = { text: 'Leeks?', sendId: 'send-1', chatId: '9' };
  expect(joinDrafts(above, below)).toEqual({
    text: 'Rice?\nLeeks?',
    parts: [
      { text: 'Rice?', sendId: 'send-2' },
      { text: 'Leeks?', sendId: 'send-1' },
    ],
  });
});

test('a text that both drafts hold is joined once', () => {
  const rice = { text: 'Rice?', sendId: 'send-2' };
  const leeks = { text: 'Leeks?', sendId: 'send-1' };
  const both = { ...joinDrafts(rice, leeks), sendId: 'send-3' };
  expect(joinDrafts(both, leeks)).toEqual(both);
  expect(joinDrafts(leeks, both)).toEqual(both);
  expect(joinDrafts(both, both)).toEqual(both);
  // The same words typed again have no id, and the ones that were tried do.
  expect(joinDrafts({ text: 'Leeks?' }, leeks)).toEqual(leeks);
  expect(joinDrafts(leeks, { text: 'Leeks?' })).toEqual(leeks);
  expect(joinDrafts(joinDrafts({ text: 'Pie?' }, leeks), both)).toEqual({
    text: 'Pie?\nRice?\nLeeks?',
    parts: [{ text: 'Pie?' }, both],
  });
});

test('what has arrived goes out of a joined draft', () => {
  const draft = { text: 'Pie?\nRice?\nLeeks?', sendId: 'send-2', chatId: '9', parts };
  expect(withoutArrived(draft, new Set(['other']))).toBe(draft);
  expect(withoutArrived(draft, new Set(['send-2']))).toEqual({ text: '' });
  expect(withoutArrived(draft, new Set(['send-1', 'send-3']))).toEqual({ text: '' });
  expect(withoutArrived(draft, new Set(['send-3']))).toEqual({
    text: 'Pie?',
    sendId: 'send-1',
    chatId: '9',
  });
  expect(withoutArrived(draft, new Set(['send-1']))).toEqual({ ...parts[1], chatId: '9' });
  const three = joinDrafts({ text: 'Soup?', sendId: 'send-4' }, draft);
  expect(withoutArrived(three, new Set(['send-1']))).toEqual({
    text: 'Soup?\nRice?\nLeeks?',
    parts: [{ text: 'Soup?', sendId: 'send-4' }, parts[1]],
  });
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
  drafts.keepMadeChat('9', { text: 'Leeks?', sendId: 'send-1' });
  expect(createDrafts().madeChat('send-1')).toBe('9');
  expect(createDrafts().madeChat('send-2')).toBeUndefined();
});

test('the chat made for a message is known in the page when the storage refuses it', () => {
  const drafts = createDrafts();
  drafts.keepMadeChat('9', { text: 'Leeks?', sendId: 'send-1' });
  const setItem = refuseWrites();
  drafts.keepMadeChat('10', { text: 'Rice?', sendId: 'send-2' });
  expect(drafts.madeChat('send-2')).toBe('10');
  setItem.mockRestore();
  drafts.keepMadeChat('11', { text: 'Pie?', sendId: 'send-3' });
  expect(drafts.madeChat('send-3')).toBe('11');
  expect(createDrafts().madeChat('send-3')).toBe('11');
});

test('the texts tried in the made chat are kept until they are settled', () => {
  const drafts = createDrafts();
  const leeks = { text: 'Leeks?', sendId: 'send-1' };
  const rice = { text: 'Rice?', sendId: 'send-2' };
  drafts.keepMadeChat('9', leeks);
  drafts.keepMadeChat('9', rice);
  drafts.keepMadeChat('9', rice);
  expect(createDrafts().textsTriedIn('9')).toEqual([leeks, rice]);
  expect(createDrafts().textsTriedIn('8')).toEqual([]);

  drafts.forgetTriedText('send-1');
  drafts.forgetTriedText('send-other');
  expect(createDrafts().textsTriedIn('9')).toEqual([rice]);
  expect(localStorage.getItem('gengar.firstSends')).not.toContain('Leeks?');
  // A slower tab may still ask where the message went.
  expect(createDrafts().madeChat('send-1')).toBe('9');

  // Two tabs may each make a chat for another text.
  drafts.keepMadeChat('10', { text: 'Pie?', sendId: 'send-3' });
  expect(createDrafts().textsTriedIn('10')).toEqual([{ text: 'Pie?', sendId: 'send-3' }]);
  expect(createDrafts().textsTriedIn('9')).toEqual([rice]);
});

test('a made chat that is gone leaves nothing behind', () => {
  const drafts = createDrafts();
  drafts.keepMadeChat('9', { text: 'Leeks?', sendId: 'send-1' });
  drafts.keepMadeChat('10', { text: 'Rice?', sendId: 'send-2' });
  drafts.forgetMadeChat('9');
  expect(createDrafts().madeChat('send-1')).toBeUndefined();
  expect(createDrafts().textsTriedIn('9')).toEqual([]);
  expect(createDrafts().madeChat('send-2')).toBe('10');
});

test('only the last 20 first sends are kept', () => {
  const drafts = createDrafts();
  for (let number = 1; number <= 21; number += 1) {
    drafts.keepMadeChat('9', { text: `Question ${number}`, sendId: `send-${number}` });
  }
  expect(drafts.madeChat('send-1')).toBeUndefined();
  expect(drafts.madeChat('send-2')).toBe('9');
  expect(drafts.madeChat('send-21')).toBe('9');
});

test.each([
  'not JSON',
  'null',
  '{}',
  '[null,7]',
  '[{"sendId":"send-1","text":"Leeks?"}]',
  '[{"chatId":"9","text":"Leeks?"}]',
  '[{"chatId":"9","sendId":"a b","text":"Leeks?"}]',
  '[{"chatId":"../9","sendId":"send-1","text":"Leeks?"}]',
  '[{"chatId":"9","sendId":"send-2","text":7}]',
])('first sends that read %j tell nothing', (stored) => {
  localStorage.setItem('gengar.firstSends', stored);
  const drafts = createDrafts();
  expect(drafts.madeChat('send-1')).toBeUndefined();
  expect(drafts.textsTriedIn('9')).toEqual([]);
  drafts.forgetTriedText('send-1');
});

test('a draft that is gone tells something only while the storage was not emptied', () => {
  const drafts = createDrafts();
  drafts.write('7', { text: 'Leeks?' });
  drafts.clear('7');
  expect(drafts.isStorageLost()).toBe(false);
  localStorage.clear();
  expect(drafts.isStorageLost()).toBe(true);
  expect(createDrafts().isStorageLost()).toBe(true);
  drafts.write('7', { text: 'Leeks?' });
  expect(drafts.isStorageLost()).toBe(false);
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('refused', 'SecurityError');
  });
  expect(drafts.isStorageLost()).toBe(true);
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

test('a storage emptied here stays lost when another tab writes a draft again', () => {
  const drafts = createDrafts();
  drafts.write('7', { text: 'Leeks?' });
  createDrafts().write('8', { text: 'Rice?' });
  expect(drafts.isStorageLost()).toBe(false);
  localStorage.clear();
  createDrafts().write('8', { text: 'Rice?' });
  drafts.read('7');
  expect(drafts.isStorageLost()).toBe(true);
});
