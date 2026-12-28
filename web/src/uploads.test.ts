import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApi } from './api.ts';
import { createDrafts } from './drafts.ts';
import type { Prepared } from './picture.ts';
import type { Answer, SentFile } from './types.ts';
import { createUploads, type Uploads } from './uploads.ts';

const STORED_NAME = 'gengar.filesNotThere.';
const DID_NOT_ARRIVE = 'Did not arrive. Choose it again.';
const NO_LONGER_THERE = 'No longer on the server. Choose it again.';

type UploadAnswer = Answer<Omit<SentFile, 'name'>>;
type FakeUpload = {
  bytes: Blob;
  progress(percent: number): void;
  answer(answer: UploadAnswer): Promise<void>;
  isOver: boolean;
};

const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});

afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function refused(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

function there(id: string): UploadAnswer {
  return { ok: true, value: { id, mediaType: 'text/plain', sizeBytes: 5 } };
}

function sentFile(id: string, name: string): SentFile {
  return { id, name, mediaType: 'text/plain', sizeBytes: 5 };
}

function textFile(name: string) {
  return new File([`the words of ${name}`], name);
}

/** Lets everything run that waits for nothing but promises. */
function settle() {
  return vi.advanceTimersByTimeAsync(0);
}

/** A page of its own over the browser's storage. */
function openPage() {
  const sent: FakeUpload[] = [];
  const api = {
    uploadFile: vi.fn((bytes: Blob, progress: (percent: number) => void) => {
      const { promise, resolve } = Promise.withResolvers<UploadAnswer>();
      const upload: FakeUpload = {
        bytes,
        progress,
        isOver: false,
        answer(answer) {
          upload.isOver = true;
          resolve(answer);
          return settle().then(() => undefined);
        },
      };
      sent.push(upload);
      function end() {
        upload.isOver = true;
        resolve(noConnection);
      }
      return { answer: promise, end };
    }),
    readFile: vi.fn(async (_fileId: string): Promise<Answer<Blob>> => noConnection),
  };
  const prepare = vi.fn(
    async (file: File): Promise<Prepared> => ({ ok: true, bytes: file, name: file.name }),
  );
  const onLoginEnded = vi.fn();
  const drafts = createDrafts();
  const uploads = createUploads({ api, drafts, prepare, onLoginEnded });

  async function add(chatKey: string, ...names: string[]) {
    uploads.add(chatKey, names.map(textFile), 5);
    await settle();
  }

  function last(): FakeUpload {
    const upload = sent.at(-1);
    if (!upload) throw new Error('Nothing was uploaded');
    return upload;
  }

  return { api, prepare, onLoginEnded, drafts, uploads, sent, last, add };
}

function states(uploads: Uploads, chatKey = '7') {
  return uploads.rows(chatKey).map(({ name, state }) => `${name} ${state}`);
}

function keyOfRow(uploads: Uploads, name: string, chatKey = '7') {
  const row = uploads.rows(chatKey).find((each) => each.name === name);
  if (!row) throw new Error(`No row for ${name}`);
  return row.key;
}

function storedKeys(): string[] {
  const names = Object.keys(localStorage).filter((name) => name.startsWith(STORED_NAME));
  return names.map((name) => name.slice(STORED_NAME.length));
}

function storedNames(): string[] {
  const entries = storedKeys().map((key) => {
    return JSON.parse(localStorage.getItem(STORED_NAME + key) ?? '');
  });
  return entries.map(({ chatKey, name }) => `${chatKey} ${name}`).sort();
}

function draftIds(chatKey = '7') {
  const { files = [] } = createDrafts().read(chatKey);
  return files.map(({ id }) => id);
}

// One after another

test('a row says from the start that it is a picture', async () => {
  const { uploads, prepare } = openPage();
  prepare.mockReturnValue(Promise.withResolvers<Prepared>().promise);
  uploads.add('7', [new File(['a'], 'a.jpg', { type: 'image/jpeg' }), textFile('b.txt')], 5);
  uploads.addAgain('8', [{ ...sentFile('1', 'c.png'), mediaType: 'image/png' }], false);
  await settle();
  expect(uploads.rows('7').map(({ isPicture }) => isPicture)).toEqual([true, undefined]);
  expect(uploads.rows('8').map(({ isPicture }) => isPicture)).toEqual([true]);
});

test('two files go one after another', async () => {
  const { uploads, prepare, sent, last, add } = openPage();
  await add('7', 'a.txt', 'b.txt');
  expect(states(uploads)).toEqual(['a.txt on-its-way', 'b.txt getting-ready']);
  expect(prepare).toHaveBeenCalledOnce();
  expect(sent).toHaveLength(1);

  last().progress(100);
  await settle();
  expect(sent).toHaveLength(1);
  await last().answer(there('1'));
  expect(states(uploads)).toEqual(['b.txt on-its-way']);
  expect(await last().bytes.text()).toBe('the words of b.txt');
  await last().answer(there('2'));
  expect(draftIds()).toEqual(['1', '2']);
  expect(sent).toHaveLength(2);

  await add('7', 'c.txt');
  expect(sent).toHaveLength(3);
});

test('a file added during an upload waits for it, in another chat too', async () => {
  const { uploads, sent, last, add } = openPage();
  await add('7', 'a.txt');
  await add('8', 'b.txt');
  expect(sent).toHaveLength(1);
  expect(states(uploads, '8')).toEqual(['b.txt getting-ready']);
  await last().answer(there('1'));
  expect(sent).toHaveLength(2);
});

test('a photo removed while it is drawn again holds the next one back until it is done', async () => {
  const { uploads, prepare, sent, add } = openPage();
  const { promise, resolve } = Promise.withResolvers<Prepared>();
  prepare.mockReturnValueOnce(promise);
  await add('7', 'a.jpg', 'b.jpg');
  uploads.remove('7', keyOfRow(uploads, 'a.jpg'));
  await settle();
  expect(prepare).toHaveBeenCalledOnce();

  resolve({ ok: true, bytes: new Blob(['a']), name: 'a.jpg' });
  await settle();
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(sent).toHaveLength(1);
  expect(states(uploads)).toEqual(['b.jpg on-its-way']);
});

test('the states of one upload', async () => {
  const { uploads, prepare, last } = openPage();
  const { promise, resolve } = Promise.withResolvers<Prepared>();
  prepare.mockReturnValueOnce(promise);
  uploads.add('7', [new File(['heic'], 'leek\n.heic')], 5);
  const [first] = uploads.rows('7');
  const key = first?.key;
  expect(first).toEqual({
    key,
    name: 'leek.heic',
    state: 'getting-ready',
    canTryAgain: false,
    isNews: true,
  });

  const drawing = document.createElement('canvas');
  resolve({ ok: true, bytes: new Blob(['jpeg']), name: 'leek.jpg', drawing });
  await settle();
  const common = { key, name: 'leek.jpg', drawing, canTryAgain: false, isNews: true };
  expect(uploads.rows('7')).toEqual([{ ...common, state: 'on-its-way' }]);
  last().progress(1);
  expect(uploads.rows('7')).toEqual([{ ...common, state: 'on-its-way', percent: 1 }]);
  last().progress(99);
  expect(uploads.rows('7')).toEqual([{ ...common, state: 'on-its-way', percent: 99 }]);
  last().progress(100);
  expect(uploads.rows('7')).toEqual([{ ...common, state: 'being-checked' }]);

  await last().answer({ ok: true, value: { id: '5', mediaType: 'image/jpeg', sizeBytes: 4 } });
  expect(uploads.rows('7')).toEqual([]);
  const file = { id: '5', name: 'leek.jpg', mediaType: 'image/jpeg', sizeBytes: 4 };
  expect(createDrafts().read('7').files).toEqual([file]);
  expect(uploads.drawingOf('5')).toBe(drawing);
  expect(uploads.keyOf('5')).toBe(key);
});

test('a file that is there is in the draft', async () => {
  const { uploads, drafts, last, add } = openPage();
  drafts.write('7', { text: 'Leeks?', files: [sentFile('1', 'old.txt')] });
  await add('7', 'a.txt');
  const heard = vi.fn(() => ({ ids: draftIds(), rows: states(uploads), names: storedNames() }));
  uploads.follow('7', heard);
  await last().answer(there('2'));
  // Whoever hears of it finds all of it done.
  expect(heard).toHaveReturnedWith({ ids: ['1', '2'], rows: [], names: [] });
  expect(heard).toHaveBeenCalledOnce();
  expect(createDrafts().read('7')).toEqual({
    text: 'Leeks?',
    files: [sentFile('1', 'old.txt'), sentFile('2', 'a.txt')],
  });
});

test('a file that lands beside a tried message is a part of its own', async () => {
  const { drafts, last, add } = openPage();
  await add('7', 'a.txt');
  drafts.write('7', { text: 'Leeks?', sendId: 'send-1' });
  await last().answer(there('2'));
  expect(createDrafts().read('7').parts).toEqual([
    { text: 'Leeks?', sendId: 'send-1' },
    { text: '', files: [sentFile('2', 'a.txt')] },
  ]);
});

test('another page no longer finds the name when it hears of the changed draft', async () => {
  const { drafts, last, add } = openPage();
  await add('7', 'a.txt');
  const write = vi.spyOn(drafts, 'write').mockImplementation(() => {
    expect(storedNames()).toEqual([]);
  });
  await last().answer(there('1'));
  expect(write).toHaveBeenCalledOnce();
});

test('tried again, it goes last', async () => {
  const { uploads, prepare, sent, last, add } = openPage();
  await add('7', 'a.txt', 'b.txt', 'c.txt');
  await last().answer(noConnection);
  uploads.tryAgain('7', keyOfRow(uploads, 'a.txt'));
  expect(states(uploads)).toEqual([
    'a.txt getting-ready',
    'b.txt on-its-way',
    'c.txt getting-ready',
  ]);
  await last().answer(there('1'));
  await last().answer(there('2'));
  expect(states(uploads)).toEqual(['a.txt on-its-way']);
  expect(uploads.rows('7')[0]).not.toHaveProperty('sentence', expect.anything());
  await last().answer(there('3'));
  expect(
    createDrafts()
      .read('7')
      .files?.map(({ name }) => name),
  ).toEqual(['b.txt', 'c.txt', 'a.txt']);
  // It was prepared once, and the same bytes went again.
  expect(prepare).toHaveBeenCalledTimes(3);
  expect(sent[3]?.bytes).toBe(sent[0]?.bytes);
});

// Failures

test("a refused file says the server's sentence", async () => {
  const { uploads, last, add } = openPage();
  await add('7', 'a.txt', 'b.txt');
  last().progress(40);
  await last().answer(refused(415, 'Only pictures can be sent'));
  expect(uploads.rows('7')[0]).toEqual({
    key: keyOfRow(uploads, 'a.txt'),
    name: 'a.txt',
    state: 'failed',
    sentence: 'Only pictures can be sent.',
    canTryAgain: false,
    isNews: true,
  });
  expect(states(uploads)[1]).toBe('b.txt on-its-way');
  expect(draftIds()).toEqual([]);

  uploads.tryAgain('7', keyOfRow(uploads, 'a.txt'));
  expect(states(uploads)[0]).toBe('a.txt failed');
});

test.each([
  { status: 499, canTryAgain: false },
  { status: 500, canTryAgain: true },
  { status: 503, canTryAgain: true },
])('a 500 can be tried again: $status', async ({ status, canTryAgain }) => {
  const { uploads, last, add } = openPage();
  await add('7', 'a.txt');
  await last().answer(refused(status, 'The file could not be stored'));
  expect(uploads.rows('7')).toMatchObject([
    { state: 'failed', sentence: 'The file could not be stored.', canTryAgain },
  ]);
});

test('no answer', async () => {
  const { uploads, sent, last, add } = openPage();
  await add('7', 'a.txt');
  await last().answer(noConnection);
  expect(uploads.rows('7')).toMatchObject([
    { state: 'failed', sentence: 'No answer from the server.', canTryAgain: true, isNews: true },
  ]);
  // Nothing goes again by itself.
  await vi.advanceTimersByTimeAsync(600_000);
  expect(sent).toHaveLength(1);

  // Two presses are one try.
  const key = keyOfRow(uploads, 'a.txt');
  uploads.tryAgain('7', key);
  expect(uploads.rows('7')).toMatchObject([{ canTryAgain: false }]);
  uploads.tryAgain('7', key);
  await settle();
  await last().answer(there('1'));
  expect(sent).toHaveLength(2);
  expect(draftIds()).toEqual(['1']);
});

test('a picture that cannot be read is not uploaded', async () => {
  const { uploads, prepare, sent, add } = openPage();
  prepare.mockResolvedValueOnce({ ok: false, sentence: 'This picture cannot be read.' });
  await add('7', 'a.jpg', 'b.txt');
  expect(uploads.rows('7')[0]).toMatchObject({
    state: 'failed',
    sentence: 'This picture cannot be read.',
    canTryAgain: false,
  });
  expect(sent).toHaveLength(1);
  expect(states(uploads)[1]).toBe('b.txt on-its-way');
});

test('a file whose preparing breaks off holds nothing back', async () => {
  const { uploads, prepare, last, add } = openPage();
  prepare.mockRejectedValueOnce(new Error('no canvas'));
  await add('7', 'a.jpg');
  await add('8', 'b.txt');
  expect(uploads.rows('7')).toMatchObject([
    { state: 'failed', sentence: 'This file cannot be read.', canTryAgain: false },
  ]);
  await last().answer(there('1'));
  expect(draftIds('8')).toEqual(['1']);
});

test('without another way given, files are prepared as the page does it', async () => {
  const { api, drafts } = openPage();
  const uploads = createUploads({ api, drafts, onLoginEnded: () => {} });
  uploads.add('7', [new File([], 'a.txt')], 5);
  await settle();
  expect(uploads.rows('7')).toMatchObject([{ sentence: 'An empty file cannot be sent.' }]);
  expect(api.uploadFile).not.toHaveBeenCalled();
});

// Adding, removing and what is kept

test.each([
  { room: 5, added: 3, notAdded: 0 },
  { room: 2, added: 2, notAdded: 1 },
  { room: 0, added: 0, notAdded: 3 },
  // More than five stand in the box after two drafts were joined.
  { room: -2, added: 0, notAdded: 3 },
])('only as many as there is room for: $room', async ({ room, added, notAdded }) => {
  const { uploads, last } = openPage();
  const files = ['a.txt', 'b.txt', 'c.txt'].map(textFile);
  expect(uploads.add('7', files, room)).toEqual({ added, notAdded });
  const names = uploads.rows('7').map(({ name }) => name);
  expect(names).toEqual(['a.txt', 'b.txt', 'c.txt'].slice(0, added));
  expect(storedNames()).toHaveLength(added);
  await settle();
  for (let id = 1; id <= added; id += 1) await last().answer(there(`${id}`));
});

test('a file that is there leaves the rows', async () => {
  const { uploads, last, add } = openPage();
  await add('7', 'a.txt', 'b.txt');
  await last().answer(there('1'));
  expect(states(uploads)).toEqual(['b.txt on-its-way']);
});

test('the rows are the same array until one changes', async () => {
  const { uploads, last, add } = openPage();
  await add('7', 'a.txt', 'b.txt');
  await add('8', 'c.txt');
  const before = uploads.rows('7');
  const other = uploads.rows('8');
  const none = uploads.rows('9');
  uploads.look('7');
  uploads.moveNewTo('7');
  uploads.endFor('9');
  expect(uploads.rows('7')).toBe(before);
  expect(uploads.rows('9')).toBe(none);

  last().progress(40);
  const after = uploads.rows('7');
  expect(after).not.toBe(before);
  expect(after[0]).not.toBe(before[0]);
  expect(after[1]).toBe(before[1]);
  expect(uploads.rows('8')).toBe(other);
});

test('only those who follow the chat hear of it, until they let go', async () => {
  const { uploads, last, add } = openPage();
  await add('7', 'a.txt');
  const heard = vi.fn();
  const heardElsewhere = vi.fn();
  const letGo = uploads.follow('7', heard);
  uploads.follow('8', heardElsewhere);
  last().progress(40);
  expect(heard).toHaveBeenCalledOnce();
  letGo();
  last().progress(50);
  expect(heard).toHaveBeenCalledOnce();
  expect(heardElsewhere).not.toHaveBeenCalled();
});

test('removing ends the upload', async () => {
  const { uploads, prepare, sent, last, add } = openPage();
  await add('7', 'a.txt', 'b.txt', 'c.txt');
  const heard = vi.fn();
  uploads.follow('7', heard);
  uploads.remove('7', keyOfRow(uploads, 'c.txt'));
  uploads.remove('7', keyOfRow(uploads, 'a.txt'));
  expect(heard).toHaveBeenCalledTimes(2);
  expect(sent[0]?.isOver).toBe(true);
  expect(states(uploads)).toEqual(['b.txt getting-ready']);
  expect(storedNames()).toEqual(['7 b.txt']);

  await settle();
  // Twice more: the next file was prepared and is on its way.
  expect(heard).toHaveBeenCalledTimes(4);
  heard.mockClear();
  sent[0]?.progress(60);
  expect(heard).not.toHaveBeenCalled();
  expect(states(uploads)).toEqual(['b.txt on-its-way']);
  await last().answer(there('2'));
  expect(sent).toHaveLength(2);
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(draftIds()).toEqual(['2']);
  uploads.remove('7', 'no such key');
});

test('a file removed as its answer comes stays out of the draft', async () => {
  const { uploads, last, add } = openPage();
  await add('7', 'a.txt');
  const answered = last().answer(there('1'));
  uploads.remove('7', keyOfRow(uploads, 'a.txt'));
  await answered;
  expect(draftIds()).toEqual([]);
  expect(uploads.rows('7')).toEqual([]);
});

test('forgotten bytes are gone', async () => {
  const { api, uploads, prepare, last } = openPage();
  const drawing = document.createElement('canvas');
  prepare.mockResolvedValueOnce({ ok: true, bytes: new Blob(['a']), name: 'a.jpg', drawing });
  uploads.add('7', [textFile('a.jpg')], 5);
  await settle();
  await last().answer(there('1'));
  uploads.forget('1');
  uploads.addAgain('8', [sentFile('1', 'a.jpg')], false);
  await settle();
  expect(api.readFile).toHaveBeenCalledExactlyOnceWith('1');
  // The sent message still shows it.
  expect(uploads.drawingOf('1')).toBe(drawing);
  expect(uploads.keyOf('1')).toBe('1');
});

// The names beside the drafts

const arrivedNever = { state: 'failed', sentence: DID_NOT_ARRIVE, canTryAgain: false };

test('a reload while a file was on its way', async () => {
  const before = openPage();
  await before.add('7', 'a.txt', 'b.txt', 'c.txt');
  await before.last().answer(there('1'));
  await before.last().answer(refused(415, 'Only pictures can be sent'));
  expect(storedNames()).toEqual(['7 b.txt', '7 c.txt']);

  const { uploads, sent } = openPage();
  await settle();
  expect(uploads.rows('7')).toEqual([
    { ...arrivedNever, key: keyOfRow(before.uploads, 'b.txt'), name: 'b.txt', isNews: false },
    { ...arrivedNever, key: keyOfRow(before.uploads, 'c.txt'), name: 'c.txt', isNews: false },
  ]);
  expect(uploads.rows('8')).toEqual([]);
  expect(sent).toEqual([]);

  uploads.remove('7', keyOfRow(uploads, 'b.txt'));
  expect(states(openPage().uploads)).toEqual(['c.txt failed']);
});

test('the tab was closed while a file was on its way', async () => {
  await openPage().add('new', 'a.txt');
  sessionStorage.clear();
  const { uploads } = openPage();
  expect(uploads.rows('new')).toMatchObject([{ ...arrivedNever, name: 'a.txt', isNews: false }]);
});

test("a tab opened during another tab's upload", async () => {
  const first = openPage();
  const early = openPage();
  await first.add('7', 'a.txt');
  const late = openPage();
  expect(states(late.uploads)).toEqual(['a.txt failed']);
  // A tab that was open before learns of it when it looks.
  expect(states(early.uploads)).toEqual([]);
  const heard = vi.fn();
  early.uploads.follow('7', heard);
  early.uploads.look('8');
  expect(heard).not.toHaveBeenCalled();
  early.uploads.look('7');
  expect(heard).toHaveBeenCalledOnce();
  expect(early.uploads.rows('7')).toMatchObject([{ ...arrivedNever, isNews: false }]);
  // The tab that uploads it knows better.
  first.uploads.look('7');
  expect(states(first.uploads)).toEqual(['a.txt on-its-way']);
});

test('the row goes once the file is there', async () => {
  const first = openPage();
  await first.add('7', 'a.txt', 'b.txt');
  await first.add('8', 'c.txt');
  const second = openPage();
  await first.last().answer(there('1'));
  second.uploads.look('7');
  expect(states(second.uploads)).toEqual(['b.txt failed']);
  expect(states(second.uploads, '8')).toEqual(['c.txt failed']);

  // One that goes and one that comes are told together.
  await first.last().answer(there('2'));
  await first.add('7', 'd.txt');
  const heard = vi.fn(() => states(second.uploads));
  second.uploads.follow('7', heard);
  second.uploads.look('7');
  expect(heard).toHaveBeenCalledOnce();
  expect(heard).toHaveReturnedWith(['d.txt failed']);
});

test.each([
  'not JSON',
  'null',
  '7',
  '{"chatKey":"7","chosenAt":1}',
  '{"chatKey":"7","name":"a.txt"}',
  '{"chatKey":"7","name":"","chosenAt":1}',
  '{"chatKey":"7","name":"a\\nb","chosenAt":1}',
])('a name another program stored is no row, and hides no other: %s', (stored) => {
  localStorage.setItem(`${STORED_NAME}a`, stored);
  localStorage.setItem(`${STORED_NAME}b`, '{"chatKey":"7","name":"b.txt","chosenAt":2}');
  expect(states(openPage().uploads)).toEqual(['b.txt failed']);
});

test('stored names keep the order chosen, whatever order the storage has', () => {
  localStorage.setItem('gengar.other', '{"chatKey":"7","name":"no.txt","chosenAt":1}');
  localStorage.setItem(`${STORED_NAME}a`, '{"chatKey":"7","name":"last.txt","chosenAt":10}');
  localStorage.setItem(`${STORED_NAME}b`, '{"chatKey":"7","name":"first.txt","chosenAt":9}');
  expect(states(openPage().uploads)).toEqual(['first.txt failed', 'last.txt failed']);
});

test('each name says when its file was chosen, also for files of one moment', async () => {
  await openPage().add('7', 'a.txt', 'b.txt');
  const stored = storedKeys().map((key) => {
    return JSON.parse(localStorage.getItem(STORED_NAME + key) ?? '');
  });
  const now = Date.now();
  expect(stored).toEqual([
    { chatKey: '7', name: 'a.txt', chosenAt: now },
    { chatKey: '7', name: 'b.txt', chosenAt: now + 1 },
  ]);
});

test('a name stored by another tab at the same moment stays', async () => {
  const first = openPage();
  const second = openPage();
  const { setItem } = Storage.prototype;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(function (this: Storage, ...entry) {
    second.uploads.add('7', [textFile('b.txt')], 5);
    setItem.apply(this, entry);
  });
  await first.add('7', 'a.txt');
  await second.last().answer(there('2'));
  await first.last().answer(there('1'));
  expect(draftIds()).toEqual(['2', '1']);
});

test('a file that another page moved to the made chat has its row there', async () => {
  const first = openPage();
  await first.add('new', 'a.txt');
  const { uploads } = openPage();
  first.uploads.moveNewTo('9');
  const heardNew = vi.fn();
  const heardMade = vi.fn();
  uploads.follow('new', heardNew);
  uploads.follow('9', heardMade);
  uploads.look('9');
  expect(states(uploads, '9')).toEqual(['a.txt failed']);
  expect(uploads.rows('new')).toEqual([]);
  expect(heardNew).toHaveBeenCalledOnce();
  expect(heardMade).toHaveBeenCalledOnce();

  uploads.moveNewTo('10');
  expect(storedNames()).toEqual(['9 a.txt']);
  await first.last().answer(there('1'));
  expect(draftIds('9')).toEqual(['1']);
  uploads.look('9');
  expect(uploads.rows('9')).toEqual([]);
});

test("another tab's new chat takes no file along", async () => {
  const first = openPage();
  await first.add('new', 'a.txt', 'b.txt');
  const { uploads } = openPage();
  uploads.moveNewTo('9');
  expect(states(uploads, 'new')).toEqual(['a.txt failed', 'b.txt failed']);
  uploads.endFor('9');
  await first.last().answer(there('1'));
  expect(states(first.uploads, 'new')).toEqual(['b.txt on-its-way']);
  await first.last().answer(there('2'));
  expect(draftIds('new')).toEqual(['1', '2']);
  expect(storedNames()).toEqual([]);
});

test('a file removed in another tab stays out of the draft', async () => {
  const first = openPage();
  await first.add('7', 'a.txt', 'b.txt', 'c.txt');
  const second = openPage();
  second.uploads.remove('7', keyOfRow(second.uploads, 'a.txt'));
  second.uploads.remove('7', keyOfRow(second.uploads, 'b.txt'));
  const heard = vi.fn(() => states(first.uploads));
  first.uploads.follow('7', heard);
  await first.last().answer(there('1'));
  expect(heard).toHaveNthReturnedWith(1, ['b.txt getting-ready', 'c.txt getting-ready']);
  expect(states(first.uploads)).toEqual(['c.txt on-its-way']);
  // The bytes of the file that waited never left.
  expect(first.sent).toHaveLength(2);
  expect(await first.last().bytes.text()).toBe('the words of c.txt');
  expect(draftIds()).toEqual([]);
});

test('a chat deleted in another tab gets no draft again', async () => {
  const first = openPage();
  await first.add('7', 'a.txt');
  const second = openPage();
  second.uploads.endFor('7');
  second.drafts.clear('7');
  const heard = vi.fn(() => states(first.uploads));
  first.uploads.follow('7', heard);
  await first.last().answer(there('1'));
  expect(localStorage.getItem('gengar.draft.7')).toBeNull();
  expect(heard).toHaveBeenCalledOnce();
  expect(heard).toHaveReturnedWith([]);
});

test.each([
  { answer: refused(415, 'Only pictures can be sent'), timesTold: 0 },
  { answer: loginEnded, timesTold: 1 },
])('a failure of a file removed in another tab has no row: $timesTold', async (given) => {
  const first = openPage();
  await first.add('7', 'a.txt');
  const second = openPage();
  second.uploads.remove('7', keyOfRow(second.uploads, 'a.txt'));
  await first.last().answer(given.answer);
  expect(first.uploads.rows('7')).toEqual([]);
  expect(first.onLoginEnded).toHaveBeenCalledTimes(given.timesTold);
});

test('a full storage keeps the rows for as long as the page', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  const { uploads, drafts, last, add } = openPage();
  await add('7', 'a.txt');
  uploads.look('7');
  expect(states(uploads)).toEqual(['a.txt on-its-way']);
  await last().answer(there('1'));
  expect(drafts.read('7').files).toEqual([sentFile('1', 'a.txt')]);
});

// Files that go up again

test('sent again from memory', async () => {
  const { api, uploads, drafts, prepare, last } = openPage();
  const drawing = document.createElement('canvas');
  const bytes = new Blob(['jpeg']);
  prepare.mockResolvedValueOnce({ ok: true, bytes, name: 'a.jpg', drawing });
  uploads.add('7', [textFile('a.jpg')], 5);
  const key = keyOfRow(uploads, 'a.jpg');
  await settle();
  await last().answer(there('1'));
  const files = [sentFile('1', 'a.jpg'), sentFile('2', 'b.txt')];
  const tried = { text: 'Leeks?', sendId: 'send-1' };
  drafts.write('7', { ...tried, files });

  uploads.addAgain('7', [sentFile('1', 'a.jpg')], true);
  // The row stays the same one while the file is uploaded once more.
  expect(uploads.rows('7')).toEqual([
    { key, name: 'a.jpg', state: 'getting-ready', drawing, canTryAgain: false, isNews: true },
  ]);
  expect(uploads.keyOf('1')).toBe(key);
  await settle();
  expect(last().bytes).toBe(bytes);
  expect(createDrafts().read('7').files).toEqual(files);
  await last().answer(there('3'));
  expect(createDrafts().read('7')).toEqual({
    ...tried,
    files: [sentFile('3', 'a.jpg'), sentFile('2', 'b.txt')],
  });
  expect(uploads.keyOf('3')).toBe(key);
  expect(uploads.drawingOf('3')).toBe(drawing);
  expect(uploads.keyOf('1')).toBe('1');
  expect(prepare).toHaveBeenCalledOnce();
  expect(api.readFile).not.toHaveBeenCalled();
});

test('sent again from the server', async () => {
  const { api, uploads, prepare, last } = openPage();
  const bytes = new Blob(['from the server']);
  api.readFile.mockResolvedValueOnce({ ok: true, value: bytes });
  uploads.addAgain('7', [sentFile('1', 'a.jpg')], false);
  expect(states(uploads)).toEqual(['a.jpg getting-ready']);
  expect(uploads.rows('7')[0]?.key).not.toBe('1');
  // The draft does not name this file, so a reload would else lose it without a word.
  expect(storedNames()).toEqual(['7 a.jpg']);
  await settle();
  expect(last().bytes).toBe(bytes);
  await last().answer(there('3'));
  expect(draftIds()).toEqual(['3']);
  expect(storedNames()).toEqual([]);
  expect(prepare).not.toHaveBeenCalled();
});

test('a file neither has', async () => {
  const { api, uploads, drafts, sent } = openPage();
  const files = [sentFile('1', 'a.txt'), sentFile('2', 'b.txt')];
  drafts.write('7', { text: 'Leeks?', sendId: 'send-1', files });
  api.readFile.mockResolvedValue(refused(404, 'This file does not exist'));
  uploads.addAgain('7', [sentFile('1', 'a.txt')], true);
  await settle();
  expect(uploads.rows('7')).toMatchObject([
    { state: 'failed', sentence: NO_LONGER_THERE, canTryAgain: false, isNews: true },
  ]);
  expect(sent).toEqual([]);

  // The draft would else name a file the server refuses each time.
  uploads.remove('7', keyOfRow(uploads, 'a.txt'));
  expect(createDrafts().read('7')).toEqual({ text: 'Leeks?', files: [sentFile('2', 'b.txt')] });
});

test.each([
  { answer: refused(404, 'The server answered 404'), sentence: 'The server answered 404.' },
  { answer: refused(502, 'The server answered 502'), sentence: 'The server answered 502.' },
  { answer: noConnection, sentence: 'No answer from the server.' },
])('a file that could not be read back: $sentence', async ({ answer, sentence }) => {
  const { api, uploads, last } = openPage();
  api.readFile.mockResolvedValueOnce(answer);
  uploads.addAgain('7', [sentFile('1', 'a.txt')], false);
  await settle();
  const canTryAgain = !sentence.includes('404');
  expect(uploads.rows('7')).toMatchObject([{ state: 'failed', sentence, canTryAgain }]);
  if (!canTryAgain) return;

  api.readFile.mockResolvedValueOnce({ ok: true, value: new Blob(['a']) });
  uploads.tryAgain('7', keyOfRow(uploads, 'a.txt'));
  await settle();
  await last().answer(there('3'));
  expect(draftIds()).toEqual(['3']);
});

test('a file removed while it is read back does not go up', async () => {
  const { api, uploads, sent } = openPage();
  api.readFile.mockResolvedValue({ ok: true, value: new Blob(['a']) });
  uploads.addAgain('7', [sentFile('1', 'a.txt')], false);
  uploads.remove('7', keyOfRow(uploads, 'a.txt'));
  await settle();
  api.readFile.mockResolvedValue(loginEnded);
  uploads.addAgain('7', [sentFile('1', 'a.txt')], false);
  uploads.remove('7', keyOfRow(uploads, 'a.txt'));
  await settle();
  expect(sent).toEqual([]);
  expect(uploads.rows('7')).toEqual([]);
});

test('a file asked for twice goes up once', async () => {
  const { api, uploads, drafts, sent, last } = openPage();
  drafts.write('7', { text: '', files: [sentFile('1', 'a.txt')] });
  api.readFile.mockResolvedValue({ ok: true, value: new Blob(['a']) });
  uploads.addAgain('7', [sentFile('1', 'a.txt')], true);
  uploads.addAgain('7', [sentFile('1', 'a.txt')], true);
  expect(states(uploads)).toEqual(['a.txt getting-ready']);
  await settle();
  await last().answer(there('2'));
  expect(sent).toHaveLength(1);
  expect(draftIds()).toEqual(['2']);

  // The file has its new id, so the old one asks for nothing.
  uploads.addAgain('7', [sentFile('1', 'a.txt')], true);
  expect(uploads.rows('7')).toEqual([]);
  await settle();
  expect(sent).toHaveLength(1);
});

test('a file removed while it goes up again leaves the draft and the memory', async () => {
  const { uploads, last, add } = openPage();
  await add('7', 'a.txt');
  await last().answer(there('1'));
  uploads.addAgain('7', [sentFile('1', 'a.txt')], true);
  await settle();
  uploads.remove('7', keyOfRow(uploads, 'a.txt'));
  expect(last().isOver).toBe(true);
  expect(draftIds()).toEqual([]);
  expect(uploads.keyOf('1')).toBe('1');
});

test.each([
  { where: 'the draft', draftLeft: { text: 'Rice?', files: [sentFile('4', 'b.txt')] } },
  { where: 'a deleted chat', draftLeft: undefined },
])('a file removed from $where in another tab does not come back again', async ({ draftLeft }) => {
  const { uploads, last, add } = openPage();
  await add('7', 'a.txt');
  await last().answer(there('1'));
  uploads.addAgain('7', [sentFile('1', 'a.txt')], true);
  await settle();
  if (draftLeft) createDrafts().write('7', draftLeft);
  else createDrafts().clear('7');
  const stored = localStorage.getItem('gengar.draft.7');
  const heard = vi.fn(() => states(uploads));
  uploads.follow('7', heard);
  await last().answer(there('2'));
  expect(localStorage.getItem('gengar.draft.7')).toBe(stored);
  expect(heard).toHaveBeenCalledOnce();
  expect(heard).toHaveReturnedWith([]);
  expect(uploads.keyOf('1')).toBe('1');
  expect(uploads.keyOf('2')).toBe('2');
});

test('a reload while a file is replaced leaves the old one in the draft and no row', async () => {
  const { api, uploads, drafts } = openPage();
  api.readFile.mockResolvedValue({ ok: true, value: new Blob(['a']) });
  drafts.write('7', { text: '', files: [sentFile('1', 'a.txt')] });
  uploads.addAgain('7', [sentFile('1', 'a.txt')], true);
  await settle();
  expect(openPage().uploads.rows('7')).toEqual([]);
  expect(draftIds()).toEqual(['1']);
});

// Other chats and the login

test('an upload ends in the chat it began in', async () => {
  const { uploads, last, add } = openPage();
  const letGo = uploads.follow('7', () => {});
  await add('7', 'a.txt', 'b.txt');
  letGo();
  uploads.follow('8', () => {});
  await last().answer(there('1'));
  await last().answer(noConnection);
  expect(draftIds('7')).toEqual(['1']);
  expect(draftIds('8')).toEqual([]);
  expect(states(uploads, '7')).toEqual(['b.txt failed']);
  expect(uploads.rows('8')).toEqual([]);
});

test("the new chat's files go with the chat it makes", async () => {
  const { api, uploads, last, add } = openPage();
  await add('new', 'a.txt', 'b.txt', 'c.txt');
  await add('8', 'd.txt');
  await last().answer(there('1'));
  const otherTab = openPage();
  await otherTab.add('new', 'other.txt');
  const heardNew = vi.fn();
  const heardMade = vi.fn();
  uploads.follow('new', heardNew);
  uploads.follow('9', heardMade);

  uploads.moveNewTo('9');
  expect(heardNew).toHaveBeenCalledOnce();
  expect(heardMade).toHaveBeenCalledOnce();
  expect(uploads.rows('new')).toEqual([]);
  expect(states(uploads, '9')).toEqual(['b.txt on-its-way', 'c.txt getting-ready']);
  // Another tab's new chat is another chat.
  expect(storedNames()).toEqual(['8 d.txt', '9 b.txt', '9 c.txt', 'new other.txt']);
  await last().answer(there('2'));
  expect(draftIds('9')).toEqual(['2']);

  uploads.addAgain('9', [sentFile('1', 'a.txt')], false);
  await last().answer(there('3'));
  await last().answer(there('4'));
  expect(await last().bytes.text()).toBe('the words of a.txt');
  expect(api.readFile).not.toHaveBeenCalled();
  // The bytes of the file that was there went with the chat too.
  uploads.endFor('9');
  expect(uploads.keyOf('1')).toBe('1');
});

test("a deleted chat's uploads end", async () => {
  const { uploads, prepare, sent, last, add } = openPage();
  const drawing = document.createElement('canvas');
  prepare.mockResolvedValueOnce({ ok: true, bytes: new Blob(), name: 'there.txt', drawing });
  await add('7', 'there.txt');
  await last().answer(there('1'));
  await add('7', 'a.txt', 'b.txt');
  await add('8', 'c.txt');
  await openPage().add('7', 'other.txt');
  const heard = vi.fn();
  uploads.follow('7', heard);
  uploads.endFor('7');
  expect(heard).toHaveBeenCalledOnce();
  expect(sent[1]?.isOver).toBe(true);
  expect(uploads.rows('7')).toEqual([]);
  expect(uploads.keyOf('1')).toBe('1');
  expect(uploads.drawingOf('1')).toBeUndefined();
  expect(storedNames()).toEqual(['8 c.txt']);
  await settle();
  expect(sent).toHaveLength(3);
  expect(states(uploads, '8')).toEqual(['c.txt on-its-way']);
  expect(draftIds('7')).toEqual(['1']);

  await last().answer(there('2'));
  uploads.moveNewTo('7');
  uploads.endFor('7');
  // The bytes of a file in another chat's box stay.
  expect(uploads.keyOf('2')).not.toBe('2');
});

test('the login ends during an upload', async () => {
  const { uploads, sent, last, add, onLoginEnded } = openPage();
  await add('7', 'a.txt', 'b.txt');
  await add('8', 'c.txt');
  await last().answer(loginEnded);
  expect(onLoginEnded).toHaveBeenCalledOnce();
  expect(sent).toHaveLength(1);
  expect(uploads.rows('7')).toMatchObject([arrivedNever, arrivedNever]);
  expect(uploads.rows('8')).toMatchObject([arrivedNever]);
  // The page made anew after the login tells the same.
  expect(states(openPage().uploads)).toEqual(['a.txt failed', 'b.txt failed']);
});

// The whole life of an upload, over the page's own requests

/** An upload as the browser would run it. The test gives its progress and its answer. */
class RequestFake {
  static all: RequestFake[] = [];
  upload: { onprogress?: (event: { loaded: number; total: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  status = 0;
  responseText = '';
  isRunning = false;
  open = vi.fn();
  setRequestHeader = vi.fn();

  constructor() {
    RequestFake.all.push(this);
  }

  send() {
    this.isRunning = true;
  }

  abort() {
    this.isRunning = false;
  }

  progress(loaded: number) {
    this.upload.onprogress?.({ loaded, total: 1000 });
  }

  answer(status: number, body: object) {
    this.isRunning = false;
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

/** One chat over every page that is made anew, with its rules checked after each step. */
function openLife() {
  RequestFake.all = [];
  vi.stubGlobal('XMLHttpRequest', RequestFake);
  // The page asks whether its login still holds after an upload without an answer.
  vi.stubGlobal('fetch', async () => new Response('{"ok":true}'));
  let filesGiven = 0;
  let idsGiven = 0;
  let knownKeys: string[] = [];
  const removedKeys = new Set<string>();
  let uploads = newUploads();

  function newUploads() {
    return createUploads({
      api: createApi(),
      drafts: createDrafts(),
      prepare: async (file) => ({ ok: true, bytes: file, name: file.name }),
      onLoginEnded: () => {},
    });
  }

  function running() {
    return RequestFake.all.filter(({ isRunning }) => isRunning);
  }

  function checkRules() {
    const ids = draftIds();
    expect(new Set(ids).size).toBe(ids.length);
    expect(running().length).toBeLessThanOrEqual(1);
    const rowKeys = uploads.rows('7').map(({ key }) => key);
    for (const key of storedKeys()) expect(rowKeys).toContain(key);
    const thereKeys = ids.map(uploads.keyOf);
    for (const key of knownKeys) {
      if (!removedKeys.has(key)) expect([...rowKeys, ...thereKeys]).toContain(key);
    }
    for (const key of removedKeys) expect([...rowKeys, ...thereKeys]).not.toContain(key);
    knownKeys = [...new Set([...knownKeys, ...rowKeys])];
  }

  const steps = {
    add() {
      filesGiven += 1;
      uploads.add('7', [textFile(`${filesGiven}.txt`)], 5);
    },
    sendAllBytes() {
      running()[0]?.progress(1000);
    },
    answer() {
      idsGiven += 1;
      const body = { id: `${idsGiven}`, mediaType: 'text/plain', sizeBytes: 5 };
      running()[0]?.answer(201, body);
    },
    async waitAMinute() {
      if (running().length > 0) await vi.advanceTimersByTimeAsync(60_000);
    },
    remove() {
      const [row] = uploads.rows('7');
      if (!row) return;
      uploads.remove('7', row.key);
      removedKeys.add(row.key);
    },
    tryAgain() {
      const row = uploads.rows('7').find(({ canTryAgain }) => canTryAgain);
      if (row) uploads.tryAgain('7', row.key);
    },
    makePageAnew() {
      for (const request of running()) request.isRunning = false;
      vi.clearAllTimers();
      // Files that are there are known by their ids from here on.
      const rowKeys = uploads.rows('7').map(({ key }) => key);
      knownKeys = [...rowKeys, ...draftIds()];
      removedKeys.clear();
      uploads = newUploads();
    },
  };

  async function take(name: keyof typeof steps) {
    await steps[name]();
    checkRules();
    await settle();
    checkRules();
  }

  return {
    take,
    rows: () => uploads.rows('7'),
    states: () => states(uploads),
    requestCount: () => RequestFake.all.length,
    end: () => vi.clearAllTimers(),
  };
}

test("an upload's whole life keeps its rules", async () => {
  const names = ['answer', 'waitAMinute', 'remove', 'tryAgain', 'makePageAnew', 'add'] as const;
  for (const first of names) {
    for (const second of names) {
      for (const third of names) {
        for (const fourth of names) {
          localStorage.clear();
          const life = openLife();
          await life.take('add');
          await life.take('add');
          await life.take('sendAllBytes');
          for (const name of [first, second, third, fourth]) await life.take(name);
          life.end();
        }
      }
    }
  }
}, 60_000);

test('stopped before the answer', async () => {
  const life = openLife();
  await life.take('add');
  await life.take('add');
  await life.take('sendAllBytes');
  expect(life.states()).toEqual(['1.txt being-checked', '2.txt getting-ready']);
  await life.take('waitAMinute');
  expect(life.rows()).toMatchObject([
    { state: 'failed', sentence: 'No answer from the server.', canTryAgain: true },
    { state: 'on-its-way' },
  ]);

  await life.take('tryAgain');
  expect(life.states()).toEqual(['1.txt getting-ready', '2.txt on-its-way']);
  await life.take('answer');
  await life.take('sendAllBytes');
  expect(life.states()).toEqual(['1.txt being-checked']);
  expect(draftIds()).toEqual(['1']);

  await life.take('makePageAnew');
  expect(life.rows()).toMatchObject([{ ...arrivedNever, isNews: false }]);
  await life.take('waitAMinute');
  expect(life.requestCount()).toBe(3);
  await life.take('remove');
  expect(life.rows()).toEqual([]);
  expect(storedNames()).toEqual([]);
  expect(draftIds()).toEqual(['1']);
});
