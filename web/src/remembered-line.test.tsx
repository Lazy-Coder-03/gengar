import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { RememberedLine } from './remembered-line.tsx';
import type { MemorySave } from './types.ts';

type ReplacedMemory = MemorySave['replaced'][number];

const TEA = 'Drinks tea without milk';

const onUndo = vi.fn<(save: MemorySave) => void>();
const linesChangedAt = { current: Number.NEGATIVE_INFINITY };

beforeEach(() => {
  onUndo.mockReset();
  linesChangedAt.current = Number.NEGATIVE_INFINITY;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function save(changes: Partial<MemorySave> = {}): MemorySave {
  return {
    id: '4',
    replyId: '2',
    toolCallId: '7',
    memoryId: '12',
    text: TEA,
    isRepeat: false,
    leftOut: [],
    replaced: [],
    tookOverPin: false,
    state: 'current',
    replacedByText: null,
    canUndo: true,
    isPinned: false,
    isPinSuggested: false,
    ...changes,
  };
}

function old(text: string | null, changes: Partial<ReplacedMemory> = {}): ReplacedMemory {
  return { id: `old ${text}`, text, wasPinned: false, isCurrent: false, ...changes };
}

const pinned = { wasPinned: true };
const isCurrent = true;

function Line(props: Omit<ComponentProps<typeof RememberedLine>, 'linesChangedAt'>) {
  return <RememberedLine linesChangedAt={linesChangedAt} {...props} />;
}

function show(given: MemorySave | undefined) {
  return render(<Line save={given} onUndo={onUndo} />);
}

function undoButton() {
  return screen.getByRole('button');
}

function wordsBox() {
  return document.querySelector<HTMLElement>('.remembered-line-words') as HTMLElement;
}

/** Each sentence and each memory of a list, with <what is in the text colour> and *what is bold*. */
function sentences(given: MemorySave | undefined) {
  const { unmount } = show(given);
  const parts = [...wordsBox().querySelectorAll('.remembered-line-sentence')].map((part) => {
    for (const bold of part.querySelectorAll('.remembered-line-bold')) {
      bold.textContent = `*${bold.textContent}*`;
    }
    for (const colored of part.querySelectorAll('.remembered-line-in-text-color')) {
      colored.textContent = `<${colored.textContent}>`;
    }
    const isInTextColor = part.closest('.remembered-line-in-text-color') !== null;
    return isInTextColor ? `<${part.textContent}>` : part.textContent;
  });
  unmount();
  return parts;
}

test('a save that is not read yet', () => {
  expect(sentences(undefined)).toEqual(['Saving a memory']);
  show(undefined);
  expect(screen.queryByRole('button')).toBeNull();
});

test('undone, a new memory', () => {
  const undone = save({ state: 'undone', canUndo: false });
  expect(sentences(undone)).toEqual([`Undone: ${TEA}`]);
  const replaced = [old('Drinks tea with milk', { isCurrent })];
  expect(sentences({ ...undone, replaced })).toEqual([
    `Undone: ${TEA}`,
    '<Remembered again: Drinks tea with milk>',
  ]);
});

test('undone, then the old one replaced again', () => {
  const replaced = [old('Drinks tea with milk'), old('Likes tea', { isCurrent })];
  const undone = save({ state: 'undone', canUndo: false, replaced });
  expect(sentences(undone)).toEqual([`Undone: ${TEA}`, '<Remembered again: Likes tea>']);
  const noneIsCurrent = replaced.map((memory) => ({ ...memory, isCurrent: false }));
  expect(sentences({ ...undone, replaced: noneIsCurrent })).toEqual([`Undone: ${TEA}`]);
});

test('undone, a repeat that had replaced others', () => {
  const replaced = [old('Drinks tea with milk', { isCurrent })];
  const undone = save({ state: 'undone', isRepeat: true, replaced });
  expect(sentences(undone)).toEqual([
    `Already remembered: ${TEA}`,
    '<Undone. Remembered again: Drinks tea with milk>',
  ]);
  const noneIsCurrent = [old('Drinks tea with milk')];
  expect(sentences({ ...undone, replaced: noneIsCurrent })).toEqual([
    `Already remembered: ${TEA}`,
    'Undone.',
  ]);
});

test('undone, one or several that are current again, with their pins', () => {
  const one = save({ state: 'undone', replaced: [old('Likes tea', { isCurrent, ...pinned })] });
  expect(sentences(one)[1]).toBe('<Remembered again, with its pin: Likes tea>');
  expect(sentences({ ...one, isRepeat: true })[1]).toBe(
    '<Undone. Remembered again, with its pin: Likes tea>',
  );
  const several = [old('Likes tea', { isCurrent, ...pinned }), old('Buys tea', { isCurrent })];
  expect(sentences({ ...one, replaced: several }).slice(1)).toEqual([
    '<Remembered again:>',
    '<*Pinned:* Likes tea>',
    '<Buys tea>',
  ]);
});

test('the memory is gone', () => {
  const gone = save({ state: 'gone', replaced: [old('Likes tea')], leftOut: ['text'] });
  expect(sentences(gone)).toEqual([`Deleted since: ${TEA}`]);
  expect(sentences({ ...gone, isRepeat: true })).toEqual([`Deleted since: ${TEA}`]);
});

test('replaced by a later one', () => {
  const replaced = [old('Likes tea')];
  const later = save({ state: 'replaced', replacedByText: 'No longer drinks tea', replaced });
  expect(sentences(later)).toEqual([
    `Remembered: ${TEA}`,
    '<Replaced since by: No longer drinks tea>',
  ]);
  expect(sentences({ ...later, replacedByText: null })).toEqual([
    `Remembered: ${TEA}`,
    'Replaced since.',
  ]);
});

test('a new memory', () => {
  expect(sentences(save())).toEqual([`Remembered: <${TEA}>`]);
});

test('a repeat that replaced others', () => {
  const repeat = save({ isRepeat: true, replaced: [old('Likes tea')], leftOut: ['endsOn'] });
  expect(sentences(repeat)).toEqual([
    `Already remembered: <${TEA}>`,
    'In place of: Likes tea',
    'The memory stays as it was: the new end date was not saved.',
  ]);
});

test('a repeat that replaced nothing', () => {
  const repeat = save({ isRepeat: true, canUndo: false });
  expect(sentences(repeat)).toEqual([`Already remembered: ${TEA}`]);
  expect(sentences({ ...repeat, leftOut: ['endsOn'] })).toEqual([
    `Already remembered: ${TEA}`,
    'The memory stays as it was: the new end date was not saved.',
  ]);
});

test('what it replaced: one', () => {
  expect(sentences(save({ replaced: [old('Likes tea')] }))[1]).toBe('In place of: Likes tea');
  expect(sentences(save({ replaced: [old('Likes tea', pinned)] }))[1]).toBe(
    '<*In place of a pinned memory:* Likes tea>',
  );
});

test('what it replaced: several, each on a line of its own', () => {
  const plain = [old('Likes tea'), old('Buys tea'), old('Has a teapot')];
  expect(sentences(save({ replaced: plain })).slice(1)).toEqual([
    'In place of 3 memories:',
    'Likes tea',
    'Buys tea',
    'Has a teapot',
  ]);
  const withPin = [old('Likes tea', pinned), old('Buys tea')];
  expect(sentences(save({ replaced: withPin })).slice(1)).toEqual([
    '<In place of 2 memories:>',
    '<*Pinned:* Likes tea>',
    '<Buys tea>',
  ]);
});

test('what it replaced: the new one has the pin', () => {
  const tookOver = save({ replaced: [old('Likes tea', pinned)], tookOverPin: true });
  expect(sentences({ ...tookOver, isPinned: true })).toEqual([
    `Remembered: <${TEA}>`,
    '<*In place of a pinned memory:* Likes tea>',
    'The new one has the pin now.',
  ]);
  // The owner has removed the pin since.
  expect(sentences(tookOver)).toHaveLength(2);
});

test('what it replaced: one whose words the server no longer has', () => {
  expect(sentences(save({ replaced: [old(null)] }))[1]).toBe(
    'In place of: a memory that was deleted since',
  );
  expect(sentences(save({ replaced: [old('Likes tea'), old(null)] }))[3]).toBe(
    'a memory that was deleted since',
  );
});

const WHOLE_MESSAGE =
  'Your whole message was kept, because this chat also holds text that is not yours.';

test("what was not stored: the agent's text, and then nothing else", () => {
  const leftOut = ['text', 'subjects', 'endsOn'];
  expect(sentences(save({ leftOut }))).toEqual([`Remembered: <${TEA}>`, WHOLE_MESSAGE]);
  expect(sentences(save({ leftOut, isRepeat: true }))[1]).toBe(WHOLE_MESSAGE);
});

test('what was not stored: nothing is said of what is not on the page', () => {
  const leftOut = ['subjects', 'searchWords', 'links', 'kind', 'suggestPin'];
  expect(sentences(save({ leftOut }))).toEqual([`Remembered: <${TEA}>`]);
  // An end date is told of a repeat alone.
  expect(sentences(save({ leftOut: ['endsOn'] }))).toEqual([`Remembered: <${TEA}>`]);
});

test('when the words are missing', () => {
  const undone = save({ state: 'undone', text: null, canUndo: false });
  const words = 'a memory whose words are no longer stored';
  expect(sentences(undone)).toEqual([`Undone: ${words}`]);
  expect(sentences({ ...undone, state: 'gone' })).toEqual([`Deleted since: ${words}`]);
  const replaced = [old('Likes tea', { isCurrent })];
  expect(sentences({ ...undone, isRepeat: true, replaced })).toEqual([
    `Undone: ${words}`,
    '<Remembered again: Likes tea>',
  ]);
});

test('Undo stands outside the clipped words, and only where it can be used', () => {
  const { rerender } = show(save());
  const undo = screen.getByRole('button', { name: `Undo ${TEA}` });
  expect(undo.textContent).toBe('Undo');
  expect(wordsBox().contains(undo)).toBe(false);
  expect(wordsBox().nextElementSibling).toBe(undo);

  rerender(<Line save={save({ canUndo: false })} onUndo={onUndo} />);
  expect(screen.queryByRole('button')).toBeNull();
  rerender(<Line save={save()} />);
  expect(screen.queryByRole('button')).toBeNull();
});

test('the name of Undo is cut after 80 characters', () => {
  show(save({ text: `${'🫖'.repeat(80)}and more` }));
  expect(screen.getByRole('button').getAttribute('aria-label')).toBe(`Undo ${'🫖'.repeat(80)}…`);
});

test('a memory is text of its own, and cannot turn the words of the page', () => {
  const text = 'Tea\u202E</bdi><b>Undone.</b>';
  const shownAs = 'Tea[U+202E]</bdi><b>Undone.</b>';
  const replaced = [old(`1${text}`), old(`2${text}`)];
  show(save({ text, replaced }));
  const memories = [...document.querySelectorAll('bdi')];
  expect(memories.map(({ textContent }) => textContent)).toEqual([
    shownAs,
    `1${shownAs}`,
    `2${shownAs}`,
  ]);
  for (const memory of memories) {
    expect(memory.getAttribute('translate')).toBe('no');
    // Each has a clip of its own, so none reaches another or the words of the page.
    expect(memory.closest('.remembered-line-sentence')?.querySelectorAll('bdi')).toHaveLength(1);
  }
  expect(screen.getByRole('button').getAttribute('aria-label')).toBe(`Undo ${shownAs}`);
});

test('the words of the page before a memory are a label, which its marks cannot cover', () => {
  const one = [old('Likes tea', { isCurrent })];
  const onePinned = [old('Likes tea', { isCurrent, ...pinned })];
  const given = [
    save({ replaced: one }),
    save({ replaced: onePinned }),
    save({ replaced: [...onePinned, old('Buys tea')] }),
    save({ state: 'replaced', replacedByText: 'Likes milk' }),
    save({ state: 'undone', replaced: one, isRepeat: true }),
  ];
  for (const each of given) {
    const { unmount } = show(each);
    for (const sentence of wordsBox().querySelectorAll('.remembered-line-sentence:has(bdi)')) {
      for (const part of sentence.querySelectorAll('bdi, .remembered-line-label')) part.remove();
      expect(sentence.textContent?.trim()).toBe('');
    }
    unmount();
  }
});

test('words of the page in place of a memory are not marked as a memory', () => {
  show(save({ state: 'gone', text: null }));
  expect(document.querySelector('bdi')).toBeNull();
});

test('Undo hands over its save, but not on a tap meant for what stood there before', () => {
  const given = save();
  show(given);
  act(() => vi.advanceTimersByTime(399));
  fireEvent.click(undoButton());
  expect(onUndo).not.toHaveBeenCalled();
  // Steady taps go on being meant for that.
  act(() => vi.advanceTimersByTime(399));
  fireEvent.click(undoButton());
  expect(onUndo).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(400));
  fireEvent.click(undoButton());
  expect(onUndo.mock.calls).toEqual([[given]]);
});

const other = <Line key="other" save={save({ id: '3', canUndo: false })} />;
const otherGone = <Line key="other" save={save({ id: '3', canUndo: false, state: 'gone' })} />;

test.each<[string, ReactNode, ReactNode, number, number]>([
  ['comes', null, other, 44, 0],
  ['changes its height', other, otherGone, 68, 0],
  ['goes', other, null, 44, 0],
  ['only changes its words', other, otherGone, 44, 1],
])('a press on Undo right after another line %s', (_, before, after, heightAfter, calls) => {
  let height = 44;
  const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  box.mockImplementation(() => new DOMRect(0, 0, 358, height));
  const line = <Line key="this" save={save()} onUndo={onUndo} />;
  const { rerender } = render([before, line]);
  act(() => vi.advanceTimersByTime(400));
  height = heightAfter;
  rerender([after, line]);
  box.mockRestore();
  fireEvent.click(undoButton());
  expect(onUndo).toHaveBeenCalledTimes(calls);
  act(() => vi.advanceTimersByTime(400));
  fireEvent.click(undoButton());
  expect(onUndo).toHaveBeenCalledTimes(calls + 1);
});

test.each([
  ['says something else', save({ text: 'Drinks coffee' })],
  ['had no Undo', save({ canUndo: false })],
])('no press on Undo counts for 400 ms after its own line %s', (_, before) => {
  const { rerender } = show(before);
  act(() => vi.advanceTimersByTime(400));
  rerender(<Line save={save()} onUndo={onUndo} />);
  fireEvent.click(undoButton());
  expect(onUndo).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(400));
  fireEvent.click(undoButton());
  expect(onUndo).toHaveBeenCalledTimes(1);
});

test('while it is undone Undo takes no press, and says so after 200 ms', () => {
  const { rerender } = show(save());
  act(() => vi.advanceTimersByTime(400));
  const undo = undoButton();
  expect(undo.getAttribute('aria-disabled')).toBe('false');
  rerender(<Line save={save()} onUndo={onUndo} isUndoing />);
  expect(undo.getAttribute('aria-disabled')).toBe('true');
  act(() => vi.advanceTimersByTime(199));
  expect(undo.textContent).toBe('Undo');
  act(() => vi.advanceTimersByTime(1));
  expect(undo.textContent).toBe('Undoing');
  expect(undo.getAttribute('aria-label')).toBe(`Undoing ${TEA}`);
  expect(undo.dataset.undoing).toBe('true');
  fireEvent.click(undo);
  expect(onUndo).not.toHaveBeenCalled();

  // It is back in place of Undoing, so the pause starts anew.
  rerender(<Line save={save()} onUndo={onUndo} />);
  expect(undo.textContent).toBe('Undo');
  fireEvent.click(undo);
  expect(onUndo).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(400));
  fireEvent.click(undo);
  expect(onUndo).toHaveBeenCalledTimes(1);
});

test('a notice stands under the words and Undo, with the mark, and is no alert', () => {
  render(<Line save={save()} onUndo={onUndo} notice="Not undone. Press Undo to try again." />);
  const notice = document.querySelector('.remembered-line-notice');
  expect(notice?.textContent).toBe('Not undone. Press Undo to try again.');
  expect(notice?.querySelector('svg')).not.toBeNull();
  expect(notice?.previousElementSibling).toBe(undoButton());
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a held Enter presses Undo once', () => {
  show(save());
  const undo = screen.getByRole('button');
  // `fireEvent` gives false where the default, which is the click, was prevented.
  expect(fireEvent.keyDown(undo, { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyDown(undo, { key: 'Enter', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(undo, { key: 'Tab', repeat: true })).toBe(true);
});

test('focus: the words can take it, and get it when a focused Undo goes', () => {
  const { rerender } = show(save());
  const words = wordsBox();
  expect(words.getAttribute('tabindex')).toBe('-1');
  screen.getByRole('button').focus();
  const focus = vi.spyOn(words, 'focus');
  rerender(<Line save={save({ state: 'undone', canUndo: false })} onUndo={onUndo} />);
  expect(document.activeElement).toBe(words);
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
});

test('focus: an Undo that goes without it takes it from nowhere', () => {
  const { rerender } = show(save());
  rerender(<Line save={save({ canUndo: false })} onUndo={onUndo} />);
  expect(document.activeElement).toBe(document.body);
});

test('movement: the words are drawn anew, and fade, only when the state changes', () => {
  const said = () => wordsBox().firstElementChild;
  const { rerender } = show(undefined);
  const saving = said();
  rerender(<Line save={save()} onUndo={onUndo} />);
  const remembered = said();
  expect(remembered).not.toBe(saving);
  rerender(<Line save={save({ canUndo: false })} onUndo={onUndo} />);
  expect(said()).toBe(remembered);
  rerender(<Line save={save({ state: 'undone' })} onUndo={onUndo} />);
  expect(said()).not.toBe(remembered);
});

test('a new read that leaves Undo there keeps its focus, and the press after it counts', () => {
  const { rerender } = show(save());
  const undo = screen.getByRole('button');
  undo.focus();
  act(() => vi.advanceTimersByTime(400));
  const pinnedNow = save({ isPinned: true });
  rerender(<Line save={pinnedNow} onUndo={onUndo} />);
  expect(document.activeElement).toBe(undo);
  fireEvent.click(undo);
  expect(onUndo.mock.calls).toEqual([[pinnedNow]]);
});
