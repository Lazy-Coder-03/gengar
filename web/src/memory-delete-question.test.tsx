import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useChatAddress } from './chat-address.ts';
import {
  allMemories,
  changedMeanwhile,
  createMemoriesApiFake,
  deletedAlready,
  done,
  loginEnded,
  memoryMissing,
  memoryRow,
  noConnection,
  oneMemory,
  pinRefused,
} from './memories-api-fake.ts';
import { createVisits, forgetMemories, MemoriesPage, returnToOpened } from './memories-page.tsx';
import type { AllMemories, OneMemory as Memory, MemoryRow } from './memories-types.ts';
import type { Answer } from './types.ts';

const TEXT = 'Drinks tea without milk';
const NOT_DELETED = 'Not deleted. Press Delete to try again.';
const NOT_KNOWN = 'Whether it was deleted is not known. Press Delete to try again.';
const CHANGED = 'Not deleted: this memory was changed since you opened it. This is how it is now.';
const FORGETS = 'Gengar does not learn it again from the same message.';
// The dialog remembers its last change from one test to the next. A browser's clock never goes back,
// so each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;

let api: ReturnType<typeof createMemoriesApiFake>;
let visits: ReturnType<typeof createVisits>;
const say = vi.fn();
const reload = vi.fn();
const onLoginEnded = vi.fn();

// jsdom has no modal dialog and no layout.
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  testCount += 1;
  vi.advanceTimersByTime(testCount * LONGER_THAN_A_TEST);
  HTMLElement.prototype.scrollIntoView = () => {};
  HTMLDialogElement.prototype.showModal = function show() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function hide() {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  api = createMemoriesApiFake();
  visits = createVisits();
  answerWith(oneMemory('7', { text: TEXT }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

/** The server has this memory between two others, until it is told to delete it. */
function answerWith(memory: Memory, rows = [memoryRow('8'), memory, memoryRow('6')]) {
  api.readMemories.mockResolvedValue(allMemories(rows));
  api.readMemory.mockResolvedValue({ ok: true, value: memory });
  api.deleteMemory.mockImplementation(async (deletedId) => {
    api.readMemories.mockResolvedValue(allMemories(rows.filter(({ id }) => id !== deletedId)));
    api.readMemory.mockResolvedValue(memoryMissing);
    return done;
  });
}

function Page() {
  const { memories, openMemory, replaceMemories } = useChatAddress();
  // biome-ignore lint/correctness/useExhaustiveDependencies: as the page does at each step
  useEffect(() => returnToOpened(visits), [memories]);
  if (!memories) return null;
  return (
    <MemoriesPage
      place={memories}
      api={api}
      visits={visits}
      chats={[]}
      areChatsLoading={false}
      isReloading={false}
      hasLoginEnded={false}
      say={say}
      takeBack={() => {}}
      onLoginEnded={onLoginEnded}
      onOpenAll={() => replaceMemories({ view: 'list' })}
      onOpenMemory={openMemory}
      onOpenChat={() => {}}
    />
  );
}

async function settle(milliseconds = 0) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

/**
 * Does what makes the browser take a step, and waits until the page has followed it. By the page's
 * clock alone: `vi.waitFor` also moves that clock while a slow machine works, and a pause is then over
 * before a test has measured it.
 */
async function follow(step: () => void) {
  const arrived = vi.fn();
  window.addEventListener('popstate', arrived, { once: true });
  step();
  for (let tries = 0; tries < 20 && arrived.mock.calls.length === 0; tries += 1) await settle(1);
  expect(arrived).toHaveBeenCalledOnce();
}

async function openAt(address: string) {
  history.pushState(null, '', address);
  render(<Page />, { wrapper: StrictMode });
  await settle();
  // Its buttons take a press only after a while.
  await settle(500);
}

async function press(element: HTMLElement) {
  fireEvent.click(element);
  await settle();
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function question() {
  return screen.queryByRole('alertdialog', { name: 'Delete this memory?' });
}

/** What a screen reader reads out with the question. */
function description() {
  const ids = question()?.getAttribute('aria-describedby')?.split(' ') ?? [];
  const parts = ids.flatMap((id) =>
    Array.from(document.querySelectorAll(`[id="${id}"] p, p[id="${id}"]`)),
  );
  return parts.map(({ textContent }) => textContent);
}

/** Opens the question on the page of the memory, whose Delete can then be pressed. */
async function ask() {
  button('Delete this memory').focus();
  await press(button('Delete this memory'));
  await settle(800);
}

async function askAt(address = '/memories/7') {
  await openAt(address);
  await ask();
}

/** Opens the memory from its row in the list, and the question there. */
async function askFromList(text = TEXT) {
  await openAt('/memories/list');
  await press(screen.getByRole('link', { name: text }));
  await settle(500);
  await ask();
}

/** Searches, opens the memory from what was found, and the question there. */
async function askFromSearch() {
  await openAt('/memories/list');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'tea' } });
  await press(button('Search'));
  await settle(500);
  await press(screen.getByRole('link', { name: TEXT }));
  await settle(500);
  await ask();
}

function holdDelete() {
  const { promise, resolve } = Promise.withResolvers<Answer<undefined>>();
  api.deleteMemory.mockReturnValueOnce(promise);
  return resolve;
}

function shownRows() {
  return screen.queryAllByRole('link').map((link) => link.getAttribute('href'));
}

function region() {
  return document.querySelector('.memories-page');
}

test('Delete this memory stands last on the page of a current memory', async () => {
  await openAt('/memories/7');
  const page = document.querySelector('.one-memory');
  expect(page?.lastElementChild?.textContent).toBe('Delete this memory');
});

test('an older version has no Delete', async () => {
  answerWith(oneMemory('7', { state: 'older', newerId: '9' }));
  await openAt('/memories/7');
  expect(screen.queryByRole('button', { name: 'Delete this memory' })).toBeNull();
});

test('the question shows the whole memory and what goes with it', async () => {
  answerWith(oneMemory('7', { text: `Pays \u202Eeht rent`, isPinned: true, olderVersions: 2 }));
  await askAt();
  expect(description()).toEqual([
    '“Pays [U+202E]eht rent”',
    'It is pinned.',
    'Its history goes with it: 2 older versions.',
    `${FORGETS} The chat it came from stays.`,
    'This cannot be undone.',
  ]);
});

test.each([
  [0, 'Its history goes with it.'],
  [1, 'Its history goes with it: 1 older version.'],
])('a memory without a pin and a chat, %i older', async (olderVersions, sentence) => {
  answerWith(oneMemory('7', { text: TEXT, olderVersions, sources: [] }));
  await askAt();
  expect(description()).toEqual([`“${TEXT}”`, sentence, FORGETS, 'This cannot be undone.']);
});

test('Keep has the focus, sends nothing and gives the focus back', async () => {
  await askAt();
  expect(document.activeElement).toBe(button('Keep'));
  await press(button('Keep'));
  expect(question()).toBeNull();
  expect(document.activeElement).toBe(button('Delete this memory'));
  expect(api.deleteMemory).not.toHaveBeenCalled();
});

test('Delete takes a press after 800 ms', async () => {
  await openAt('/memories/7');
  await press(button('Delete this memory'));
  await settle(799);
  expect(button('Delete').getAttribute('aria-disabled')).toBe('true');
  await press(button('Delete'));
  expect(api.deleteMemory).not.toHaveBeenCalled();
  await settle(1);
  expect(button('Delete').getAttribute('aria-disabled')).toBe('false');
});

test('nothing moves in an open question', async () => {
  const pin = Promise.withResolvers<Answer<undefined>>();
  api.setMemoryPinned.mockReturnValueOnce(pin.promise);
  await openAt('/memories/7');
  await press(button(`Pin ${TEXT}`));
  expect(api.setMemoryPinned).toHaveBeenCalledOnce();
  const reads = api.readMemory.mock.calls.length;
  await ask();
  expect(api.readMemory).toHaveBeenCalledTimes(reads);
  const before = question()?.innerHTML;
  // The pin is stored, and the read after it has another text and history as well.
  answerWith(oneMemory('7', { text: 'Drinks coffee', isPinned: true, olderVersions: 3 }));
  pin.resolve(done);
  await settle();
  expect(api.readMemory).toHaveBeenCalledTimes(reads + 1);
  expect(question()?.innerHTML).toBe(before);
  await press(button('Delete'));
  expect(api.deleteMemory).toHaveBeenCalledExactlyOnceWith('7', 0);
});

test('a question stays when a read finds that its memory is gone', async () => {
  await openAt('/memories/7');
  cleanup();
  const read = Promise.withResolvers<Answer<Memory>>();
  api.readMemory.mockReturnValue(read.promise);
  render(<Page />, { wrapper: StrictMode });
  await settle(500);
  await ask();
  read.resolve(memoryMissing);
  await settle();
  expect(description()[0]).toBe(`“${TEXT}”`);
  await press(button('Keep'));
  expect(document.activeElement).toBe(button('All memories'));
});

test('a delete sends the number it showed', async () => {
  answerWith(oneMemory('7', { text: TEXT, olderVersions: 2 }));
  await askAt();
  await press(button('Delete'));
  expect(api.deleteMemory).toHaveBeenCalledExactlyOnceWith('7', 2);
});

test('while it deletes nothing closes the question and no press sends it again', async () => {
  holdDelete();
  await askAt();
  const deleteButton = button('Delete');
  fireEvent.click(deleteButton);
  await press(deleteButton);
  expect(button('Deleting').getAttribute('aria-disabled')).toBe('true');
  await settle(1000);
  await press(button('Deleting'));
  await press(button('Keep'));
  // Chrome closes a dialog after repeated Escapes, whatever the page says.
  act(() => (question() as HTMLDialogElement).close());
  await settle();
  expect(question()?.hasAttribute('open')).toBe(true);
  expect(api.deleteMemory).toHaveBeenCalledOnce();
});

test.each([
  ['the next row', TEXT, ['8', '6'], 'Waters bed 6 on dry days'],
  ['the row before', 'Waters bed 6 on dry days', ['8', '7'], TEXT],
])('after a delete the focus goes to %s', async (_, deleted, left, focused) => {
  await openAt('/memories/list');
  const steps = history.length;
  const id = deleted === TEXT ? '7' : '6';
  api.readMemory.mockResolvedValue({ ok: true, value: oneMemory(id, { text: deleted }) });
  await press(screen.getByRole('link', { name: deleted }));
  await settle(500);
  await ask();
  // Only what the page has kept can show the rows.
  api.deleteMemory.mockResolvedValue(done);
  api.readMemories.mockReturnValue(new Promise(() => {}));
  await follow(() => fireEvent.click(button('Delete')));

  expect(history.length).toBe(steps + 1);
  expect(document.location.pathname).toBe('/memories/list');
  expect(question()).toBeNull();
  expect(shownRows()).toEqual(left.map((row) => `/memories/${row}`));
  expect(say).toHaveBeenLastCalledWith('Deleted.');
  const row = screen.getByRole('link', { name: focused });
  expect(document.activeElement).toBe(row);

  await settle(399);
  await press(row);
  expect(document.location.pathname).toBe('/memories/list');
  await settle(1);
  await press(row);
  expect(document.location.pathname).toBe(row.getAttribute('href'));
});

test('after a delete of the only memory the focus goes to what scrolls', async () => {
  const memory = oneMemory('7', { text: TEXT });
  answerWith(memory, [memory]);
  await askFromList();
  await follow(() => fireEvent.click(button('Delete')));
  expect(screen.getByText('Nothing is remembered yet.')).toBeDefined();
  expect(document.activeElement).toBe(region());
});

test('a memory opened by its address leaves its place to all memories', async () => {
  await askAt();
  const steps = history.length;
  await press(button('Delete'));
  expect(document.location.pathname).toBe('/memories/list');
  expect(history.length).toBe(steps);
  expect(say).toHaveBeenLastCalledWith('Deleted.');
  expect(document.activeElement).toBe(region());
  expect(shownRows()).toEqual(['/memories/8', '/memories/6']);
});

test('after a delete from what a search found the focus goes to the next one found', async () => {
  const found = [memoryRow('6'), memoryRow('7', { text: TEXT }), memoryRow('8')];
  api.searchMemories.mockResolvedValue({ ok: true, value: found });
  await askFromSearch();
  api.searchMemories.mockResolvedValue({ ok: true, value: [memoryRow('6'), memoryRow('8')] });
  await follow(() => fireEvent.click(button('Delete')));
  expect(shownRows()).toEqual(['/memories/6', '/memories/8']);
  expect(document.activeElement?.getAttribute('href')).toBe('/memories/8');
  // The search repeats by itself, and its number does not take the place of the words.
  expect(say).toHaveBeenLastCalledWith('Deleted.');
  expect(screen.queryByText('Deleted.')).toBeNull();
  // The question drops a click that comes too soon after it.
  await settle(500);
  await press(button('Search'));
  expect(say).toHaveBeenLastCalledWith('2 memories, the closest first.');
});

test('a slow search after a delete leaves the words, and a failed one is told with them', async () => {
  api.searchMemories.mockResolvedValue({ ok: true, value: [memoryRow('7', { text: TEXT })] });
  await askFromSearch();
  const search = Promise.withResolvers<Answer<MemoryRow[]>>();
  api.searchMemories.mockReturnValue(search.promise);
  await follow(() => fireEvent.click(button('Delete')));
  await settle(1000);
  expect(say).toHaveBeenLastCalledWith('Deleted.');
  search.resolve(noConnection);
  await settle();
  expect(say).toHaveBeenLastCalledWith(
    'Deleted. The search did not work. Press Search to try again.',
  );
});

test('a search that fails long after a delete does not tell of it again', async () => {
  api.searchMemories.mockResolvedValue({ ok: true, value: [memoryRow('7', { text: TEXT })] });
  await askFromSearch();
  await follow(() => fireEvent.click(button('Delete')));
  await settle(60_000);
  // A chat is deleted beside the list.
  api.searchMemories.mockResolvedValue(noConnection);
  act(() => forgetMemories(visits));
  await settle();
  expect(say).toHaveBeenLastCalledWith('The search did not work. Press Search to try again.');
});

test('after a delete a list that the owner asks for again is said to load', async () => {
  await askAt();
  api.deleteMemory.mockResolvedValue(done);
  api.readMemories.mockResolvedValue(noConnection);
  await press(button('Delete'));
  await settle(500);
  expect(say).toHaveBeenLastCalledWith('Deleted.');
  api.readMemories.mockReturnValue(new Promise(() => {}));
  await press(button('Try again'));
  await settle(500);
  expect(say).toHaveBeenLastCalledWith('Loading the memories');
});

test.each([
  ['Deleted.', done],
  ['This memory was already deleted.', deletedAlready],
])(
  'after an address the words stand in sight until a memory is opened: %s',
  async (words, answer) => {
    await askAt();
    api.deleteMemory.mockResolvedValue(answer);
    const list = Promise.withResolvers<Answer<AllMemories>>();
    api.readMemories.mockReturnValue(list.promise);
    await press(button('Delete'));
    await settle(1000);
    expect(say).toHaveBeenLastCalledWith(words);
    expect(screen.getByText(words).className).toBe('all-memories-muted memory-deleted-words');
    list.resolve(allMemories([memoryRow('8')]));
    await settle(500);
    await press(screen.getByRole('link'));
    await follow(() => history.back());
    expect(shownRows()).toEqual(['/memories/8']);
    expect(screen.queryByText(words)).toBeNull();
  },
);

test('a memory that was deleted already leaves as after a delete', async () => {
  await askFromList();
  api.deleteMemory.mockResolvedValue(deletedAlready);
  api.readMemories.mockReturnValue(new Promise(() => {}));
  await follow(() => fireEvent.click(button('Delete')));
  expect(shownRows()).toEqual(['/memories/8', '/memories/6']);
  expect(say).toHaveBeenLastCalledWith('This memory was already deleted.');
});

function refused(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

test.each([
  ['no connection', noConnection],
  ['a 409 without what the memory became', refused(409, 'Not deleted: this memory was changed.')],
  ['a 404 from something before the server', refused(404, 'Not Found')],
  ['an error', refused(500, 'The server answered 500')],
])('%s: the question stays, and only another press sends it again', async (_, answer) => {
  await askAt();
  api.deleteMemory.mockResolvedValue(answer);
  await press(button('Delete'));
  const alert = within(question() as HTMLElement).getByRole('alert');
  expect(alert.textContent).toBe(NOT_DELETED);
  // It stands under the buttons.
  expect(button('Delete').compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  await settle(60_000);
  expect(api.deleteMemory).toHaveBeenCalledOnce();
  api.deleteMemory.mockResolvedValue(done);
  await press(button('Delete'));
  expect(api.deleteMemory).toHaveBeenCalledTimes(2);
  expect(document.location.pathname).toBe('/memories/list');
});

test('an answer that the browser cannot store does not leave the question waiting', async () => {
  await askAt();
  api.deleteMemory.mockRejectedValueOnce(new Error('No storage'));
  await press(button('Delete'));
  expect(screen.getByRole('alert').textContent).toBe(NOT_DELETED);
});

test('a delete after the login ended', async () => {
  await askAt();
  vi.stubGlobal('location', { reload });
  api.deleteMemory.mockResolvedValue(loginEnded);
  await press(button('Delete'));
  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.Log in again');
  expect(question()?.textContent).not.toContain('try again');
  // The page does not load anew by itself.
  expect(onLoginEnded).not.toHaveBeenCalled();
  await settle(60_000);
  expect(api.deleteMemory).toHaveBeenCalledOnce();
  await press(button('Log in again'));
  expect(reload).toHaveBeenCalledOnce();
});

test('a pin that waits while its memory is deleted neither brings it back nor speaks', async () => {
  const pin = Promise.withResolvers<Answer<undefined>>();
  api.setMemoryPinned.mockReturnValueOnce(pin.promise);
  await openAt('/memories/list');
  await press(screen.getByRole('link', { name: TEXT }));
  await settle(500);
  await press(button(`Pin ${TEXT}`));
  expect(api.setMemoryPinned).toHaveBeenCalledOnce();
  await ask();
  await follow(() => fireEvent.click(button('Delete')));
  pin.resolve(pinRefused);
  await settle();
  expect(shownRows()).toEqual(['/memories/8', '/memories/6']);
  expect(say).toHaveBeenLastCalledWith('Deleted.');
});

test('the version that a pin found in its place is the one that is deleted', async () => {
  await openAt('/memories/list');
  await press(screen.getByRole('link', { name: TEXT }));
  await settle(500);
  api.setMemoryPinned.mockResolvedValue(pinRefused);
  const newer = oneMemory('9', { text: 'Drinks coffee', olderVersions: 1 });
  api.readMemory.mockImplementation(async (id) => {
    const older = oneMemory('7', { text: TEXT, state: 'older', newerId: '9' });
    return { ok: true, value: id === '9' ? newer : older };
  });
  await press(button(`Pin ${TEXT}`));
  await ask();
  expect(description()[0]).toBe('“Drinks coffee”');
  api.deleteMemory.mockResolvedValue(done);
  api.readMemories.mockReturnValue(new Promise(() => {}));
  await follow(() => fireEvent.click(button('Delete')));
  expect(api.deleteMemory).toHaveBeenCalledExactlyOnceWith('9', 1);
  expect(shownRows()).toEqual(['/memories/8', '/memories/6']);
});

test('a page that was left while it deletes goes nowhere, and the row leaves the list', async () => {
  await askFromList();
  const answer = holdDelete();
  await press(button('Delete'));
  await follow(() => history.back());
  expect(question()).toBeNull();
  expect(shownRows()).toHaveLength(3);
  const back = vi.spyOn(history, 'back');
  api.readMemories.mockReturnValue(new Promise(() => {}));
  answer(done);
  await settle();
  expect(shownRows()).toEqual(['/memories/8', '/memories/6']);
  expect(document.location.pathname).toBe('/memories/list');
  expect(back).not.toHaveBeenCalled();
  back.mockRestore();
});

function alertWords() {
  return within(question() as HTMLElement).getByRole('alert').textContent;
}

describe('a delete refused for a changed', () => {
  test.each([
    [
      'memory',
      { id: '9', text: 'Drinks coffee', olderVersions: 1, isPinned: false },
      '1 older version',
    ],
    ['number', { id: '7', text: TEXT, olderVersions: 2, isPinned: false }, '2 older versions'],
  ])('%s shows it as it is now, and the next press names that', async (_, current, versions) => {
    await askAt();
    api.deleteMemory.mockResolvedValueOnce(changedMeanwhile(current));
    await press(button('Delete'));
    expect(alertWords()).toBe(CHANGED);
    expect(description().slice(0, 2)).toEqual([
      `“${current.text}”`,
      `Its history goes with it: ${versions}.`,
    ]);

    await settle(799);
    await press(button('Delete'));
    expect(api.deleteMemory).toHaveBeenCalledOnce();
    await settle(1);
    await press(button('Delete'));
    expect(api.deleteMemory).toHaveBeenCalledTimes(2);
    expect(api.deleteMemory).toHaveBeenLastCalledWith(current.id, current.olderVersions);
    expect(document.location.pathname).toBe('/memories/list');
    expect(shownRows()).not.toContain(`/memories/${current.id}`);
  });

  test.each([
    [
      'taps',
      () => {
        fireEvent.pointerDown(button('Delete'), { width: 1, height: 1 });
        fireEvent.pointerUp(button('Delete'));
        fireEvent.click(button('Delete'), { detail: 1 });
      },
    ],
    ['presses of Enter', () => void fireEvent.keyDown(button('Delete'), { key: 'Enter' })],
  ])('memory takes none of the steady %s that go on', async (_, pressDelete) => {
    await askAt();
    const current = { id: '9', text: 'Drinks coffee', olderVersions: 1, isPinned: false };
    api.deleteMemory.mockResolvedValueOnce(changedMeanwhile(current));
    await press(button('Delete'));
    for (let taps = 0; taps < 10; taps += 1) {
      await settle(200);
      pressDelete();
    }
    expect(api.deleteMemory).toHaveBeenCalledOnce();
    await settle(800);
    await press(button('Delete'));
    expect(api.deleteMemory).toHaveBeenCalledTimes(2);
  });

  test.each([
    [false, true],
    [true, false],
  ])('memory tells of its pin as it is now: %s, then %s', async (wasPinned, isPinned) => {
    answerWith(oneMemory('7', { text: TEXT, isPinned: wasPinned }));
    await askAt();
    expect(description().includes('It is pinned.')).toBe(wasPinned);
    const current = { id: '9', text: 'Drinks coffee', olderVersions: 2, isPinned };
    api.deleteMemory.mockResolvedValueOnce(changedMeanwhile(current));
    await press(button('Delete'));
    expect(description().includes('It is pinned.')).toBe(isPinned);
  });

  test('memory shows from the start of the question, and another failure at its end', async () => {
    vi.spyOn(HTMLDialogElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    await askAt();
    const dialog = question() as HTMLElement;
    api.deleteMemory.mockResolvedValueOnce(refused(400, 'No'));
    await press(button('Delete'));
    expect(dialog.scrollTop).toBe(900);
    const current = { id: '9', text: 'Drinks coffee', olderVersions: 1, isPinned: false };
    api.deleteMemory.mockResolvedValueOnce(changedMeanwhile(current));
    await settle(800);
    await press(button('Delete'));
    expect(dialog.scrollTop).toBe(0);
    vi.restoreAllMocks();
  });

  test('memory leaves its page as it is now after Keep', async () => {
    await askAt();
    const current = { id: '9', text: 'Drinks coffee', olderVersions: 1, isPinned: false };
    api.deleteMemory.mockResolvedValueOnce(changedMeanwhile(current));
    const older = oneMemory('7', { text: TEXT, state: 'older', newerId: '9' });
    api.readMemory.mockResolvedValue({ ok: true, value: older });
    await press(button('Delete'));
    await press(button('Keep'));
    expect(button('Show the newer one')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Delete this memory' })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });
});

test('a delete refused with no current memory counts as already gone', async () => {
  await askFromList();
  api.deleteMemory.mockResolvedValue(changedMeanwhile(null));
  api.readMemories.mockReturnValue(new Promise(() => {}));
  await follow(() => fireEvent.click(button('Delete')));
  expect(question()).toBeNull();
  expect(shownRows()).toEqual(['/memories/8', '/memories/6']);
  expect(say).toHaveBeenLastCalledWith('This memory was already deleted.');
});

describe('an older version that an undo elsewhere made current again opens and can be deleted', () => {
  const older = oneMemory('7', { text: TEXT, state: 'older', newerId: '9' });
  const newer = oneMemory('9', { placeId: '7', text: 'Drinks coffee', olderVersions: 1 });

  /** The undo has taken 9 away and left 7. */
  function undoElsewhere() {
    answerWith(oneMemory('7', { text: TEXT }));
    api.readMemory.mockImplementation(async (id) => {
      return id === '7' ? { ok: true, value: oneMemory('7', { text: TEXT }) } : memoryMissing;
    });
  }

  async function expectThatItOpens() {
    await settle(500);
    await press(screen.getByRole('link', { name: TEXT }));
    expect(document.location.pathname).toBe('/memories/7');
    expect(button(`Pin ${TEXT}`)).toBeDefined();
    api.deleteMemory.mockClear();
    api.deleteMemory.mockResolvedValue(done);
    await settle(500);
    await ask();
    await follow(() => fireEvent.click(button('Delete')));
    expect(api.deleteMemory).toHaveBeenCalledExactlyOnceWith('7', 0);
  }

  test('after a 409', async () => {
    await askAt();
    api.deleteMemory.mockResolvedValueOnce(changedMeanwhile(newer));
    await press(button('Delete'));
    undoElsewhere();
    api.deleteMemory.mockResolvedValue(deletedAlready);
    await settle(800);
    await press(button('Delete'));
    await expectThatItOpens();
  });

  test.each([
    ['a 404', deletedAlready],
    ['no current memory', changedMeanwhile(null)],
    ['a lost answer', noConnection],
  ])('after Show the newer one and %s', async (_, answer) => {
    api.readMemory.mockImplementation(async (id) => ({
      ok: true,
      value: id === '7' ? older : newer,
    }));
    await openAt('/memories/7');
    await press(button('Show the newer one'));
    await settle(500);
    await ask();
    undoElsewhere();
    api.deleteMemory.mockResolvedValue(answer);
    await press(button('Delete'));
    // The step of the older version still leads to it.
    await follow(() => history.back());
    expect(document.location.pathname).toBe('/memories/7');
    expect(button(`Pin ${TEXT}`)).toBeDefined();
    await follow(() => history.forward());
    await expectThatItOpens();
  });

  test('after a delete of what the undo left of the newer one', async () => {
    await askAt();
    api.deleteMemory.mockResolvedValueOnce(changedMeanwhile(newer));
    await press(button('Delete'));
    // 9 was there before it took the place of 7, so the undo leaves both.
    undoElsewhere();
    api.deleteMemory.mockResolvedValueOnce(changedMeanwhile({ ...newer, olderVersions: 0 }));
    await settle(800);
    await press(button('Delete'));
    api.deleteMemory.mockResolvedValueOnce(done);
    await settle(800);
    await press(button('Delete'));
    await expectThatItOpens();
  });
});

describe('a delete whose answer was lost', () => {
  test.each([
    ['no connection', noConnection],
    ['an error of something before the server', refused(502, 'The server answered 502')],
  ])('counts as done when the memory is gone: %s', async (_, lost) => {
    await askAt();
    const reads = api.readMemory.mock.calls.length;
    api.deleteMemory.mockResolvedValue(lost);
    api.readMemory.mockResolvedValue(memoryMissing);
    await press(button('Delete'));
    expect(api.readMemory).toHaveBeenCalledTimes(reads + 1);
    expect(api.deleteMemory).toHaveBeenCalledOnce();
    expect(document.location.pathname).toBe('/memories/list');
    expect(say).toHaveBeenLastCalledWith('Deleted.');
  });

  test.each([
    ['still there', { ok: true, value: oneMemory('7', { text: TEXT }) } as const, NOT_DELETED],
    ['no answer', noConnection, NOT_KNOWN],
    ['an ended login', loginEnded, 'Your login has ended.Log in again'],
  ])('makes one read and is not sent again by itself: %s', async (_, read, words) => {
    await askAt();
    const reads = api.readMemory.mock.calls.length;
    api.deleteMemory.mockResolvedValue(noConnection);
    api.readMemory.mockResolvedValue(read);
    await press(button('Delete'));
    expect(alertWords()).toBe(words);
    await settle(60_000);
    expect(api.readMemory).toHaveBeenCalledTimes(reads + 1);
    expect(api.deleteMemory).toHaveBeenCalledOnce();
    await press(button('Delete'));
    expect(api.deleteMemory).toHaveBeenCalledTimes(2);
  });
});

test.each([
  ['Keep', () => fireEvent.click(button('Keep'))],
  // The browser closes the dialog for it.
  ['Escape', () => (question() as HTMLDialogElement).close()],
  ['a press beside it', () => fireEvent.click(question() as HTMLElement, { clientX: -1 })],
])('after a delete whose outcome is not known the page is read anew by %s', async (_, close) => {
  await askAt();
  api.deleteMemory.mockResolvedValue(noConnection);
  api.readMemory.mockResolvedValue(noConnection);
  await press(button('Delete'));
  expect(alertWords()).toBe(NOT_KNOWN);
  api.readMemory.mockResolvedValue(memoryMissing);
  await settle(800);
  act(() => void close());
  await settle();
  expect(question()).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('This memory is gone.');
  expect(screen.queryByRole('button', { name: 'Delete this memory' })).toBeNull();
});

test('the page of a deleted memory is not read again before the step back arrives', async () => {
  await askFromList();
  const reads = api.readMemory.mock.calls.length;
  const back = vi.spyOn(history, 'back').mockImplementation(() => {});
  await press(button('Delete'));
  expect(back).toHaveBeenCalledOnce();
  expect(button('Deleting')).toBeDefined();
  expect(api.readMemory).toHaveBeenCalledTimes(reads);
  back.mockRestore();
});

test('a page of the memory that was opened anew while it deletes loses its text and Delete', async () => {
  await askFromList();
  const answer = holdDelete();
  await press(button('Delete'));
  await follow(() => history.back());
  await follow(() => history.forward());
  await settle();
  expect(button('Delete this memory')).toBeDefined();
  const read = Promise.withResolvers<Answer<Memory>>();
  api.readMemory.mockReturnValue(read.promise);
  answer(done);
  await settle();
  expect(screen.queryByText(TEXT)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Delete this memory' })).toBeNull();
  read.resolve(memoryMissing);
  await settle();
  expect(screen.getByRole('alert').textContent).toContain('This memory is gone.');
  expect(document.activeElement).toBe(region());
  const reads = api.readMemory.mock.calls.length;
  await settle(1000);
  expect(api.readMemory).toHaveBeenCalledTimes(reads);
});

test('an answer after leaving is said once over a search that has failed', async () => {
  api.searchMemories.mockResolvedValue({ ok: true, value: [memoryRow('7', { text: TEXT })] });
  await askFromSearch();
  const answer = holdDelete();
  await press(button('Delete'));
  api.searchMemories.mockResolvedValue(noConnection);
  await follow(() => history.back());
  expect(say).toHaveBeenLastCalledWith('The search did not work. Press Search to try again.');
  say.mockClear();
  answer(done);
  await settle();
  expect(say).toHaveBeenCalledExactlyOnceWith(
    'Deleted. The search did not work. Press Search to try again.',
  );
});

test('a question about a changed memory stays when the delete of another one is answered', async () => {
  const deleted = memoryRow('8');
  await openAt('/memories/list');
  api.readMemory.mockResolvedValue({ ok: true, value: oneMemory('8') });
  await press(screen.getByRole('link', { name: deleted.text }));
  await settle(500);
  await ask();
  const answer = holdDelete();
  await press(button('Delete'));
  await follow(() => history.back());
  api.readMemory.mockResolvedValue({ ok: true, value: oneMemory('7', { text: TEXT }) });
  await settle(500);
  await press(screen.getByRole('link', { name: TEXT }));
  await settle(500);
  await ask();
  const current = { id: '9', text: 'Drinks coffee', olderVersions: 1, isPinned: false };
  api.deleteMemory.mockResolvedValueOnce(changedMeanwhile(current));
  const older = oneMemory('7', { text: TEXT, state: 'older', newerId: '9' });
  api.readMemory.mockResolvedValue({ ok: true, value: older });
  await press(button('Delete'));
  answer(done);
  await settle();
  expect(description()[0]).toBe('“Drinks coffee”');
});

test('a second question about a memory closes once its first delete is answered', async () => {
  await askFromList();
  const answer = holdDelete();
  await press(button('Delete'));
  await follow(() => history.back());
  await follow(() => history.forward());
  await settle(500);
  await ask();
  api.readMemory.mockResolvedValue(memoryMissing);
  answer(done);
  await settle();
  expect(question()).toBeNull();
  expect(screen.queryByText(TEXT)).toBeNull();
  expect(document.activeElement).toBe(button('All memories'));
});
