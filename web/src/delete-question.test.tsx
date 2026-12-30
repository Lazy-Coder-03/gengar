import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { type ComponentProps, StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DeleteQuestion } from './delete-question.tsx';

type QuestionProps = ComponentProps<typeof DeleteQuestion>;

const onDelete = vi.fn();
const onKeep = vi.fn();
const onReadAgain = vi.fn();
const scrollIntoView = vi.fn();

// The dialog remembers its last change from one test to the next. A browser's clock never goes back,
// so each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;
// Where Delete stands on the screen. jsdom has no layout.
let deleteTop = 0;

// jsdom has no modal dialog: these do what the browser does that the question relies on.
beforeEach(() => {
  vi.useFakeTimers();
  testCount += 1;
  vi.advanceTimersByTime(testCount * LONGER_THAN_A_TEST);
  deleteTop = 500;
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  HTMLDialogElement.prototype.showModal = function show() {
    this.open = true;
    this.querySelector('button')?.focus();
  };
  HTMLDialogElement.prototype.close = function hide() {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
  // What stands in a closed dialog has no place yet.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const isHidden = this.closest('dialog')?.open === false;
    return isHidden ? new DOMRect() : new DOMRect(200, deleteTop, 104, 48);
  });
});

afterEach(() => {
  // Taking the question out of the page is a change too, so it belongs on the test's clock.
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

type PageProps = Partial<QuestionProps> & { hasOpener?: boolean };

// The question opens by a press and closes when it is told to keep the chat.
function Page({ hasOpener = true, ...props }: PageProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {hasOpener && (
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
      )}
      <textarea aria-label="Field" />
      <DeleteQuestion
        open={open}
        name="Kite plans"
        extraSentences={[]}
        phase="asking"
        keepWord="Keep"
        memories="read"
        onReadAgain={onReadAgain}
        focusAfterClose={() => screen.queryByRole('textbox', { name: 'Field' })}
        onDelete={onDelete}
        onKeep={() => {
          onKeep();
          setOpen(false);
        }}
        {...props}
      />
    </>
  );
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function question() {
  return document.querySelector('dialog') as HTMLDialogElement;
}

function pass(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function openQuestion(props: PageProps = {}) {
  const view = render(<Page {...props} />, { wrapper: StrictMode });
  button('Open').focus();
  fireEvent.click(button('Open'));
  return view;
}

function openReady(props?: PageProps) {
  const view = openQuestion(props);
  pass(800);
  return view;
}

/** What a browser sends for a finger that goes down on one element and up on another. */
function tap(from: Element, to = from) {
  fireEvent.pointerDown(from);
  fireEvent.pointerUp(to);
  fireEvent.click(to, { detail: 1 });
}

/** A key that goes down, and stays down. Enter clicks the button then, unless it is prevented. */
function holdKey(target: Element, key: string, options: { repeat?: boolean } = {}) {
  const isAllowed = fireEvent.keyDown(target, { key, ...options });
  if (isAllowed && key === 'Enter') fireEvent.click(target);
}

/** A key that comes up. Space clicks the button then, unless it is prevented. */
function releaseKey(target: Element, key: string) {
  const isAllowed = fireEvent.keyUp(target, { key });
  if (isAllowed && key === ' ') fireEvent.click(target);
}

function pressKey(target: Element, key: string) {
  holdKey(target, key);
  releaseKey(target, key);
}

// What the browser does on Escape and on a phone's Back.
function askToClose() {
  const isAllowed = fireEvent(question(), new Event('cancel', { cancelable: true }));
  if (isAllowed) act(() => question().close());
  pass(0);
}

test.each([
  ['Kite plans', 'Delete “Kite plans”?', 'Kite plans'],
  ['x'.repeat(80), `Delete “${'x'.repeat(80)}”?`, 'x'.repeat(80)],
  [undefined, 'Delete this chat?', undefined],
])('the heading names the chat or says this chat: %s', (name, heading, isolated) => {
  openQuestion({ name });
  const dialog = screen.getByRole('alertdialog', { name: heading });
  const shown = within(dialog).getByRole('heading', { level: 2 });
  expect(shown.textContent).toBe(heading);
  // A name from right to left turns nothing around it.
  expect(shown.querySelector('bdi')?.textContent).toBe(isolated);
});

test('a made name stands without quotation marks', () => {
  render(<Page name={undefined} madeName="the chat from 24 December, 09:05" />);
  fireEvent.click(button('Open'));
  const words = 'Delete the chat from 24 December, 09:05?';
  const dialog = screen.getByRole('alertdialog', { name: words });
  expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toBe(words);
});

test('a name of its own stands before a made one', () => {
  render(<Page madeName="the chat from 24 December, 09:05" />);
  fireEvent.click(button('Open'));
  expect(screen.getByRole('alertdialog', { name: 'Delete “Kite plans”?' })).toBeTruthy();
});

test('the sentences are the description', () => {
  openQuestion({
    extraSentences: ['The reply that is running is stopped first.', 'The text goes too.'],
  });
  const description = document.getElementById(question().getAttribute('aria-describedby') ?? '');
  const sentences = [...(description?.querySelectorAll('p') ?? [])];
  expect(sentences.map((sentence) => sentence.textContent)).toEqual([
    'Its messages, files, steps and commands are deleted.',
    'The reply that is running is stopped first.',
    'The text goes too.',
    'Always allowed commands stay. What the chat cost still counts in your credit. Older backups keep what is deleted for 14 nights or more.',
    'This cannot be undone.',
  ]);
  expect(sentences.at(-1)?.querySelector('svg')).not.toBeNull();
});

const STARTED = 'This chat was started on 3 January at 14:05.';

test('the start of the chat stands under its name, and is described first', () => {
  openQuestion({ startSentence: STARTED, extraSentences: ['The text goes too.'] });
  const head = question().querySelector('.delete-question-head') as HTMLElement;
  expect(Array.from(head.children, (part) => part.textContent)).toEqual([
    'Delete “Kite plans”?',
    STARTED,
  ]);
  const ids = question().getAttribute('aria-describedby')?.split(' ') ?? [];
  const described = ids.map((id) => document.getElementById(id)?.textContent);
  expect(described).toHaveLength(2);
  expect(described[0]).toBe(STARTED);
  expect(described[1]).toMatch(/^Its messages, files, steps and commands/);
  expect(described[1]).not.toContain(STARTED);
});

test('without a start the name stands alone', () => {
  openQuestion();
  expect(question().querySelector('.delete-question-head')?.children).toHaveLength(1);
  expect(question().getAttribute('aria-describedby')).not.toContain(' ');
});

const REPLY_STOPS = 'The reply that is running is stopped first.';
const TEXT_GOES = 'The text goes too.';

/** The sentences of this chat, each with whether it is over: not seen, with its room kept. */
function extraSentences() {
  const lines = question().querySelectorAll<HTMLElement>('.delete-question-extra');
  return Array.from(lines, (line) => [line.textContent, line.dataset.over === 'true']);
}

test('a sentence that is no longer so keeps its room and Delete its place', () => {
  // As the browser would place it: under every line there is.
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(() => {
    const lines = question().querySelectorAll('.delete-question-top p').length;
    return new DOMRect(200, 32 * lines, 104, 48);
  });
  const view = openReady({ extraSentences: [REPLY_STOPS, TEXT_GOES] });
  view.rerender(<Page extraSentences={[TEXT_GOES]} />);
  expect(extraSentences()).toEqual([
    [REPLY_STOPS, true],
    [TEXT_GOES, false],
  ]);
  view.rerender(<Page extraSentences={[]} />);
  expect(extraSentences()).toEqual([
    [REPLY_STOPS, true],
    [TEXT_GOES, true],
  ]);
  // No new wait, at the change or at the press.
  expect(button('Delete').getAttribute('aria-disabled')).toBe('false');
  tap(button('Delete'));
  expect(onDelete).toHaveBeenCalledTimes(1);

  view.rerender(<Page extraSentences={[REPLY_STOPS]} />);
  expect(extraSentences()).toEqual([
    [REPLY_STOPS, false],
    [TEXT_GOES, true],
  ]);
});

test('a sentence that comes while the question is open is added', () => {
  const view = openQuestion({ extraSentences: [TEXT_GOES] });
  view.rerender(<Page extraSentences={[REPLY_STOPS, TEXT_GOES]} />);
  expect(extraSentences()).toEqual([
    [TEXT_GOES, false],
    [REPLY_STOPS, false],
  ]);
});

test('the next question starts without the sentences of the last', () => {
  const view = openQuestion({ extraSentences: [REPLY_STOPS] });
  pass(400);
  view.rerender(<Page extraSentences={[]} />);
  fireEvent.click(button('Keep'));
  expect(question().open).toBe(false);
  pass(400);
  fireEvent.click(button('Open'));
  expect(question().open).toBe(true);
  expect(extraSentences()).toEqual([]);
});

test('children scroll as one with the sentences, over the buttons', () => {
  openQuestion({ children: <p>Memories</p> });
  const middle = question().querySelector('.delete-question-middle') as HTMLElement;
  const sentences = middle.querySelector('.delete-question-top') as HTMLElement;
  expect(within(sentences).getByRole('heading', { level: 2 })).toBeTruthy();
  expect(within(sentences).getByText('This cannot be undone.')).toBeTruthy();
  // Directly in the part that scrolls: what is sticky in them can then stand over the sentences.
  expect([...middle.children]).toEqual([sentences, screen.getByText('Memories')]);

  const foot = middle.nextElementSibling as HTMLElement;
  expect(foot.className).toBe('delete-question-bottom');
  expect(within(foot).getByRole('button', { name: 'Keep' })).toBeTruthy();
  expect(within(foot).getByRole('button', { name: 'Delete' })).toBeTruthy();
  expect(within(foot).getByRole('alert')).toBeTruthy();
});

test('without children the sentences stand alone', () => {
  openQuestion();
  // The stylesheet tells the short question by it.
  expect(question().querySelector('.delete-question-top:last-child')).not.toBeNull();
});

test('the description leaves out the children', () => {
  openQuestion({ children: <p>Memories</p> });
  const description = document.getElementById(question().getAttribute('aria-describedby') ?? '');
  expect(description?.textContent).toContain('This cannot be undone.');
  expect(description?.textContent).not.toContain('Memories');
});

function middlePart() {
  return question().querySelector('.delete-question-middle') as HTMLElement;
}

test('each opening draws the scrolling part anew', () => {
  // The browser would give the old one its old place back.
  const { rerender } = openReady({ children: <p>Memories</p> });
  const first = middlePart();
  fireEvent.click(button('Keep'));
  // While the question fades out nothing in it moves.
  expect(middlePart()).toBe(first);
  pass(400);
  fireEvent.click(button('Open'));
  const second = middlePart();
  expect(second).not.toBe(first);
  expect(document.activeElement).toBe(button('Keep'));

  for (const phase of ['asking', 'deleting', 'failed'] as const) {
    rerender(<Page phase={phase} extraSentences={[TEXT_GOES]} />);
    expect(middlePart(), phase).toBe(second);
  }
});

test('the scrolling part stays the same when the browser closes the question while it deletes', () => {
  openDeleting();
  const before = middlePart();
  act(() => question().close());
  pass(0);
  expect(question().open).toBe(true);
  expect(middlePart()).toBe(before);
});

/** Gives the scrolling part a view 300 px high. jsdom has no layout, and lets it scroll anywhere. */
function layOutMiddle(contentsHeight: number) {
  const middle = middlePart();
  let place = 0;
  Object.defineProperties(middle, {
    clientHeight: { value: 300 },
    scrollHeight: { value: contentsHeight },
    scrollTop: {
      get: () => place,
      set: (next: number) => {
        place = Math.max(0, Math.min(next, contentsHeight - 300));
      },
    },
  });
  // What is sticky at the top, as the number of memories.
  middle.style.scrollPaddingTop = '40px';
  return middle;
}

test.each(['Keep', 'Delete'])('the scroll keys scroll the list from %s', (name) => {
  openReady({ children: <p>Memories</p> });
  const middle = layOutMiddle(1000);
  for (const [key, place] of [
    ['ArrowDown', 40],
    ['PageDown', 300],
    ['ArrowUp', 260],
    ['PageUp', 0],
    ['End', 700],
    ['Home', 0],
  ] as const) {
    // Else the browser would scroll as well.
    expect(fireEvent.keyDown(button(name), { key }), key).toBe(false);
    expect(middle.scrollTop, key).toBe(place);
  }
  expect(question().open).toBe(true);
  expect(onDelete).not.toHaveBeenCalled();
});

test('a page key on a Keep takes the focus to the first whole row in sight', () => {
  const rows = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((row) => (
    <li key={row}>
      <button type="button" className="chat-memories-keep">
        Row {row}
      </button>
    </li>
  ));
  openReady({ children: <ul>{rows}</ul> });
  const middle = layOutMiddle(900);
  let listTop = 0;
  // A Keep each 100 px, 30 px under the top of its row, in a view of 300 px, whose first 40 lie
  // under the number.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this === middle) return new DOMRect(0, 0, 300, 300);
    const row = Number(this.textContent?.match(/\d/)?.[0]);
    const top = listTop + row * 100 - middle.scrollTop;
    return this.matches('li') ? new DOMRect(0, top - 30, 300, 130) : new DOMRect(0, top, 72, 44);
  });
  scrollIntoView.mockClear();
  button('Row 0').focus();
  for (const [key, focused] of [
    ['ArrowDown', 'Row 0'],
    ['PageDown', 'Row 4'], // 260 px on, where row 3 is cut off
    ['End', 'Row 7'],
    ['PageUp', 'Row 5'],
    ['Home', 'Row 1'],
  ] as const) {
    fireEvent.keyDown(document.activeElement as Element, { key });
    expect(document.activeElement, key).toBe(button(focused));
  }
  // With no row in sight, the next one below is scrolled to, and one above never takes the focus.
  button('Row 5').focus();
  listTop = -1600;
  fireEvent.keyDown(button('Row 5'), { key: 'End' });
  expect(document.activeElement).toBe(button('Row 5'));
  expect(scrollIntoView).not.toHaveBeenCalled();
  listTop = 500;
  fireEvent.keyDown(button('Row 5'), { key: 'Home' });
  expect(document.activeElement).toBe(button('Row 0'));
  expect(scrollIntoView.mock.contexts).toEqual([button('Row 0')]);
  // From the foot the list scrolls and the focus stays.
  button('Keep').focus();
  fireEvent.keyDown(button('Keep'), { key: 'PageDown' });
  expect(document.activeElement).toBe(button('Keep'));
});

test('other keys and keys with a modifier scroll nothing', () => {
  openReady({ children: <p>Memories</p> });
  const middle = layOutMiddle(1000);
  for (const key of ['Tab', 'Enter', ' ', 'Escape', 'a']) {
    expect(fireEvent.keyDown(button('Keep'), { key }), key).toBe(true);
  }
  for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) {
    const isLeftAlone = fireEvent.keyDown(button('Keep'), { key: 'End', [modifier]: true });
    expect(isLeftAlone, modifier).toBe(true);
  }
  expect(middle.scrollTop).toBe(0);
});

test('without something to scroll the scroll keys are left to the browser', () => {
  openReady();
  layOutMiddle(300);
  for (const key of ['ArrowDown', 'PageDown', 'End', 'ArrowUp', 'PageUp', 'Home']) {
    expect(fireEvent.keyDown(button('Keep'), { key }), key).toBe(true);
  }
});

test('the safe button says Keep chat when told', () => {
  openReady({ keepWord: 'Keep chat' });
  expect(document.activeElement).toBe(button('Keep chat'));
  fireEvent.click(button('Keep chat'));
  expect(onKeep).toHaveBeenCalledTimes(1);
});

test('the focus starts on Keep and Enter keeps the chat', () => {
  // A button among the children comes first, and the browser would start there.
  openReady({ children: <button type="button">Keep this memory</button> });
  expect(document.activeElement).toBe(button('Keep'));
  pressKey(button('Keep'), 'Enter');
  expect(onKeep).toHaveBeenCalledTimes(1);
  expect(onDelete).not.toHaveBeenCalled();
  expect(question().open).toBe(false);
});

test('the focus starts on Keep and Enter keeps the chat: no ring is forced', () => {
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  openQuestion();
  expect(focus.mock.contexts.at(-1)).toBe(button('Keep'));
  expect(focus.mock.lastCall).toEqual([]);
});

test('no press within 800 ms deletes', () => {
  openQuestion();
  const early = button('Delete');
  expect(early.getAttribute('aria-disabled')).toBe('true');
  for (const wait of [0, 399, 1, 399]) {
    pass(wait);
    tap(button('Delete'));
    pressKey(button('Delete'), 'Enter');
    pressKey(button('Delete'), ' ');
    fireEvent.click(button('Delete'));
  }
  pass(0);
  expect(onDelete).not.toHaveBeenCalled();
  expect(button('Delete').getAttribute('aria-disabled')).toBe('true');
  expect(button('Delete').hasAttribute('disabled')).toBe(false);
});

test.each([
  ['a tap', () => tap(button('Delete'))],
  ['Enter', () => pressKey(button('Delete'), 'Enter')],
  ['Space', () => pressKey(button('Delete'), ' ')],
  ['the click of a screen reader', () => fireEvent.click(button('Delete'))],
])('the first press after 800 ms deletes once: %s', (_, press) => {
  openReady();
  expect(button('Delete').getAttribute('aria-disabled')).toBe('false');
  press();
  expect(onDelete).toHaveBeenCalledTimes(1);
  expect(onKeep).not.toHaveBeenCalled();
});

test('the first press after 800 ms deletes once: also when the question is opened again', () => {
  openReady();
  fireEvent.click(button('Keep'));
  pass(400);
  fireEvent.click(button('Open'));
  pass(799);
  tap(button('Delete'));
  expect(onDelete).not.toHaveBeenCalled();
  pass(1);
  tap(button('Delete'));
  expect(onDelete).toHaveBeenCalledTimes(1);
});

test('a double tap deletes once', () => {
  openReady();
  tap(button('Delete'));
  tap(button('Delete'));
  pass(300);
  tap(button('Delete'));
  expect(onDelete).toHaveBeenCalledTimes(1);
});

test.each(['Enter', ' '])('a held key deletes nothing: "%s"', (key) => {
  openQuestion();
  pass(700);
  button('Delete').focus();
  holdKey(button('Delete'), key);
  for (let repeats = 0; repeats < 30; repeats += 1) {
    pass(33);
    holdKey(button('Delete'), key, { repeat: true });
  }
  releaseKey(button('Delete'), key);
  expect(button('Delete').getAttribute('aria-disabled')).toBe('false');
  expect(onDelete).not.toHaveBeenCalled();
});

test('a press begun before the question deletes nothing', () => {
  render(<Page />, { wrapper: StrictMode });
  pass(1000);
  fireEvent.pointerDown(button('Open'));
  fireEvent.click(button('Open'));
  pass(5000);
  fireEvent.pointerUp(button('Delete'));
  fireEvent.click(button('Delete'), { detail: 1 });
  expect(onDelete).not.toHaveBeenCalled();
});

test('a Delete that moved deletes nothing until it has stood still for 800 ms', () => {
  openReady({ children: <p>Memories</p> });
  deleteTop += 44;
  tap(button('Delete'));
  expect(onDelete).not.toHaveBeenCalled();
  pass(800);
  tap(button('Delete'));
  expect(onDelete).toHaveBeenCalledTimes(1);
});

test.each([
  ['Keep', () => fireEvent.click(button('Keep'))],
  ['Escape', askToClose],
  ['the scrim', () => fireEvent.click(question(), { clientX: 5, clientY: 5 })],
])('closing sends nothing: %s', (_, close) => {
  openReady();
  close();
  expect(question().open).toBe(false);
  expect(document.activeElement).toBe(button('Open'));
  pass(5000);
  expect(onKeep).toHaveBeenCalledTimes(1);
  expect(onDelete).not.toHaveBeenCalled();
});

test('closing sends nothing: the focus goes where it is told when the opener is gone', () => {
  const { rerender } = openReady();
  rerender(<Page hasOpener={false} />);
  fireEvent.click(button('Keep'));
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Field' }));
});

function openDeleting() {
  const view = openReady();
  const pressed = button('Delete');
  pressed.focus();
  tap(pressed);
  view.rerender(<Page phase="deleting" />);
  onDelete.mockClear();
  return { ...view, pressed };
}

test('nothing closes the question while it deletes', () => {
  const { pressed } = openDeleting();
  expect(button('Deleting')).toBe(pressed);
  expect(document.activeElement).toBe(pressed);
  for (const each of [button('Keep'), pressed]) {
    expect(each.getAttribute('aria-disabled')).toBe('true');
    expect(each.hasAttribute('disabled')).toBe(false);
  }
  pass(1000);
  tap(button('Keep'));
  pressKey(button('Keep'), 'Enter');
  // A screen reader's click has no pointer and no key.
  fireEvent.click(button('Keep'));
  tap(pressed);
  pressKey(pressed, 'Enter');
  fireEvent.click(question(), { clientX: 5, clientY: 5 });
  // Unless the key itself is stopped, Chrome closes on the second one without asking.
  expect(fireEvent.keyDown(pressed, { key: 'Escape' })).toBe(false);
  askToClose();
  expect(question().open).toBe(true);
  expect(onKeep).not.toHaveBeenCalled();
  expect(onDelete).not.toHaveBeenCalled();
});

test('a question the browser closes while it deletes comes back', () => {
  const { pressed, rerender } = openDeleting();
  for (let times = 0; times < 3; times += 1) {
    act(() => question().close());
    expect(question().open).toBe(false);
    pass(0);
    expect(question().open).toBe(true);
    expect(button('Deleting')).toBe(pressed);
    expect(question().contains(document.activeElement)).toBe(true);
  }
  expect(onKeep).not.toHaveBeenCalled();
  expect(onDelete).not.toHaveBeenCalled();

  // It still closes for good once the answer is there, and the focus goes to the opener.
  rerender(<Page phase="failed" failureSentence="Not deleted." keepWord="Close" />);
  pass(400);
  fireEvent.click(button('Close'));
  expect(question().open).toBe(false);
  expect(onKeep).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(button('Open'));
});

test('a failure stands under the buttons as an alert', () => {
  const { rerender } = openDeleting();
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe('');
  rerender(<Page phase="failed" failureSentence="Not deleted. The chat is still here." />);
  // The same line, so that a screen reader hears what comes into it.
  expect(screen.getByRole('alert')).toBe(alert);
  expect(alert.textContent).toBe('Not deleted. The chat is still here.');
  expect(alert.querySelector('svg')).not.toBeNull();
  expect(button('Delete').compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  // While it is tried again the line is empty, and the same failure is told anew.
  rerender(<Page phase="deleting" failureSentence="Not deleted. The chat is still here." />);
  expect(alert.textContent).toBe('');
});

test('after a failure Delete waits 800 ms again', () => {
  const { pressed, rerender } = openDeleting();
  pass(5000);
  rerender(<Page phase="failed" failureSentence="Not deleted." />);
  expect(button('Delete')).toBe(pressed);
  expect(document.activeElement).toBe(pressed);
  pass(799);
  expect(pressed.getAttribute('aria-disabled')).toBe('true');
  tap(pressed);
  pressKey(pressed, 'Enter');
  expect(onDelete).not.toHaveBeenCalled();
  pass(1);
  tap(pressed);
  expect(onDelete).toHaveBeenCalledTimes(1);
});

test('the left button says Close when told', () => {
  const { rerender } = openDeleting();
  rerender(<Page phase="failed" failureSentence="Not deleted." keepWord="Close" />);
  expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
  fireEvent.click(button('Close'));
  expect(onKeep).toHaveBeenCalledTimes(1);
  expect(question().open).toBe(false);
});

test.each([
  ['a finger', () => fireEvent.pointerDown(button('Keep')), 1],
  ['Space', () => holdKey(button('Keep'), ' '), 0],
])('a press on Keep begun while it deletes closes nothing: %s', (_, begin, detail) => {
  const { rerender } = openDeleting();
  pass(1000);
  begin();
  rerender(<Page phase="failed" failureSentence="Not deleted." keepWord="Close" />);
  fireEvent.click(button('Close'), { detail });
  expect(question().open).toBe(true);
  expect(onKeep).not.toHaveBeenCalled();
  // The next press stands for itself, also a screen reader's, which has no pointer and no key.
  fireEvent.click(button('Close'));
  expect(onKeep).toHaveBeenCalledTimes(1);
});

test('a press on Keep begun while it deletes and let go elsewhere spoils no later one', () => {
  const { rerender } = openDeleting();
  pass(1000);
  fireEvent.pointerDown(button('Keep'));
  rerender(<Page phase="failed" failureSentence="Not deleted." keepWord="Close" />);
  tap(button('Close'));
  expect(onKeep).toHaveBeenCalledTimes(1);
});

test.each([
  ['Tab', () => fireEvent.keyDown(button('Keep'), { key: 'Tab' })],
  ['Escape', () => fireEvent.keyDown(button('Keep'), { key: 'Escape' })],
  ['a finger let go elsewhere', () => fireEvent.pointerDown(button('Keep'))],
])("a screen reader's click on Close counts after %s on Keep while it deleted", (_, begin) => {
  const { rerender } = openDeleting();
  pass(1000);
  begin();
  rerender(<Page phase="failed" failureSentence="Not deleted." keepWord="Close" />);
  fireEvent.click(button('Close'));
  expect(onKeep).toHaveBeenCalledTimes(1);
});

test('a press on Keep begun while it deletes spoils none in the next question', () => {
  const { rerender } = openDeleting();
  pass(1000);
  holdKey(button('Keep'), ' ');
  rerender(<Page phase="deleting" open={false} />);
  rerender(<Page open />);
  pass(400);
  fireEvent.click(button('Keep'));
  expect(onKeep).toHaveBeenCalledTimes(1);
});

test('a failure is brought into view from its start, and the focus stays', () => {
  const { pressed, rerender } = openDeleting();
  const alert = screen.getByRole('alert');
  question().getBoundingClientRect = () => new DOMRect(0, 16, 400, 268);
  alert.getBoundingClientRect = () => new DOMRect(0, 316, 366, 288);
  for (const time of ['first', 'second']) {
    question().scrollTop = 50;
    rerender(<Page phase="failed" failureSentence="Not deleted." />);
    // A browser goes no further than the end, where a failure that fits is whole in sight.
    expect(question().scrollTop, time).toBe(350);
    expect(document.activeElement).toBe(pressed);
    question().scrollTop = 50;
    rerender(<Page phase="deleting" />);
    expect(question().scrollTop).toBe(50);
  }
});

const LOOKING = 'Looking for the memories of this chat';
const NOT_LOADED = 'The memories of this chat did not load, so it cannot be deleted yet.';

function statusWords() {
  return within(question()).getByRole('status').textContent;
}

function greyBlocks() {
  return question().querySelectorAll('.skeleton');
}

test('while the memories are read Delete cannot be pressed, and words say so after 300 ms', () => {
  const { rerender } = openQuestion({ memories: 'reading' });
  pass(299);
  expect(greyBlocks()).toHaveLength(0);
  expect(statusWords()).toBe('');
  pass(1);
  expect(greyBlocks()).toHaveLength(2);
  // Beside the sentences it scrolls over a foot that stands still.
  const block = question().querySelector('.delete-question-top + .delete-question-memories');
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(block);
  expect(question().querySelector('.delete-question-looking')?.textContent).toBe(LOOKING);
  expect(statusWords()).toBe(LOOKING);
  expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'end' });
  middlePart().scrollTop = 90;

  pass(5000);
  const deleteButton = button('Delete');
  expect(deleteButton.getAttribute('aria-disabled')).toBe('true');
  tap(deleteButton);
  pressKey(deleteButton, 'Enter');
  expect(onDelete).not.toHaveBeenCalled();

  // Its 800 ms start when the list stands.
  rerender(<Page memories="read" listWords="2 memories go. You can keep each of them" />);
  expect(greyBlocks()).toHaveLength(0);
  expect(statusWords()).toBe('2 memories go. You can keep each of them');
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(button('Keep').parentElement);
  expect(middlePart().scrollTop).toBe(0);
  pass(799);
  tap(button('Delete'));
  expect(onDelete).not.toHaveBeenCalled();
  pass(800);
  tap(button('Delete'));
  expect(onDelete).toHaveBeenCalledTimes(1);
});

test('a closed question looks for nothing', () => {
  render(<Page memories="reading" />);
  pass(1000);
  expect(greyBlocks()).toHaveLength(0);
});

test('memories that did not load leave Try again in place of Delete', () => {
  const { rerender } = openQuestion({ memories: 'reading' });
  pass(400);
  rerender(<Page memories="not-loaded" />);
  expect(within(question()).getByRole('alert').textContent).toBe(NOT_LOADED);
  expect(statusWords()).toBe('');
  const shown = question().querySelector('.delete-question-memories .delete-question-warning');
  expect(shown?.textContent).toBe(NOT_LOADED);
  expect(shown?.querySelector('svg')).not.toBeNull();
  // The alert says it, so it is not there twice.
  expect(shown?.getAttribute('aria-hidden')).toBe('true');

  pass(5000);
  tap(button('Delete'));
  expect(onDelete).not.toHaveBeenCalled();
  button('Try again').focus();
  tap(button('Try again'));
  expect(onReadAgain).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(button('Keep'));
});

test('an Enter held on Try again does not go on to Keep', () => {
  openQuestion({ memories: 'not-loaded' });
  pass(800);
  holdKey(button('Try again'), 'Enter');
  expect(document.activeElement).toBe(button('Keep'));
  holdKey(button('Keep'), 'Enter', { repeat: true });
  expect(onKeep).not.toHaveBeenCalled();
});

test('for a moment after the list changed nothing in the question counts', () => {
  const { rerender } = openReady();
  const failure = { phase: 'failed', failureSentence: 'Not deleted: changed.' } as const;
  rerender(<Page {...failure} failureNumber="2 memories go, 1 kept." isPaused />);
  expect(within(question()).getByRole('alert').textContent).toBe(
    'Not deleted: changed.2 memories go, 1 kept.',
  );
  expect(button('Keep').getAttribute('aria-disabled')).toBe('true');
  tap(button('Keep'));
  fireEvent.click(question(), { clientX: -9, clientY: -9 });
  askToClose();
  expect(onKeep).not.toHaveBeenCalled();

  fireEvent.pointerDown(button('Keep'));
  rerender(<Page {...failure} />);
  fireEvent.click(button('Keep'), { detail: 1 });
  expect(onKeep).not.toHaveBeenCalled();
  tap(button('Keep'));
  expect(onKeep).toHaveBeenCalledTimes(1);
});

test('a question the browser closes in that moment comes back with its choices', () => {
  const { rerender } = openReady();
  const changed = { phase: 'failed', children: <p>Kept</p> } as const;
  rerender(<Page {...changed} isPaused />);
  // As Chrome does after repeated Escapes, whatever the page says.
  act(() => question().close());
  pass(0);
  expect(question().open).toBe(true);
  expect(question().textContent).toContain('Kept');
  expect(onKeep).not.toHaveBeenCalled();
  rerender(<Page {...changed} />);
  pass(400);
  fireEvent.click(button('Keep'));
  expect(onKeep).toHaveBeenCalledTimes(1);
});
