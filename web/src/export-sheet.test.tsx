import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ExportSheet } from './export-sheet.tsx';
import { createMemoriesApiFake } from './memories-api-fake.ts';
import type { MemoriesApi } from './memories-types.ts';

type Answer = Awaited<ReturnType<MemoriesApi['exportMemories']>>;

const FAILED = 'The file was not made. Press Make the file to try again.';
const TOO_MUCH =
  'The file was not made: there is too much for one zip. Leave the replaced ones out.';
const READY = 'The file is ready.It stays on no server. Close throws this one away.';
const SAVED = 'Your browser has it.Look for it in the downloads. You can close this.';
const ZIP: Answer = {
  zip: { name: 'gengar-memories-2026-12-30.zip', bytes: new Blob(['invented']) },
};

// The dialog remembers its last change from one test to the next. A browser's clock never goes back,
// so each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;
let api: ReturnType<typeof createMemoriesApiFake>;
let answers: ((answer: Answer) => void)[]; // one for each request, in their order
const heldAddresses = new Set<string>();
const createObjectURL = vi.fn(() => {
  const address = `blob:${createObjectURL.mock.calls.length}`;
  heldAddresses.add(address);
  return address;
});

// jsdom has no modal dialog and no object URLs: these do what the browser does that the sheet
// relies on.
beforeEach(() => {
  vi.useFakeTimers();
  testCount += 1;
  vi.advanceTimersByTime(testCount * LONGER_THAN_A_TEST);
  HTMLDialogElement.prototype.showModal = function show() {
    this.open = true;
    this.querySelector('input')?.focus();
  };
  HTMLDialogElement.prototype.close = function hide() {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL,
      revokeObjectURL: (address: string) => heldAddresses.delete(address),
    }),
  );
  heldAddresses.clear();
  answers = [];
  api = createMemoriesApiFake();
  api.exportMemories.mockImplementation(() => {
    const { promise, resolve } = Promise.withResolvers<Answer>();
    answers.push(resolve);
    return promise;
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function Page() {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      <ExportSheet
        open={isOpen}
        api={api}
        onClose={() => setOpen(false)}
        focusAfterClose={() => null}
      />
    </>
  );
}

async function pass(milliseconds: number) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function choice() {
  return screen.getByRole<HTMLInputElement>('checkbox', {
    name: 'Also the memories that were replaced',
  });
}

function saveLink() {
  return screen.getByRole<HTMLAnchorElement>('link', { name: 'Save the file' });
}

function told() {
  return screen.getByRole('status').textContent;
}

/** Past the pause in which no press counts. */
async function openSheet() {
  button('Opener').focus();
  fireEvent.click(button('Opener'));
  await pass(400);
}

async function openFromPage() {
  const view = render(
    <StrictMode>
      <Page />
    </StrictMode>,
  );
  await openSheet();
  return view;
}

function press(name: string) {
  button(name).focus();
  fireEvent.click(button(name));
}

async function answer(outcome: Answer) {
  answers.at(-1)?.(outcome);
  await pass(0);
}

async function makeFile() {
  press('Make the file');
  await answer(ZIP);
  await pass(400);
}

function requestSignal() {
  return api.exportMemories.mock.lastCall?.[1];
}

test('the sheet says what the file is, and starts without the replaced ones', async () => {
  await openFromPage();
  const sheet = screen.getByRole('dialog', { name: 'Export as md' });
  expect(screen.getByRole('heading', { level: 2, name: 'Export as md' })).toBeDefined();
  const sentences =
    'All your memories in one zip, with a Markdown file for each topic and an index. It is a copy to read and keep. Gengar never reads it back.';
  expect(screen.getByText(sentences).id).toBe(sheet.getAttribute('aria-describedby'));
  expect(choice().checked).toBe(false);
  expect(sheet.contains(document.activeElement)).toBe(true);
  expect(told()).toBe('');
  const buttons = Array.from(sheet.querySelectorAll('button'), ({ textContent }) => textContent);
  expect(buttons).toEqual(['Close', 'Make the file']);
  press('Close');
  await pass(0);
  expect(document.activeElement).toBe(button('Opener'));
  expect(api.exportMemories).not.toHaveBeenCalled();
});

test('while the file is made the button says so after 200 ms, and nothing starts another', async () => {
  await openFromPage();
  fireEvent.click(choice());
  press('Make the file');
  expect(api.exportMemories).toHaveBeenCalledExactlyOnceWith(true, expect.any(AbortSignal));
  await pass(199);
  expect(button('Make the file')).toBeDefined();
  expect(told()).toBe('');
  await pass(1);
  expect(told()).toBe('Making the file');
  await pass(1000);
  press('Making the file');
  fireEvent.click(choice());
  expect(choice().checked).toBe(true);
  expect(document.activeElement).toBe(button('Making the file'));
  expect(api.exportMemories).toHaveBeenCalledOnce();
});

test('a made file is told, and its link takes the focus and a press after 400 ms', async () => {
  await openFromPage();
  press('Make the file');
  await pass(200);
  await answer(ZIP);
  expect(told()).toBe(READY);
  expect(createObjectURL).toHaveBeenCalledExactlyOnceWith('zip' in ZIP && ZIP.zip.bytes);
  expect(saveLink().getAttribute('href')).toBe('blob:1');
  expect(saveLink().download).toBe('gengar-memories-2026-12-30.zip');
  expect(document.activeElement).toBe(saveLink());
  expect(screen.queryByRole('button', { name: /file/ })).toBeNull();
  await pass(399);
  expect(fireEvent.click(saveLink())).toBe(false);
  expect(told()).toBe(READY);
  await pass(1);
  expect(fireEvent.click(saveLink())).toBe(true);
  expect(told()).toBe(SAVED);
});

test('a saved file can be saved again, and a new one is told from its start', async () => {
  await openFromPage();
  await makeFile();
  fireEvent.click(saveLink());
  // Heard once: a second save changes nothing in what a screen reader follows.
  const changes = new MutationObserver(() => {});
  changes.observe(screen.getByRole('status'), {
    childList: true,
    characterData: true,
    subtree: true,
  });
  expect(fireEvent.click(saveLink())).toBe(true);
  expect(changes.takeRecords()).toEqual([]);
  expect(document.querySelector('a')?.href).toBe('blob:1');
  fireEvent.click(choice());
  expect(told()).toBe('');
  await pass(400);
  await makeFile();
  expect(told()).toBe(READY);
});

test('a made file does not take the focus from Close', async () => {
  await openFromPage();
  press('Make the file');
  button('Close').focus();
  await answer(ZIP);
  expect(document.activeElement).toBe(button('Close'));
});

test.each<[string, boolean, Answer, string]>([
  ['failed', false, { problem: 'failed' }, FAILED],
  ['too much, with the replaced ones', true, { problem: 'too-much' }, TOO_MUCH],
  ['too much, without them', false, { problem: 'too-much' }, FAILED],
])('%s: the sentence, and one press tries again', async (_, withReplaced, outcome, sentence) => {
  await openFromPage();
  if (withReplaced) fireEvent.click(choice());
  press('Make the file');
  await answer(outcome);
  expect(told()).toBe(sentence);
  expect(document.activeElement).toBe(button('Make the file'));
  // The second tap of a double tap, whose first one was answered at once.
  await pass(399);
  press('Make the file');
  await pass(60_000);
  expect(api.exportMemories).toHaveBeenCalledOnce();
  press('Make the file');
  expect(api.exportMemories).toHaveBeenCalledTimes(2);
  // Emptied first, so that the same sentence is heard anew.
  expect(told()).toBe('');
  await answer(ZIP);
  expect(told()).toBe(READY);
});

test('an ended login is told in the sheet, with the way back in', async () => {
  await openFromPage();
  press('Make the file');
  await answer({ problem: 'login-ended' });
  // The filled button would only say the same again.
  expect(button('Make the file').className).toContain('quiet-button');
  expect(screen.getByRole('status').querySelector('p')?.textContent).toBe('Your login has ended.');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(button('Log in again')).toBeDefined();
  await pass(400);
  press('Make the file');
  expect(api.exportMemories).toHaveBeenCalledTimes(2);
});

test('another choice throws the made file away, and its button takes a press after 400 ms', async () => {
  await openFromPage();
  await makeFile();
  choice().focus();
  fireEvent.click(choice());
  expect(heldAddresses.size).toBe(0);
  expect(screen.queryByRole('link')).toBeNull();
  expect(told()).toBe('');
  expect(document.activeElement).toBe(choice());
  await pass(399);
  press('Make the file');
  expect(api.exportMemories).toHaveBeenCalledOnce();
  await pass(1);
  press('Make the file');
  expect(api.exportMemories).toHaveBeenLastCalledWith(true, expect.any(AbortSignal));
});

const WAYS_OUT: [string, (view: ReturnType<typeof render>) => void][] = [
  ['Close', () => press('Close')],
  // What the browser does for Escape.
  ['Escape', () => screen.getByRole<HTMLDialogElement>('dialog').close()],
  ['leaving the page', (view) => view.unmount()],
];

describe.each(WAYS_OUT)('%s', (_, leave) => {
  test('the object address is freed', async () => {
    const view = await openFromPage();
    await makeFile();
    expect(heldAddresses.size).toBe(1);
    leave(view);
    await pass(0);
    expect(heldAddresses.size).toBe(0);
  });

  test('ends the request, and an answer after Close is thrown away', async () => {
    const view = await openFromPage();
    press('Make the file');
    expect(requestSignal()?.aborted).toBe(false);
    leave(view);
    await pass(0);
    expect(requestSignal()?.aborted).toBe(true);
    await answer(ZIP);
    await pass(60_000);
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(api.exportMemories).toHaveBeenCalledOnce();
  });
});

test('opened again, the sheet starts fresh, and an answer from before says nothing', async () => {
  await openFromPage();
  fireEvent.click(choice());
  press('Make the file');
  await pass(200);
  press('Close');
  await pass(400);
  await openSheet();
  expect(told()).toBe('');
  expect(choice().checked).toBe(false);
  await answer(ZIP);
  expect(told()).toBe('');
  await makeFile();
  press('Close');
  // While it moves out it stays as it was.
  expect(document.querySelector('[role="status"]')?.textContent).toBe(READY);
  await pass(400);
  await openSheet();
  expect(told()).toBe('');
  expect(button('Make the file')).toBeDefined();
});

// jsdom has no layout, so this reads the stylesheet itself.
test('from the desktop width on the sheet is a panel under its button', () => {
  const styles = readFileSync(join(import.meta.dirname, 'export-sheet.css'), 'utf8');
  const wide = styles.split('@media (min-width: 56.25em)')[1];
  expect(wide).toMatch(/\.all-memories-export\[aria-expanded="true"\] \{\s*anchor-name: --export/);
  expect(wide).toMatch(/\.export-sheet \{[^}]*inset: anchor\(bottom\) anchor\(right\) auto auto;/);
});
