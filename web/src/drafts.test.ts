import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  createDrafts,
  joinDrafts,
  messageKey,
  sameMessage,
  withFile,
  withFileAgain,
  withoutArrived,
  withoutChoice,
  withoutFile,
} from './drafts.ts';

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

const list = { id: '1', name: 'list.pdf', mediaType: 'application/pdf', sizeBytes: 700 };
const photo = { id: '2', name: 'photo.jpg', mediaType: 'image/jpeg', sizeBytes: 900 };
const notes = { id: '3', name: 'notes.txt', mediaType: 'text/plain', sizeBytes: 40 };

test('a draft with files is read back', () => {
  const draft = {
    text: 'Leeks?\nRice?',
    sendId: 'send-3',
    files: [photo, list, notes],
    parts: [
      { text: 'Leeks?', sendId: 'send-1', files: [photo, list] },
      { text: 'Rice?', files: [notes] },
    ],
  };
  createDrafts().write('7', draft);
  expect(createDrafts().read('7')).toEqual(draft);
});

test('files alone are a draft', () => {
  createDrafts().write('7', { text: '', files: [photo] });
  expect(createDrafts().read('7')).toEqual({ text: '', files: [photo] });
});

test.each([
  ['an id that is a number', { id: 1 }],
  ['an empty id', { id: '' }],
  ['an id with a letter', { id: '1a' }],
  ['an id of 19 digits', { id: '1234567890123456789' }],
  ['an empty name', { name: '' }],
  ['a name of 256 characters', { name: 'a'.repeat(256) }],
  ['a line break in the name', { name: 'list\n.pdf' }],
  ['a delete character in the name', { name: 'list\u007f.pdf' }],
  ['a missing name', { name: undefined }],
  ['a missing type', { mediaType: undefined }],
  ['a size that is text', { sizeBytes: '700' }],
  ['a size that is missing', { sizeBytes: undefined }],
])('a file that cannot be sent is dropped: %s', (_, wrong) => {
  const files = [{ ...list, ...wrong }, photo];
  const parts = [{ text: 'Leeks?', sendId: 'send-1', files }, { text: 'Rice?' }];
  const joined = { text: 'Leeks?\nRice?', files, parts };
  localStorage.setItem('gengar.draft.7', JSON.stringify(joined));
  expect(createDrafts().read('7')).toEqual({
    text: 'Leeks?\nRice?',
    files: [photo],
    parts: [{ text: 'Leeks?', sendId: 'send-1', files: [photo] }, { text: 'Rice?' }],
  });
});

test('a file that cannot be sent is dropped: a size without an end', () => {
  const stored = JSON.stringify({ text: 'Leeks?', files: [list] }).replace('700', '1e999');
  localStorage.setItem('gengar.draft.7', stored);
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?' });
});

test('the longest name and id the server takes are read back', () => {
  const file = { ...list, id: '123456789012345678', name: '🥬'.repeat(255) };
  createDrafts().write('7', { text: '', files: [file] });
  expect(createDrafts().read('7').files).toEqual([file]);
});

test.each([[7], [null], [{}], [[null, 7]]])('stored files that read %j are none', (files) => {
  localStorage.setItem('gengar.draft.7', JSON.stringify({ text: 'Leeks?', files }));
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?' });
});

test('a file stored twice is read once', () => {
  const stored = { text: 'Leeks?', files: [photo, list, photo] };
  localStorage.setItem('gengar.draft.7', JSON.stringify(stored));
  expect(createDrafts().read('7').files).toEqual([photo, list]);
});

test('parts that do not make up the files are left out', () => {
  const stored = {
    text: 'Pie?\nRice?',
    files: [photo],
    parts: [{ text: 'Pie?' }, { text: 'Rice?', files: [list] }],
  };
  localStorage.setItem('gengar.draft.7', JSON.stringify(stored));
  expect(createDrafts().read('7')).toEqual({ text: 'Pie?\nRice?', files: [photo] });
});

test('the same message', () => {
  const message = { text: 'Leeks?', files: [list, photo] };
  const same = { text: 'Leeks?', sendId: 'send-1', choice: opus, files: [photo, list] };
  expect(sameMessage(message, same)).toBe(true);
  expect(messageKey(message)).toBe(messageKey(same));
  expect(sameMessage({ text: 'Leeks?' }, { text: 'Leeks?', files: [] })).toBe(true);

  const others = [
    { text: 'Rice?', files: [list, photo] },
    { text: 'Leeks?', files: [list, photo, notes] },
    { text: 'Leeks?', files: [list] },
    { text: 'Leeks?', files: [list, notes] },
    { text: 'Leeks?' },
  ];
  for (const other of others) {
    expect(sameMessage(message, other)).toBe(false);
    expect(messageKey(message)).not.toBe(messageKey(other));
  }
});

test('two messages of files alone', () => {
  expect(sameMessage({ text: '', files: [list] }, { text: '', files: [photo] })).toBe(false);
  expect(sameMessage({ text: '', files: [list] }, { text: '', files: [list] })).toBe(true);
  // One id of two digits is not two ids of one.
  const twelve = { ...list, id: '12' };
  expect(sameMessage({ text: '', files: [list, photo] }, { text: '', files: [twelve] })).toBe(
    false,
  );
});

test("joined drafts keep both drafts' files", () => {
  const leeks = { text: 'Leeks?', sendId: 'send-1', files: [photo, list] };
  const rice = { text: 'Rice?', files: [notes] };
  expect(joinDrafts(leeks, rice)).toEqual({
    text: 'Leeks?\nRice?',
    files: [photo, list, notes],
    parts: [leeks, rice],
  });
  // The same words with other files are another message.
  const leeksWithNotes = { text: 'Leeks?', files: [notes] };
  expect(joinDrafts(leeks, leeksWithNotes).parts).toEqual([leeks, leeksWithNotes]);

  const both = { ...joinDrafts(leeks, rice), sendId: 'send-2' };
  expect(joinDrafts({ text: 'Pie?' }, both).parts).toEqual([{ text: 'Pie?' }, both]);
});

test('a file both hold stands once', () => {
  const joined = joinDrafts(
    { text: 'Leeks?', files: [list, photo] },
    { text: 'Rice?', files: [photo, notes] },
  );
  expect(joined.files).toEqual([list, photo, notes]);

  const leeks = { text: 'Leeks?', sendId: 'send-1', files: [list, photo] };
  const again = { text: 'Leeks?', files: [photo, list] };
  expect(joinDrafts(leeks, again)).toEqual(leeks);
  expect(joinDrafts(again, leeks)).toEqual(leeks);
  expect(joinDrafts(leeks, { text: '', files: [photo] })).toEqual(leeks);
  expect(joinDrafts({ text: '', files: [photo] }, leeks)).toEqual(leeks);
});

test('files alone that were tried stay known beside words with the same file', () => {
  const tried = { text: '', sendId: 'send-1', files: [photo] };
  const leeks = { text: 'Leeks?', files: [photo] };
  const joined = joinDrafts(tried, leeks);
  expect(joined).toEqual({ text: 'Leeks?', files: [photo], parts: [tried, leeks] });
  expect(withoutArrived(joined, new Set(['send-1']))).toEqual({ text: 'Leeks?' });
});

test('words inside the other draft keep their files', () => {
  const both = { text: 'Rice?\nLeeks?', files: [list] };
  const leeks = { text: 'Leeks?', files: [photo] };
  const joined = joinDrafts(both, leeks);
  expect(joined.files).toEqual([list, photo]);
  expect(joined.parts).toEqual([both, leeks]);
  expect(joinDrafts(leeks, both).parts).toEqual([leeks, both]);
  expect(joinDrafts(both, { text: 'Leeks?', files: [list] })).toEqual(both);
});

test('files alone add no line', () => {
  const words = { text: 'Leeks?' };
  const files = { text: '', files: [photo] };
  const joined = { text: 'Leeks?', files: [photo] };
  expect(joinDrafts(words, files)).toEqual({ ...joined, parts: [words, files] });
  expect(joinDrafts(files, words)).toEqual({ ...joined, parts: [files, words] });
  expect(joinDrafts({ text: '' }, files)).toEqual(files);
  expect(joinDrafts(files, { text: '' })).toEqual(files);
});

test('an arrived part takes its files along', () => {
  const leeks = { text: 'Leeks?', sendId: 'send-1', files: [photo] };
  const rice = { text: 'Rice?', sendId: 'send-2', files: [list] };
  const draft = { ...joinDrafts(leeks, rice), chatId: '9' };
  expect(withoutArrived(draft, new Set(['send-1']))).toEqual({ ...rice, chatId: '9' });
  expect(withoutArrived(draft, new Set(['send-1', 'send-2']))).toEqual({ text: '' });
  expect(withoutArrived({ ...draft, sendId: 'send-3' }, new Set(['send-3']))).toEqual({
    text: '',
  });
});

test('a file that arrived with one part goes out of the others', () => {
  const leeks = { text: 'Leeks?', sendId: 'send-1', files: [photo] };
  const rice = { text: 'Rice?', sendId: 'send-2', choice: opus, files: [photo, list] };
  const pie = { text: 'Pie?', sendId: 'send-3', files: [notes] };
  const left = withoutArrived(joinDrafts(joinDrafts(leeks, rice), pie), new Set(['send-1']));
  // With the file gone, the second is no longer the message that was tried.
  const riceLeft = { text: 'Rice?', files: [list] };
  expect(left).toEqual({ text: 'Rice?\nPie?', files: [list, notes], parts: [riceLeft, pie] });
});

test('a part of files alone stays when the other arrived', () => {
  const leeks = { text: 'Leeks?', sendId: 'send-1' };
  const files = { text: '', files: [photo] };
  const draft = { ...joinDrafts(leeks, files), chatId: '9' };
  expect(withoutArrived(draft, new Set(['send-1']))).toEqual({ ...files, chatId: '9' });
});

test('a file added makes a new message', () => {
  expect(withFile({ text: '' }, photo)).toEqual({ text: '', files: [photo] });
  const leeks = { text: 'Leeks?', files: [photo], chatId: '9' };
  const added = { text: 'Leeks?', files: [photo, list], chatId: '9' };
  expect(withFile(leeks, list)).toEqual(added);
  expect(withFile(added, list)).toEqual(added);

  const changed = withFile({ text: 'Leeks?', sendId: 'send-1', choice: opus }, photo);
  expect(changed.sendId).toBeUndefined();
  expect(changed.choice).toBeUndefined();
});

test('a file added to a tried message is a part of its own', () => {
  const tried = { text: 'Leeks?', sendId: 'send-1', choice: opus, files: [photo] };
  const once = withFile({ ...tried, chatId: '9' }, list);
  expect(once).toEqual({
    text: 'Leeks?',
    files: [photo, list],
    parts: [tried, { text: '', files: [list] }],
    chatId: '9',
  });
  expect(withFile(once, notes)).toEqual({
    text: 'Leeks?',
    files: [photo, list, notes],
    parts: [tried, { text: '', files: [list] }, { text: '', files: [notes] }],
    chatId: '9',
  });
  expect(withFile(tried, photo)).toEqual(tried);
});

test('the tried message arrives and the added file stays', () => {
  const tried = { text: 'Leeks?', sendId: 'send-1', choice: opus, files: [photo] };
  const drafts = createDrafts();
  drafts.write('7', withFile(tried, list));
  const left = withoutArrived(createDrafts().read('7'), new Set(['send-1']));
  expect(left).toEqual({ text: '', files: [list] });
});

test('a file removed makes a new message', () => {
  const tried = {
    text: 'Leeks?',
    sendId: 'send-1',
    choice: opus,
    files: [photo, list],
    chatId: '9',
  };
  const left = { text: 'Leeks?', files: [list], chatId: '9' };
  expect(withoutFile(tried, '2')).toEqual(left);
  expect(withoutFile(left, '1')).toEqual({ text: 'Leeks?', chatId: '9' });
  expect(withoutFile({ text: '', files: [list] }, '1')).toEqual({ text: '' });
  expect(withoutFile(tried, '3')).toBe(tried);
});

test('a file removed from a part', () => {
  const leeks = { text: 'Leeks?', sendId: 'send-1', choice: opus, files: [photo] };
  const rice = { text: 'Rice?', sendId: 'send-2', choice: opus, files: [list, notes] };
  const joined = joinDrafts(leeks, rice);
  const draft = { ...joined, sendId: 'send-3', choice: opus, chatId: '9' };
  expect(withoutFile(draft, '1')).toEqual({
    text: 'Leeks?\nRice?',
    files: [photo, notes],
    parts: [leeks, { text: 'Rice?', files: [notes] }],
    chatId: '9',
  });

  // The parts of a joined text that was tried become parts of the draft again.
  const pie = { text: 'Pie?' };
  const inner = joinDrafts(pie, { ...joined, sendId: 'send-3', choice: opus });
  expect(withoutFile(inner, '1').parts).toEqual([pie, leeks, { text: 'Rice?', files: [notes] }]);
});

test('a file added to a tried message and removed leaves the tried message', () => {
  const tried = { text: 'Leeks?', sendId: 'send-1', choice: opus, files: [photo], chatId: '9' };
  expect(withoutFile(withFile(tried, list), '1')).toEqual(tried);
});

test('a file uploaded again keeps the message', () => {
  const again = { ...photo, id: '8' };
  const leeks = { text: 'Leeks?', sendId: 'send-1', choice: opus, files: [list, photo, notes] };
  const leeksAgain = { ...leeks, files: [list, again, notes] };
  expect(withFileAgain({ ...leeks, chatId: '9' }, '2', again)).toEqual({
    ...leeksAgain,
    chatId: '9',
  });

  const rice = { text: 'Rice?' };
  const joined = { ...joinDrafts(leeks, rice), sendId: 'send-2', choice: opus };
  expect(withFileAgain(joined, '2', again)).toEqual({
    ...joined,
    files: [list, again, notes],
    parts: [leeksAgain, rice],
  });
  expect(withFileAgain(rice, '2', again)).toEqual(rice);
});

test('what was tried in a made chat keeps its files', () => {
  const drafts = createDrafts();
  const leeks = { text: 'Leeks?', sendId: 'send-1', files: [photo] };
  const files = { text: '', sendId: 'send-2', files: [list] };
  drafts.keepMadeChat('9', leeks);
  drafts.keepMadeChat('9', files);
  expect(createDrafts().textsTriedIn('9')).toEqual([leeks, files]);

  drafts.forgetTriedText('send-1');
  expect(createDrafts().textsTriedIn('9')).toEqual([files]);
  expect(localStorage.getItem('gengar.firstSends')).not.toContain('photo.jpg');
  drafts.forgetTriedText('send-2');
  expect(createDrafts().textsTriedIn('9')).toEqual([]);
  expect(localStorage.getItem('gengar.firstSends')).not.toContain('list.pdf');
});

test('another tab adds a file', () => {
  const drafts = createDrafts();
  const listener = { onChanged: vi.fn(), onAllCleared: vi.fn() };
  const letGo = drafts.follow('7', listener);
  const setItem = refuseWrites();
  const refused = { text: 'Leeks?', sendId: 'send-1', files: [photo] };
  drafts.write('7', refused);
  const before = { text: 'Leeks?' };
  const now = { text: 'Leeks?', files: [list] };
  tellChange('gengar.draft.7', JSON.stringify(before), JSON.stringify(now));
  expect(listener.onChanged).toHaveBeenLastCalledWith(before, now);
  // The refused draft has another file, so it is not the one the other tab changed.
  expect(drafts.read('7')).toEqual(refused);
  tellChange('gengar.draft.7', JSON.stringify({ text: 'Leeks?', files: [photo] }), null);
  expect(drafts.read('7')).toEqual({ text: '' });
  setItem.mockRestore();
  letGo();
});

// A message put back in the box on purpose

const eight = { id: '8', name: 'list.txt', mediaType: 'text/plain', sizeBytes: 5 };
const nine = { ...eight, id: '9' };

test('the message that a draft was put back from outlasts a reload, also in a part', () => {
  const putBack = { text: 'Leeks?', files: [eight], putBackFrom: 'send-1' };
  createDrafts().write('7', putBack);
  expect(createDrafts().read('7')).toEqual(putBack);
  const joined = joinDrafts({ text: 'Rice?' }, putBack);
  expect(joined.parts).toEqual([{ text: 'Rice?' }, putBack]);
  createDrafts().write('7', joined);
  expect(createDrafts().read('7')).toEqual(joined);
});

test.each([7, null, '', 'a b', ['send-1'], 'a'.repeat(65)])(
  'a stored id of the message put back that reads %j is dropped',
  (putBackFrom) => {
    localStorage.setItem('gengar.draft.7', JSON.stringify({ text: 'Leeks?', putBackFrom }));
    expect(createDrafts().read('7')).toEqual({ text: 'Leeks?' });
  },
);

test('a draft put back stays so when its files change', () => {
  const putBack = { text: 'Leeks?', putBackFrom: 'send-1' };
  const withOne = withFile(putBack, eight);
  expect(withOne).toEqual({ ...putBack, files: [eight] });
  expect(withFileAgain(withOne, '8', nine)).toEqual({ ...putBack, files: [nine] });
  expect(withoutFile(withOne, '8')).toEqual(putBack);
});
