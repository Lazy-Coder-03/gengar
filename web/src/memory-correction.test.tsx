import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useChatAddress } from './chat-address.ts';
import {
  allMemories,
  correctedGone,
  correctionRefused,
  createMemoriesApiFake,
  loginEnded,
  memoryMissing,
  memoryRow,
  noConnection,
  oneMemory,
  replacedMeanwhile,
} from './memories-api-fake.ts';
import { createVisits, forgetMemories, MemoriesPage, returnToOpened } from './memories-page.tsx';
import type { HistoryEntry, OneMemory as Memory } from './memories-types.ts';
import { noteNewerVersion } from './memory-correction.tsx';
import type { Answer } from './types.ts';

const TEXT = 'Drinks tea without milk';
const TYPED = 'Drinks tea with lemon';
const TRY_AGAIN = 'Not saved. Press Save correction to try again.';
const HINT = 'One line. The old text stays in the history.';
const KEPT_HINT = 'Not saved yet. This is what you typed before.';
const NOT_KNOWN = 'Whether it was saved is not known.';
const LATER = '2026-06-09T14:05:00.000Z';
const LOGIN_ENDED =
  'Not saved: your login has ended. Copy your text first, since logging in again drops it.';
const DELETED = 'Not saved: this memory was deleted meanwhile.';
const SECRET = 'Not saved: the text holds a password, and secrets are never kept as a memory.';
const SAME_TEXT = 'Not saved: another memory already says this.';
const CHANGED =
  'Not saved: this memory was changed since you opened it. It now says “Drinks coffee”. Save correction puts your text in its place.';
const changed = replacedMeanwhile({ id: '9', text: 'Drinks coffee', isPinned: true });
const failed: Answer<never> = {
  ok: false,
  failure: { kind: 'refused', status: 500, sentence: 'The server answered 500' },
};

let api: ReturnType<typeof createMemoriesApiFake>;
let visits: ReturnType<typeof createVisits>;
const say = vi.fn();
const onLoginEnded = vi.fn();
const scrollIntoView = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  api = createMemoriesApiFake();
  visits = createVisits();
  api.readMemories.mockResolvedValue(
    allMemories([memoryRow('8'), memoryRow('7', { text: TEXT }), memoryRow('6')]),
  );
  serverHas(oneMemory('7', { text: TEXT }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

/** Every read of one memory finds one of these. */
function serverHas(...memories: Memory[]) {
  api.readMemory.mockImplementation(async (id) => {
    const memory = memories.find((one) => one.id === id);
    return memory ? { ok: true, value: memory } : memoryMissing;
  });
}

function correctedEntry(before: string, at = LATER): HistoryEntry {
  return { what: 'corrected', at, before: [before] };
}

/** The server once memory 7 was corrected. */
function serverHasCorrected(text = TYPED, history = [correctedEntry(TEXT)]) {
  serverHas(
    oneMemory('7', { text: TEXT, state: 'older', newerId: '12', history }),
    oneMemory('12', { text, olderVersions: 1, history }),
  );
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
      onOpenAll={() => replaceMemories({ view: 'auto' })}
      onOpenMemory={(memoryId, options) =>
        options?.replacesStep ? replaceMemories({ memoryId }) : openMemory(memoryId)
      }
      onOpenChat={() => {}}
    />
  );
}

async function settle(milliseconds = 0) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

async function press(element: HTMLElement) {
  fireEvent.click(element);
  await settle();
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function field() {
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'What Gengar should remember' });
}

function noField() {
  return screen.queryByRole('textbox') === null;
}

function type(text: string) {
  fireEvent.change(field(), { target: { value: text } });
}

function problem() {
  return screen.getByRole('alert').textContent;
}

/** The line under the field, as a screen reader finds it. */
function hint() {
  const [id = ''] = field().getAttribute('aria-describedby')?.split(' ') ?? [];
  return document.getElementById(id)?.textContent;
}

function canSave() {
  return button('Save correction').getAttribute('aria-disabled') === 'false';
}

/** Opens memory 7 and its field, whose buttons then count a press. */
async function openField(typed?: string) {
  history.pushState(null, '', '/memories/7');
  render(<Page />, { wrapper: StrictMode });
  await settle();
  await settle(500);
  button('Correct').focus();
  await press(button('Correct'));
  await settle(400);
  if (typed !== undefined) type(typed);
}

/** Types another text and presses Save correction, which gets this answer. */
async function save(answer: Answer<string>, typed = TYPED) {
  await openField(typed);
  api.correctMemory.mockResolvedValueOnce(answer);
  await press(button('Save correction'));
}

async function saveAgain(answer: Answer<string>) {
  await settle(400);
  api.correctMemory.mockResolvedValueOnce(answer);
  await press(button('Save correction'));
}

function expectCorrected(text = TYPED) {
  expect(document.location.pathname).toBe('/memories/12');
  expect(noField()).toBe(true);
  expect(screen.getAllByRole('heading', { level: 2 })[0]?.textContent).toBe(text);
  expect(say).toHaveBeenLastCalledWith('Corrected.');
}

test('Correct puts a field with the text in the place of the text and its buttons', async () => {
  await openField();
  expect(field().value).toBe(TEXT);
  expect(document.activeElement).toBe(field());
  expect([field().selectionStart, field().selectionEnd]).toEqual([TEXT.length, TEXT.length]);
  expect(screen.queryByRole('heading', { name: TEXT })).toBeNull();
  // Neither the pin nor the delete goes on beside an open field.
  const names = screen.getAllByRole('button').map(({ textContent }) => textContent);
  expect(names).toEqual(['All memories', 'Cancel', 'Save correction']);
  expect(screen.getByText('One line. The old text stays in the history.')).toBeDefined();
  expect(screen.getByText('23 of 300')).toBeDefined();
});

test('no press counts for 400 ms, and steady ones start the time anew', async () => {
  await openField();
  await press(button('Cancel'));
  await press(button('Correct'));
  await settle(400);
  await press(button('Correct'));
  for (let taps = 0; taps < 4; taps += 1) {
    await press(button('Cancel'));
    await settle(200);
  }
  expect(noField()).toBe(false);
  await settle(200);
  await press(button('Cancel'));
  expect(noField()).toBe(true);
});

test.each([
  ['Enter', {}, 1],
  ['the Enter of an input method', { isComposing: true }, 0],
  ['that Enter in Safari', { keyCode: 229 }, 0],
  ['a held Enter', { repeat: true }, 0],
])('%s saves %o: %i', async (_, how, times) => {
  await openField(TYPED);
  fireEvent.keyDown(field(), { key: 'Enter', ...how });
  await settle();
  expect(api.correctMemory).toHaveBeenCalledTimes(times);
  if (times === 1) expect(api.correctMemory).toHaveBeenCalledWith('7', TYPED);
});

test('Enter with nothing to save makes no line', async () => {
  await openField();
  const enter = createEvent.keyDown(field(), { key: 'Enter' });
  fireEvent(field(), enter);
  expect(enter.defaultPrevented).toBe(true);
  expect(api.correctMemory).not.toHaveBeenCalled();
});

test('a line break that is pasted becomes a blank, and the caret stays behind it', async () => {
  await openField();
  const target = { value: 'Drinks tea\nand coffee', selectionStart: 11, selectionEnd: 11 };
  fireEvent.change(field(), { target });
  expect(field().value).toBe('Drinks tea and coffee');
  expect(field().selectionStart).toBe(11);
});

test.each([
  ['the same text', TEXT, false, '23 of 300'],
  ['only blanks more', `  ${TEXT} `, false, '23 of 300'],
  ['nothing', '  ', false, '0 of 300'],
  ['300 characters', 'a'.repeat(300), true, '300 of 300'],
  ['301 characters', 'a'.repeat(301), false, '1 character too many.'],
  ['312 characters', 'a'.repeat(312), false, '12 characters too many.'],
])('%s can be saved or not', async (_, typed, isAllowed, count) => {
  await openField(typed);
  expect(canSave()).toBe(isAllowed);
  expect(screen.getByText(count)).toBeDefined();
  expect(field().getAttribute('aria-invalid')).toBe(String(typed.length > 300));
  await press(button('Save correction'));
  expect(api.correctMemory).toHaveBeenCalledTimes(isAllowed ? 1 : 0);
});

test('while it saves the field takes no typing, and nothing closes it or sends again', async () => {
  await openField(TYPED);
  api.correctMemory.mockReturnValue(new Promise(() => {}));
  await press(button('Save correction'));
  expect(field().readOnly).toBe(true);
  await settle(199);
  expect(button('Save correction').getAttribute('aria-disabled')).toBe('true');
  await settle(1);
  await settle(400);
  await press(button('Saving'));
  await press(button('Cancel'));
  fireEvent.keyDown(field(), { key: 'Enter' });
  fireEvent.keyDown(field(), { key: 'Escape' });
  await settle();
  expect(field().value).toBe(TYPED);
  expect(api.correctMemory).toHaveBeenCalledOnce();
});

test('a saved correction', async () => {
  await openField(`  ${TYPED} `);
  const steps = history.length;
  // Until the read, the page shows what it knows.
  api.readMemory.mockReturnValue(new Promise(() => {}));
  const page = screen.getByRole('group', { name: 'Memory' });
  await press(button('Save correction'));
  // A new page would fade in as a whole.
  expect(screen.getByRole('group', { name: 'Memory' })).toBe(page);
  expect(api.correctMemory).toHaveBeenCalledExactlyOnceWith('7', TYPED);
  expectCorrected();
  expect(history.length).toBe(steps);
  const text = screen.getByRole('heading', { name: TYPED });
  expect(document.activeElement).toBe(text);
  expect(text.hasAttribute('data-corrected')).toBe(true);
  expect(screen.getByText('Where it came from')).toBeDefined();
  await settle(1000);
  expect(say).toHaveBeenLastCalledWith('Corrected.');
  expect(api.readMemory).toHaveBeenLastCalledWith('12');
  await press(button('Correct'));
  fireEvent.keyDown(field(), { key: 'Escape' });
  // Nothing was corrected now, so nothing fades in.
  expect(document.querySelector('[data-corrected]')).toBeNull();
});

test('Cancel puts everything back', async () => {
  await openField(TYPED);
  const reads = api.readMemory.mock.calls.length;
  await press(button('Cancel'));
  expect(screen.getByRole('heading', { name: TEXT })).toBeDefined();
  expect(document.activeElement).toBe(button('Correct'));
  expect(button('Delete this memory')).toBeDefined();
  // A second tap would reach the button that came in its place.
  await press(button('Correct'));
  await press(button(`Pin ${TEXT}`));
  expect(noField()).toBe(true);
  expect(api.setMemoryPinned).not.toHaveBeenCalled();
  await settle(400);
  await press(button('Correct'));
  expect(field().value).toBe(TEXT);
  fireEvent.keyDown(field(), { key: 'Escape', isComposing: true });
  expect(noField()).toBe(false);
  fireEvent.keyDown(field(), { key: 'Escape' });
  expect(document.activeElement).toBe(button('Correct'));
  expect(api.correctMemory).not.toHaveBeenCalled();
  expect(api.readMemory).toHaveBeenCalledTimes(reads);
});

test('Correct waits for a pin that is being saved, whose words come once', async () => {
  await openField();
  await press(button('Cancel'));
  await settle(400);
  const pin = Promise.withResolvers<Answer<undefined>>();
  api.setMemoryPinned.mockReturnValueOnce(pin.promise);
  await press(button(`Pin ${TEXT}`));
  expect(button('Correct').getAttribute('aria-disabled')).toBe('true');
  await press(button('Correct'));
  expect(noField()).toBe(true);
  pin.resolve({ ok: true, value: undefined });
  await settle(400);
  await press(button('Correct'));
  await settle(400);
  await press(button('Cancel'));
  expect(say.mock.calls.filter(([words]) => words === 'Pinned.')).toHaveLength(1);
});

test.each([
  ['a secret', correctionRefused('secret', SECRET), SECRET],
  ['a text that another memory has', correctionRefused('same_text', SAME_TEXT), SAME_TEXT],
  ['a refusal for another reason', correctionRefused('other', 'No'), TRY_AGAIN],
])('%s is told with what was typed kept', async (_, answer, sentence) => {
  await save(answer);
  expect(problem()).toBe(sentence);
  expect(field().value).toBe(TYPED);
  expect(field().readOnly).toBe(false);
  expect(api.readMemory).not.toHaveBeenCalledWith('12');
  await press(button('Save correction'));
  expect(api.correctMemory).toHaveBeenCalledOnce();
  serverHasCorrected();
  await saveAgain({ ok: true, value: '12' });
  expectCorrected();
});

test('a correction of a changed memory shows its text, and the next press names it', async () => {
  await openField(TYPED);
  api.readMemory.mockClear();
  api.correctMemory.mockResolvedValueOnce(changed);
  await press(button('Save correction'));
  // No answer was lost, so there is nothing to look at.
  expect(api.readMemory).not.toHaveBeenCalled();
  expect(problem()).toBe(CHANGED);
  expect(field().value).toBe(TYPED);
  // The text is in sight and no Enter sends before the owner goes on.
  expect(document.activeElement).toBe(screen.getByRole('alert'));
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByRole('alert'));
  await press(button('Save correction'));
  expect(api.correctMemory).toHaveBeenCalledOnce();
  serverHasCorrected();
  await saveAgain({ ok: true, value: '12' });
  expect(api.correctMemory).toHaveBeenLastCalledWith('9', TYPED);
  expectCorrected();
});

test('after a changed memory the first text can be saved, and Cancel reads the page anew', async () => {
  await save(changed);
  type(TEXT);
  expect(canSave()).toBe(true);
  serverHas(oneMemory('7', { text: TEXT, state: 'older', newerId: '9' }));
  await settle(400);
  await press(button('Cancel'));
  expect(button('Show the newer one')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Correct' })).toBeNull();
});

test.each([
  ['a correction refused with no current memory', replacedMeanwhile(null)],
  ['a correction of a deleted memory', correctedGone],
])('%s leaves only Cancel, which leads to all memories', async (_, answer) => {
  await openField(TYPED);
  serverHas();
  api.correctMemory.mockResolvedValueOnce(answer);
  button('Save correction').focus();
  await press(button('Save correction'));
  await settle(400);
  expect(problem()).toBe(DELETED);
  expect(field().value).toBe(TYPED);
  expect(screen.queryByRole('button', { name: 'Save correction' })).toBeNull();
  expect(document.activeElement).toBe(button('Cancel'));
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(api.correctMemory).toHaveBeenCalledOnce();
  await press(button('Cancel'));
  expect(document.location.pathname).toBe('/memories');
});

test.each([
  [
    'a change of the text after a refused one empties the alert',
    correctionRefused('secret', SECRET),
    '',
  ],
  ['a change of the text after another failure leaves the sentence', noConnection, TRY_AGAIN],
])('%s', async (_, answer, left) => {
  await save(answer);
  await settle(400);
  type('Drinks water');
  expect(problem()).toBe(left);
  await press(button('Save correction'));
  // The buttons moved with the sentence.
  expect(api.correctMemory).toHaveBeenCalledTimes(left === '' ? 1 : 2);
});

test('a correction after the login ended', async () => {
  await save(loginEnded);
  expect(problem()).toContain(LOGIN_ENDED);
  expect(button('Log in again')).toBeDefined();
  expect(field().value).toBe(TYPED);
  // The page does not load anew over what was typed.
  expect(onLoginEnded).toHaveBeenCalledOnce();
});

test.each([
  ['no connection', noConnection],
  ['an error of the server', failed],
])('a correction whose answer was lost was saved: %s', async (_, answer) => {
  await openField(TYPED);
  serverHasCorrected();
  api.readMemory.mockClear();
  api.correctMemory.mockResolvedValueOnce(answer);
  await press(button('Save correction'));
  expect(api.readMemory.mock.calls.filter(([id]) => id === '7')).toHaveLength(1);
  expectCorrected();
  expect(api.correctMemory).toHaveBeenCalledOnce();
});

// The server cleans what it stores.
const CLEANED = 'Tea ‹3 cups› a day';
const typedForCleaned = ['Tea <3 cups> a day', 'Tea ＜3  cups﹥ a\u200b\u00a0day'];

test.each(typedForCleaned)('a lost answer and a cleaned text: %s', async (typed) => {
  await openField(typed);
  serverHasCorrected(CLEANED);
  api.correctMemory.mockResolvedValueOnce(noConnection);
  await press(button('Save correction'));
  expectCorrected(CLEANED);
});

test.each(typedForCleaned)(
  'a stored text that was cleaned is not kept as typed: %s',
  async (typed) => {
    await openField(typed);
    api.readMemory.mockResolvedValue(noConnection);
    api.correctMemory.mockResolvedValueOnce(noConnection);
    await press(button('Save correction'));
    serverHas(oneMemory('12', { placeId: '7', text: CLEANED }));
    await lookAgain('12');
    expect(await reopenField()).toBe(CLEANED);
    expect(hint()).toBe(HINT);
  },
);

describe('a text that differs by a joiner alone', () => {
  const stored = 'नमस्ते कहता है';
  const typed = 'नमस्\u200cते कहता है';

  test('is kept as typed', async () => {
    await openField(typed);
    api.readMemory.mockResolvedValue(noConnection);
    api.correctMemory.mockResolvedValueOnce(noConnection);
    await press(button('Save correction'));
    serverHas(oneMemory('7', { text: stored }));
    await lookAgain();
    expect(await reopenField()).toBe(typed);
  });

  test('is not told as saved after a lost answer', async () => {
    await openField(typed);
    serverHasCorrected(stored);
    api.correctMemory.mockResolvedValueOnce(noConnection);
    await press(button('Save correction'));
    expect(problem()).toContain(`“${stored}”`);
    expect(field().value).toBe(typed);
  });
});

test.each([
  ['another device corrected it', [correctedEntry(TEXT)]],
  ['a chat changed it', []],
])('a lost correction that never arrived is not told as saved when %s', async (_, history) => {
  await openField(TYPED);
  serverHas(
    oneMemory('7', { text: TEXT, state: 'older', newerId: '9', history }),
    oneMemory('9', { text: 'Drinks coffee', history }),
  );
  api.correctMemory.mockResolvedValueOnce(noConnection);
  await press(button('Save correction'));
  expect(problem()).toBe(CHANGED);
  expect(field().value).toBe(TYPED);
  expect(say).not.toHaveBeenCalledWith('Corrected.');
  await saveAgain({ ok: true, value: '12' });
  expect(api.correctMemory).toHaveBeenLastCalledWith('9', TYPED);
});

test.each([
  ['is as it was', oneMemory('7', { text: TEXT }), TRY_AGAIN],
  [
    'has a newer version that is gone',
    oneMemory('7', { text: TEXT, state: 'older', history: [correctedEntry(TEXT)] }),
    DELETED,
  ],
])('a correction whose answer was lost was not saved: the memory %s', async (_, now, words) => {
  await openField(TYPED);
  serverHas(now);
  api.correctMemory.mockResolvedValueOnce(noConnection);
  await press(button('Save correction'));
  expect(problem()).toBe(words);
  expect(field().value).toBe(TYPED);
  expect(api.correctMemory).toHaveBeenCalledOnce();
});

test.each([
  [noConnection, NOT_KNOWN],
  [loginEnded, `${LOGIN_ENDED}Log in again`],
  [memoryMissing, DELETED],
])('a correction whose answer was lost, and whose read fails', async (read, words) => {
  await openField(TYPED);
  api.readMemory.mockResolvedValue(read);
  api.correctMemory.mockResolvedValueOnce(noConnection);
  await press(button('Save correction'));
  expect(problem()).toBe(words);
  // Of a memory that is gone nothing typed stays.
  expect(visits.lostCorrectionsOn.size).toBe(words === DELETED ? 0 : 1);
});

test.each([
  ['has the typed text, which was saved', TYPED],
  ['has another text', 'Drinks coffee'],
])('a refusal after a lost answer tells it: the memory %s', async (_, text) => {
  await openField(TYPED);
  api.readMemory.mockResolvedValue(noConnection);
  api.correctMemory.mockResolvedValueOnce(noConnection);
  await press(button('Save correction'));
  expect(problem()).toBe(NOT_KNOWN);
  serverHasCorrected(text);
  await saveAgain(replacedMeanwhile({ id: '12', text, isPinned: false }));
  if (text === TYPED) expectCorrected();
  else expect(problem()).toBe(CHANGED);
});

test('the second of two texts whose answers were lost is told as saved when it was', async () => {
  await openField(TYPED);
  api.readMemory.mockResolvedValue(noConnection);
  api.correctMemory.mockResolvedValueOnce(noConnection);
  await press(button('Save correction'));
  type('Drinks water');
  await saveAgain(noConnection);
  expect(problem()).toBe(NOT_KNOWN);
  serverHasCorrected('Drinks water');
  await saveAgain(replacedMeanwhile({ id: '12', text: 'Drinks water', isPinned: false }));
  expectCorrected('Drinks water');
});

test('another text after a lost answer is not told as saved', async () => {
  await openField(TYPED);
  api.readMemory.mockResolvedValue(noConnection);
  api.correctMemory.mockResolvedValueOnce(noConnection);
  await press(button('Save correction'));
  serverHasCorrected();
  type('Drinks water');
  // The first correction is stored, and the answer to this one is lost as well.
  await saveAgain(noConnection);
  expect(problem()).toContain(`It now says “${TYPED}”.`);
  expect(field().value).toBe('Drinks water');
  await saveAgain({ ok: true, value: '13' });
  expect(api.correctMemory).toHaveBeenLastCalledWith('12', 'Drinks water');
});

test('nothing of the typed text stays after a lost answer and Cancel', async () => {
  await openField(TYPED);
  api.readMemory.mockResolvedValue(noConnection);
  api.correctMemory.mockResolvedValueOnce(noConnection);
  await press(button('Save correction'));
  await settle(400);
  await press(button('Cancel'));
  const { lostCorrectionsOn, keptTexts } = visits;
  expect(JSON.stringify([[...lostCorrectionsOn], [...keptTexts]])).toBe('[["7"],[]]');
});

test('Cancel after an unknown outcome reads the page anew', async () => {
  await openField(TYPED);
  api.readMemory.mockResolvedValue(noConnection);
  api.correctMemory.mockResolvedValueOnce(noConnection);
  await press(button('Save correction'));
  await settle(400);
  await press(button('Cancel'));
  expect(screen.getByRole('alert').textContent).toContain('This memory did not load.');
});

test('a memory that a read finds deleted leaves only Cancel, and what was typed', async () => {
  await openField(TYPED);
  serverHas();
  act(() => visits.openMemory?.forget('7'));
  await settle();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(problem()).toBe(DELETED);
  expect(field().value).toBe(TYPED);
  // Nothing brings that text back, or what is typed over it.
  type('Drinks water');
  expect(visits.keptTexts.size).toBe(0);
});

// jsdom has no layout, so this reads the stylesheets themselves.
test('the buttons are 48 high, the figures tabular, and the new text fades in', () => {
  const read = (name: string) => readFileSync(join(import.meta.dirname, name), 'utf8');
  const styles = read('memory-correction.css');
  expect(styles).toMatch(/\.memory-correction-button \{[^}]*min-height: max\(48px,/);
  expect(styles).toMatch(/> \.memory-correction-count \{\s*margin-left: auto;[^}]*tabular-nums;/);
  expect(read('one-memory.css')).toContain(
    'animation: one-memory-text-fade var(--motion-feedback);',
  );
});

/** Leaves the page of memory 7, and opens the memory at this address in the same tab. */
async function lookAgain(id = '7') {
  cleanup();
  history.replaceState(null, '', `/memories/${id}`);
  render(<Page />, { wrapper: StrictMode });
  await settle();
  await settle(500);
}

async function reopenField() {
  await press(button('Correct'));
  await settle(400);
  return field().value;
}

test('Correct opens with a kept text', async () => {
  await openField(`${TYPED} `);
  await lookAgain();
  expect(noField()).toBe(true);
  expect(await reopenField()).toBe(`${TYPED} `);
  expect(document.activeElement).toBe(field());
  expect(field().selectionStart).toBe(TYPED.length + 1);
  expect(screen.getByText('21 of 300')).toBeDefined();
  expect(problem()).toBe('');
  expect(hint()).toBe(KEPT_HINT);
  await press(button('Save correction'));
  expect(api.correctMemory).toHaveBeenCalledExactlyOnceWith('7', TYPED);
});

test('a kept text is told as not saved until it is changed or something is said of it', async () => {
  await openField(TYPED);
  expect(hint()).toBe(HINT);
  await lookAgain();
  await reopenField();
  expect(hint()).toBe(KEPT_HINT);
  await saveAgain(failed);
  expect(problem()).toBe(TRY_AGAIN);
  expect(hint()).toBe(HINT);
  await lookAgain();
  await reopenField();
  expect(hint()).toBe(KEPT_HINT);
  type(`${TYPED} `);
  expect(hint()).toBe(HINT);
});

test('a text that was put back is not kept', async () => {
  await openField(TYPED);
  expect(visits.keptTexts.size).toBe(1);
  type(`${TEXT} `);
  expect(visits.keptTexts.size).toBe(0);
});

test('a field over a version that a read finds replaced closes, and its text goes over', async () => {
  await openField();
  await press(button('Cancel'));
  const read = Promise.withResolvers<Answer<Memory>>();
  api.readMemory.mockReturnValue(read.promise);
  await lookAgain();
  await press(button('Correct'));
  type(TYPED);
  serverHas(oneMemory('9', { text: 'Drinks coffee' }));
  const older = oneMemory('7', { text: TEXT, state: 'older', newerId: '9' });
  read.resolve({ ok: true, value: older });
  await settle();
  expect(noField()).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Memory' }));
  await press(button('Show the newer one'));
  await settle(400);
  expect(await reopenField()).toBe(TYPED);
  expect(problem()).toBe(CHANGED);
  // The sentence tells it.
  expect(hint()).toBe(HINT);
  type('Drinks water');
  await lookAgain('9');
  expect(await reopenField()).toBe('Drinks water');
  expect(problem()).toBe(CHANGED);
});

test.each([
  ['a list without its memory drops', [memoryRow('8')], 1, TEXT],
  ['a list that leaves some out keeps', [memoryRow('8')], 2, TYPED],
  ['a list with a newer version keeps', [memoryRow('11', { placeId: '7' })], 1, TYPED],
  ['a list with the one that it joined keeps', [memoryRow('9', { placeId: '3' })], 1, TYPED],
])('after a deleted chat %s what was typed', async (_, rows, count, expected) => {
  await openField(TYPED);
  noteNewerVersion(visits.keptTexts, '7', '9');
  cleanup();
  forgetMemories(visits);
  api.readMemories.mockResolvedValue(allMemories(rows, count));
  history.replaceState(null, '', '/memories/list');
  render(<Page />, { wrapper: StrictMode });
  await settle();
  await lookAgain();
  expect(await reopenField()).toBe(expected);
});

test('a pin that finds its memory gone drops what was typed', async () => {
  await openField(TYPED);
  api.setMemoryPinned.mockResolvedValue(memoryMissing);
  serverHas();
  cleanup();
  history.replaceState(null, '', '/memories/list');
  render(<Page />, { wrapper: StrictMode });
  await settle();
  await settle(500);
  await press(button(`Pin ${TEXT}`));
  expect(visits.keptTexts.size).toBe(0);
});

test('an older version without a newer one drops what was typed', async () => {
  await openField(TYPED);
  serverHas(oneMemory('7', { text: TEXT, state: 'older' }));
  await lookAgain();
  expect(visits.keptTexts.size).toBe(0);
});

const olderOfJoined = oneMemory('7', { text: TEXT, placeId: '3', state: 'older', newerId: '9' });
const joined = oneMemory('9', { placeId: '3', text: 'Drinks coffee' });
test.each(['a read', 'a pin', 'a lost answer', 'a refusal'])(
  'a text typed for a memory that joined another one is found there, known from %s',
  async (way) => {
    await openField(TYPED);
    if (way === 'a pin') await lookAgain();
    serverHas(olderOfJoined, joined);
    if (way === 'a read') await lookAgain();
    if (way === 'a lost answer') {
      await saveAgain(noConnection);
      type('Drinks water');
      type(TYPED);
    }
    if (way === 'a refusal') {
      await saveAgain(changed);
      // Over another text the first one is a correction too.
      type(TEXT);
      expect(visits.keptTexts.size).toBe(1);
      type(TYPED);
    }
    if (way === 'a pin') {
      api.setMemoryPinned.mockResolvedValue(changed);
      await press(button(`Pin ${TEXT}`));
    }
    await lookAgain('9');
    expect(await reopenField()).toBe(TYPED);
    expect(problem()).toBe(CHANGED);
    await press(button('Cancel'));
    expect(visits.keptTexts.size).toBe(0);
  },
);

test('a text typed for a newer version is found once an undo has brought the older one back', async () => {
  serverHas(oneMemory('9', { placeId: '7', text: 'Drinks coffee' }));
  await lookAgain('9');
  await reopenField();
  type(TYPED);
  serverHas(oneMemory('7', { text: TEXT }));
  await lookAgain('7');
  expect(await reopenField()).toBe(TYPED);
  expect(problem()).toContain(`It now says “${TEXT}”.`);
});

test('a text stays with its memory as others join it and it joins others', async () => {
  serverHas(oneMemory('9', { text: 'Drinks coffee' }));
  await lookAgain('9');
  await reopenField();
  type(TYPED);
  serverHas(oneMemory('9', { placeId: '7', text: 'Drinks coffee' }));
  await lookAgain('9');
  expect(await reopenField()).toBe(TYPED);
  for (const [older, newerId] of [
    ['9', '11'],
    ['11', '13'],
  ] as const) {
    const place = { placeId: '3', text: 'Drinks coffee' };
    serverHas(oneMemory(older, { ...place, state: 'older', newerId }), oneMemory(newerId, place));
    await lookAgain(older);
  }
  await lookAgain('13');
  expect(await reopenField()).toBe(TYPED);
});

test('Cancel leaves a text that the field did not show', async () => {
  await openField(TYPED);
  serverHas(olderOfJoined, joined);
  await lookAgain('9');
  expect(await reopenField()).toBe('Drinks coffee');
  type('Drinks water');
  await press(button('Cancel'));
  await lookAgain('7');
  await lookAgain('9');
  expect(await reopenField()).toBe(TYPED);
});

// The last one: its question drops a click that comes soon after it, also one of a later test.
test('the delete of a newer version drops what was typed for an older one', async () => {
  await openField(TYPED);
  serverHas(oneMemory('9', { placeId: '7', olderVersions: 1 }));
  await lookAgain('9');
  HTMLDialogElement.prototype.showModal = function show() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function hide() {
    this.open = false;
  };
  // This one joined it, and no list tells of either.
  api.readMemories.mockResolvedValue(noConnection);
  visits.keptTexts.set('3', { text: TYPED, versionId: '3', newerId: '9' });
  await press(button('Delete this memory'));
  await settle(850);
  await press(button('Delete'));
  expect(api.deleteMemory).toHaveBeenCalledOnce();
  expect(visits.keptTexts.size).toBe(0);
});
