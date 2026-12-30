import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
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
import { createVisits, MemoriesPage, returnToOpened } from './memories-page.tsx';
import type { OneMemory as Memory } from './memories-types.ts';
import type { Answer } from './types.ts';

const TEXT = 'Drinks tea without milk';
const TYPED = 'Drinks tea with lemon';
const TRY_AGAIN = 'Not saved. Press Save correction to try again.';
const DELETED = 'Not saved: this memory was deleted meanwhile.';
const SECRET = 'Not saved: the text holds a password, and secrets are never kept as a memory.';
const SAME_TEXT = 'Not saved: another memory already says this.';
const CHANGED =
  'Not saved: this memory was changed since you opened it. It now says “Drinks coffee”. Save correction puts your text in its place.';
const changed = replacedMeanwhile({ id: '9', text: 'Drinks coffee', isPinned: true });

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

/** The server once memory 7 was corrected. */
function serverHasCorrected() {
  const history = [{ what: 'corrected' as const, at: '2026-06-09T14:05:00.000Z', before: [TEXT] }];
  serverHas(
    oneMemory('7', { text: TEXT, state: 'older', newerId: '12', history }),
    oneMemory('12', { text: TYPED, olderVersions: 1, history }),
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

function expectCorrected() {
  expect(document.location.pathname).toBe('/memories/12');
  expect(noField()).toBe(true);
  expect(screen.getAllByRole('heading', { level: 2 })[0]?.textContent).toBe(TYPED);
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
  ['a lost answer', noConnection, TRY_AGAIN],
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
  await save(changed);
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
  expect(problem()).toContain(
    'Not saved: your login has ended. Copy your text first, since logging in again drops it.',
  );
  expect(button('Log in again')).toBeDefined();
  expect(field().value).toBe(TYPED);
  // The page would load anew for it, and lose what was typed.
  expect(onLoginEnded).not.toHaveBeenCalled();
});

test('a memory that a read finds deleted leaves only Cancel, and what was typed', async () => {
  await openField(TYPED);
  serverHas();
  act(() => visits.openMemory?.forget('7'));
  await settle();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(problem()).toBe(DELETED);
  expect(field().value).toBe(TYPED);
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
