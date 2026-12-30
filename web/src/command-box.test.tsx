import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, test, vi } from 'vitest';
import { CommandBox } from './command-box.tsx';

const ROW_HEIGHT = 20;

// jsdom has no layout: the tests say how many characters fit in a row. With none, nothing has a size.
let charactersInRow = 0;
// What a browser's rounding adds to the height of all lines together.
let roundedUp = 0;

class FakeResizeObserver {
  static live = new Set<FakeResizeObserver>();
  observed: Element[] = [];
  callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
    FakeResizeObserver.live.add(this);
  }
  observe(element: Element) {
    this.observed.push(element);
  }
  disconnect() {
    FakeResizeObserver.live.delete(this);
  }
}

function heightOf(element: Element): number {
  if (charactersInRow === 0) return 0;
  if (element.className === 'command-box-line') {
    const characters = element.textContent.length;
    return Math.max(Math.ceil(characters / charactersInRow), 1) * ROW_HEIGHT;
  }
  let height = roundedUp;
  for (const child of element.children) height += heightOf(child);
  const mostLines = (element as HTMLElement).dataset.mostLines;
  return mostLines === undefined ? height : Math.min(height, Number(mostLines) * ROW_HEIGHT);
}

beforeEach(() => {
  charactersInRow = 40;
  roundedUp = 0;
  FakeResizeObserver.live.clear();
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return { height: heightOf(this) } as DOMRect;
  });
  return () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

type Shown = {
  command: string;
  mostLines?: number;
  isWhole?: boolean;
  onShowWhole?(): void;
  onCutChange?(isCut: boolean): void;
};

function box({
  command,
  mostLines = 12,
  isWhole = false,
  onShowWhole = () => {},
  onCutChange = () => {},
}: Shown) {
  return (
    <CommandBox
      command={command}
      mostLines={mostLines}
      isWhole={isWhole}
      onShowWhole={onShowWhole}
      onCutChange={onCutChange}
    />
  );
}

function linesOf(count: number) {
  return Array.from({ length: count }, (_, index) => `echo ${index + 1}`).join('\n');
}

function shownLines() {
  const lines = [...document.querySelectorAll('.command-box-line')];
  return lines.map((line) => line.textContent);
}

function commandElement() {
  return document.querySelector<HTMLElement>('.command-box-command') as HTMLElement;
}

function showWholeButton() {
  return screen.queryByRole('button', { name: 'Show the whole command' });
}

function saysThatMoreFollows() {
  return screen.queryByText('More follows below.') !== null;
}

/** The browser tells of the new size of what it watches. */
function changeWidth(characters: number) {
  charactersInRow = characters;
  act(() => {
    for (const observer of FakeResizeObserver.live) {
      if (observer.observed.length > 0) observer.callback();
    }
  });
}

test('a command with markup is shown as text', () => {
  const command =
    'echo "<b>bold</b>" **strong** `id` [link](https://example.com) https://example.com';
  render(box({ command }));
  expect(shownLines()).toEqual([command]);
  expect(commandElement().querySelectorAll('a, b, strong, code')).toHaveLength(0);
});

test('the command stands alone in an element that is read left to right and not translated', () => {
  render(box({ command: linesOf(20) }));
  expect(commandElement().getAttribute('dir')).toBe('ltr');
  expect(commandElement().getAttribute('translate')).toBe('no');
  expect(commandElement().textContent).not.toContain('More follows below.');
  expect(commandElement().querySelector('button')).toBeNull();
});

test('blanks, tabs and right-to-left letters are kept as they are', () => {
  const lines = ['\techo  a   ', '    ', `echo${' '.repeat(300)}rm notes`, 'echo אבג دهو; ls'];
  render(box({ command: lines.join('\n') }));
  expect(shownLines()).toEqual(lines);
});

test('characters that turn the text are shown as codes', () => {
  render(box({ command: 'rm \u202Etxt.seton\u202C\nls \u2066a\u2069 \u200F' }));
  expect(shownLines()).toEqual(['rm [U+202E]txt.seton[U+202C]', 'ls [U+2066]a[U+2069] [U+200F]']);
});

test('an empty line keeps its row', () => {
  render(box({ command: 'echo one\n\n\necho two\n' }));
  expect(shownLines()).toEqual(['echo one', '', '', 'echo two', '']);
  const lines = [...document.querySelectorAll('.command-box-line')];
  // A block with nothing in it has no height, and a copy of the text would lose the line.
  expect(lines.map((line) => line.querySelector('br') !== null)).toEqual([
    false,
    true,
    true,
    false,
    true,
  ]);
});

test('a long command says that more follows', () => {
  const onShowWhole = vi.fn();
  render(box({ command: linesOf(13), onShowWhole }));
  expect(commandElement().dataset.mostLines).toBe('12');
  expect(saysThatMoreFollows()).toBe(true);
  fireEvent.click(showWholeButton() as HTMLElement);
  expect(onShowWhole).toHaveBeenCalledTimes(1);
});

test('a command that fits says nothing of more', () => {
  const onCutChange = vi.fn();
  render(box({ command: linesOf(12), onCutChange }));
  expect(saysThatMoreFollows()).toBe(false);
  expect(showWholeButton()).toBeNull();
  expect(onCutChange.mock.calls).toEqual([[false]]);
});

test('a fraction of a pixel is no hidden line', () => {
  roundedUp = 0.4;
  render(box({ command: linesOf(12) }));
  expect(saysThatMoreFollows()).toBe(false);
});

test('the lines are counted as drawn, and as many show as the box is given', () => {
  const { rerender } = render(box({ command: 'a'.repeat(3 * 40), mostLines: 3 }));
  expect(saysThatMoreFollows()).toBe(false);
  rerender(box({ command: 'a'.repeat(3 * 40 + 1), mostLines: 3 }));
  expect(saysThatMoreFollows()).toBe(true);
});

test.each([
  ['10,000 letters in one line', 'a'.repeat(10_000)],
  ['5,000 lines', '\n'.repeat(4_999)],
  ['a long run of blanks before the last word', `echo${' '.repeat(9_000)}rm`],
])('more follows after the first lines of %s', (_, command) => {
  const onCutChange = vi.fn();
  render(box({ command, onCutChange }));
  expect(saysThatMoreFollows()).toBe(true);
  expect(onCutChange.mock.calls).toEqual([[true]]);
});

test('shown whole it has no foot', () => {
  const onCutChange = vi.fn();
  const { rerender } = render(box({ command: linesOf(20), onCutChange }));
  rerender(box({ command: linesOf(20), onCutChange, isWhole: true }));
  expect(commandElement().hasAttribute('data-most-lines')).toBe(false);
  expect(saysThatMoreFollows()).toBe(false);
  expect(showWholeButton()).toBeNull();
  expect(onCutChange.mock.calls).toEqual([[true], [false]]);
});

test('the focus goes from the button that leaves on a press to the command', () => {
  const { rerender } = render(box({ command: linesOf(20) }));
  const focus = vi.spyOn(commandElement(), 'focus');
  showWholeButton()?.focus();
  rerender(box({ command: linesOf(20), isWhole: true }));
  expect(document.activeElement).toBe(commandElement());
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
});

test('the focus goes from the button that leaves at a new width to the command', () => {
  render(box({ command: 'a'.repeat(13 * 40) }));
  showWholeButton()?.focus();
  changeWidth(39);
  expect(document.activeElement).toBe(showWholeButton());
  changeWidth(80);
  expect(showWholeButton()).toBeNull();
  expect(document.activeElement).toBe(commandElement());
});

test('a button that leaves without the focus moves it nowhere', () => {
  const { rerender } = render(box({ command: linesOf(20) }));
  rerender(box({ command: linesOf(20), isWhole: true }));
  expect(document.activeElement).toBe(document.body);
});

// A mutation observer is called after the page has changed and before the browser paints it.
function nextChange(container: HTMLElement) {
  return new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      observer.disconnect();
      resolve();
    });
    observer.observe(container, { childList: true, subtree: true });
  });
}

test('a cut is told before paint', async () => {
  const onCutChange = vi.fn();
  const container = document.createElement('div');
  // Outside `act` the effects run when a browser runs them.
  const root = createRoot(container);
  const isDrawn = nextChange(container);
  root.render(box({ command: 'a'.repeat(13 * 40), onCutChange }));
  await isDrawn;
  expect(onCutChange.mock.calls).toEqual([[true]]);
  expect(container.textContent).toContain('More follows below.');
  root.unmount();
});

type CardProps = { command: string; onTold(isCut: boolean): void };

// As a card does: what it is told is its state, and it hands a new function down each time.
function Card({ command, onTold }: CardProps) {
  const [isCut, setIsCut] = useState(true);

  function handleCutChange(isCutNow: boolean) {
    onTold(isCutNow);
    setIsCut(isCutNow);
  }

  return (
    <>
      {box({ command, onCutChange: handleCutChange })}
      <output>{isCut ? 'cut' : 'seen'}</output>
    </>
  );
}

test('a new size is drawn and told before paint', async () => {
  const consoleError = vi.spyOn(console, 'error');
  const container = document.createElement('div');
  const told: boolean[] = [];
  const root = createRoot(container);
  const isDrawn = nextChange(container);
  root.render(<Card command={'a'.repeat(12 * 40)} onTold={(isCut) => told.push(isCut)} />);
  await isDrawn;

  // The browser paints right after the observers, so nothing is awaited here.
  const drawnAt = (characters: number) => {
    charactersInRow = characters;
    for (const observer of FakeResizeObserver.live) observer.callback();
    const hasFoot = container.textContent.includes('More follows below.');
    return [hasFoot, container.querySelector('output')?.textContent];
  };
  expect(drawnAt(39)).toEqual([true, 'cut']);
  expect(drawnAt(40)).toEqual([false, 'seen']);
  expect(drawnAt(0)).toEqual([true, 'cut']);
  expect(drawnAt(40)).toEqual([false, 'seen']);
  expect(told).toEqual([false, true, false, true, false]);
  expect(consoleError).not.toHaveBeenCalled();
  root.unmount();
});

test('a cut is told again when the width changes it', () => {
  const onCutChange = vi.fn();
  render(box({ command: 'a'.repeat(12 * 40), onCutChange }));
  changeWidth(39);
  expect(saysThatMoreFollows()).toBe(true);
  changeWidth(38);
  changeWidth(80);
  expect(saysThatMoreFollows()).toBe(false);
  expect(onCutChange.mock.calls).toEqual([[false], [true], [false]]);
});

test('an unmeasured box counts as cut', () => {
  charactersInRow = 0;
  const onCutChange = vi.fn();
  render(box({ command: 'ls', onCutChange }));
  expect(saysThatMoreFollows()).toBe(true);
  expect(showWholeButton()).not.toBeNull();
  changeWidth(40);
  expect(saysThatMoreFollows()).toBe(false);
  expect(onCutChange.mock.calls).toEqual([[true], [false]]);
});

test('shown whole, a box is not cut even when it cannot be measured', () => {
  charactersInRow = 0;
  const onCutChange = vi.fn();
  render(box({ command: 'ls', isWhole: true, onCutChange }));
  expect(saysThatMoreFollows()).toBe(false);
  expect(onCutChange.mock.calls).toEqual([[false]]);
});

test('a box that has left the page watches nothing', () => {
  const { unmount } = render(box({ command: 'ls' }));
  expect(FakeResizeObserver.live.size).toBe(1);
  unmount();
  expect(FakeResizeObserver.live.size).toBe(0);
});

function plainPieces() {
  return [...document.querySelectorAll('.command-box-plain')].map(({ textContent }) => textContent);
}

test.each([
  ['a command in ASCII', 'mv ~/a b; ls', ['mv ~/a b; ls']],
  ['marks that go up', 'ls x\u0305\u0305; mv a b', ['ls ', '; mv a b']],
  ['marks that hang down', 'ls \u0f0b\u0fac\u0fac ; mv a b', ['ls ', ' ; mv a b']],
  ['a mark on a blank', 'ls \u0301a', ['ls', 'a']],
  ['a letter outside ASCII', 'ls caf\u00e9.txt', ['ls caf', '.txt']],
  ['no ASCII letter', '\u0e17\u0e35\u0e48', []],
])('ASCII without a mark lies over the marks around it: %s', (_name, command, plain) => {
  render(box({ command }));
  expect(plainPieces()).toStrictEqual(plain);
  expect(shownLines()).toStrictEqual([command]);
});

test.each([
  ['vowel signs', '\u102c'],
  ['letters', 'a'],
  ['letters with a mark', 'a\u0301'],
])('10,000 characters of %s are drawn at once', (_name, letter) => {
  const command = letter.repeat(10_000 / letter.length);
  const start = performance.now();
  render(box({ command }));
  expect(performance.now() - start).toBeLessThan(1_000);
  expect(shownLines()).toStrictEqual([command]);
});
