import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TextBlock } from './text-block.tsx';

const scrollIntoView = vi.fn();

beforeEach(() => {
  scrollIntoView.mockReset();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

type BlockProps = ComponentProps<typeof TextBlock>;

function block(props: Partial<BlockProps>) {
  return (
    <TextBlock
      text=""
      isCut={false}
      isWhole={false}
      isLoading={false}
      notice={undefined}
      onShowAll={() => {}}
      onShowLess={() => {}}
      {...props}
    />
  );
}

function textElement() {
  return document.querySelector<HTMLElement>('.text-block-text') as HTMLElement;
}

function pieces() {
  return [...textElement().children].map((piece) => piece.textContent);
}

function linesOf(count: number) {
  return Array.from({ length: count }, (_, index) => `line ${index + 1}`).join('\n');
}

function OpenedByItsButton({ text }: { text: string }) {
  const [isWhole, setIsWhole] = useState(false);
  return block({
    text,
    isWhole,
    onShowAll: () => setIsWhole(true),
    onShowLess: () => setIsWhole(false),
  });
}

/** One line of words of one letter. */
function words(length: number) {
  return 'a '.repeat(length).slice(0, length);
}

test('markup is shown as text', () => {
  const text = '<b>bold</b> **strong** `id` [link](https://example.com) https://example.com';
  render(block({ text }));
  expect(pieces()).toEqual([text]);
  expect(textElement().querySelectorAll('a, b, strong, code')).toHaveLength(0);
  expect(textElement().getAttribute('dir')).toBe('ltr');
  expect(textElement().getAttribute('translate')).toBe('no');
});

test('the page’s own words stand outside the text', () => {
  render(block({ text: 'a', isCut: true, notice: 'Not loaded. This step does not exist.' }));
  expect(textElement().textContent).toBe('a');
});

test.each<[string, string, string[]]>([
  ['no text', '', []],
  ['exactly 1,000 characters', words(1_000), [words(1_000)]],
  ['1,000 characters in two lines', `a\n${words(998)}`, [`a\n${words(998)}`]],
  ['one long line', words(2_001), [words(1_000), words(1_000), 'a']],
  [
    'cut after the last line break',
    `a\n${words(500)}\n${words(600)}`,
    [`a\n${words(500)}\n`, words(600)],
  ],
  ['a line break as the 1,000th character', `${words(999)}\nb`, [`${words(999)}\n`, 'b']],
  ['a line break as the 1,001st character', `${words(1_000)}\nb`, [words(999), ' \nb']],
  ['CRLF as the 1,001st character', `${words(1_000)}\r\nb`, [words(999), ' \r\nb']],
  ['CRLF over the cut', `${words(999)}\r\nb`, [words(998), 'a\r\nb']],
  ['an emoji over the cut', `${words(999)}🙂 b`, [words(999), '🙂 b']],
  ['an emoji before the cut', `${words(998)}🙂 b`, [`${words(998)}🙂`, ' b']],
  ['a mark after the cut', `${words(999)}e\u0301 b`, [words(999), 'e\u0301 b']],
  ['a mark of two halves over the cut', `${words(998)}e\u{1E8D0} b`, [words(998), 'e\u{1E8D0} b']],
  ['250 letters without a blank', 'a'.repeat(250), ['a'.repeat(250)]],
  ['a long word', 'a'.repeat(501), ['a'.repeat(250), 'a'.repeat(250), 'a']],
  [
    'a long word and a line break',
    `${'a'.repeat(500)}\nb`,
    ['a'.repeat(250), `${'a'.repeat(250)}\nb`],
  ],
  ['a long word after others', `b c ${'a'.repeat(251)} d`, [`b c ${'a'.repeat(250)}`, 'a d']],
  [
    'long words that are short enough',
    `${'a'.repeat(250)} `.repeat(3),
    [`${'a'.repeat(250)} `.repeat(3)],
  ],
])('the pieces of a text: %s', (_, text, expected) => {
  render(block({ text, isWhole: true }));
  expect(pieces()).toEqual(expected);
});

test('marks without end are cut all the same, and never inside one', () => {
  for (const mark of ['\u0301', '\u{1E8D0}']) {
    const text = `a${mark.repeat(1_500)}`;
    const { unmount } = render(block({ text, isWhole: true }));
    expect(pieces().join('')).toBe(text);
    for (const piece of pieces()) expect(piece?.isWellFormed()).toBe(true);
    unmount();
  }
});

test('characters that part words without a trace are shown as codes', () => {
  const text = 'one\rrm x\r\ntwo\u200Bthree\r\r\nfour\r';
  render(block({ text }));
  const drawn = 'one[U+000D]rm x\r\ntwo[U+200B]three[U+000D]\r\nfour[U+000D]';
  expect(textElement().textContent).toBe(drawn);
  expect(copied(0, drawn.length)).toEqual(['text/plain', text]);
  expect(copied(3, 15)).toEqual(['text/plain', '\rrm x']);
});

test('characters that turn the text are shown as codes, and joiners stay', () => {
  render(
    block({
      text: 'safe \u202Egpj.exe\u202C \u200E\u200F\u061C \u2066\u2069 👩‍👧 a\u200Cc',
    }),
  );
  expect(textElement().textContent).toBe(
    'safe [U+202E]gpj.exe[U+202C] [U+200E][U+200F][U+061C] [U+2066][U+2069] 👩‍👧 a\u200Cc',
  );
});

/** Copies from one place to another, counted in the drawn text, and gives what is on the clipboard. */
function copied(from: number, to: number) {
  const selection = getSelection() as Selection;
  const range = document.createRange();
  range.setStart(...placeOf(from));
  range.setEnd(...placeOf(to));
  selection.removeAllRanges();
  selection.addRange(range);
  return copy();
}

function placeOf(drawnPlace: number): [Node, number] {
  let left = drawnPlace;
  for (const piece of textElement().children) {
    const textNode = piece.firstChild as Text;
    if (left <= textNode.length) return [textNode, left];
    left -= textNode.length;
  }
  throw new Error('The text is shorter');
}

/** Nothing when the copy is left to the browser. */
function copy() {
  const setData = vi.fn();
  const event = createEvent.copy(textElement(), { clipboardData: { setData } });
  fireEvent(textElement(), event);
  expect(setData).toHaveBeenCalledTimes(event.defaultPrevented ? 1 : 0);
  return setData.mock.calls[0];
}

test('a copy over several pieces adds no line break', () => {
  const text = `${'a'.repeat(1_200)} && rm notes.txt\r\n`;
  render(block({ text, isWhole: true }));
  expect(pieces().length).toBeGreaterThan(1);
  expect(copied(0, text.length)).toEqual(['text/plain', text]);
  expect(copied(240, 1_210)).toEqual(['text/plain', text.slice(240, 1_210)]);
});

test('a copy holds the real characters and not their codes', () => {
  const text = 'a [U+202E] \u202Eb\u202C c \u200Ed';
  render(block({ text }));
  const drawn = 'a [U+202E] [U+202E]b[U+202C] c [U+200E]d';
  expect(textElement().textContent).toBe(drawn);
  expect(copied(0, drawn.length)).toEqual(['text/plain', text]);
  expect(copied(19, 30)).toEqual(['text/plain', 'b\u202C c']);
  // A code that is selected in part is one character.
  expect(copied(11, 14)).toEqual(['text/plain', '\u202E']);
});

// A triple click on the last line selects up to the start of what follows the block.
test('a copy that ends where the next words begin is of the text alone', () => {
  const text = 'a\n\u202Eb c\u202C';
  render(block({ text, isCut: true }));
  const selection = getSelection() as Selection;
  selection.setBaseAndExtent(...placeOf(2), screen.getByRole('button'), 0);
  expect(copy()).toEqual(['text/plain', '\u202Eb c\u202C']);
});

test('a copy from inside one code is left to the browser', () => {
  render(block({ text: 'a \u202Eb' }));
  expect(copied(3, 9)).toBeUndefined();
});

test.each([
  ['a code that the cut parts', `${words(596)}\u202E`, words(596)],
  ['a code that ends at the cut', `${words(592)}\u202Eb`, `${words(592)}[U+202E]`],
  ['a text that ends like one and is not cut', `${words(596)}[U+2`, `${words(596)}[U+2`],
])('the closed text ends with no part of a code: %s', (_, text, closed) => {
  render(block({ text }));
  expect(textElement().textContent).toBe(closed);
});

test('a copy that is not of the text alone is left to the browser', () => {
  render(block({ text: 'a b', isCut: true }));
  const selection = getSelection() as Selection;
  selection.removeAllRanges();
  expect(copy()).toBeUndefined();
  selection.collapse(textElement().firstChild, 0);
  expect(copy()).toBeUndefined();
  const word = screen.getByRole('button').firstChild as Text;
  selection.setBaseAndExtent(...placeOf(1), word, 4);
  expect(copy()).toBeUndefined();
  selection.setBaseAndExtent(document.body, 0, ...placeOf(1));
  expect(copy()).toBeUndefined();
});

test('the pieces of a long text are the whole text', () => {
  const text = '👩‍👩‍👧‍👦 שלום\tconst total = 1;\r\n\n'.repeat(4_000).slice(0, 130_000);
  render(block({ text, isWhole: true }));
  expect(pieces().join('')).toBe(text);
  expect(Math.max(...pieces().map((piece) => piece.length))).toBeLessThanOrEqual(1_000);
});

test.each<[string, string, string]>([
  ['of 13 lines', linesOf(13), `${linesOf(12)}\n`],
  ['of 13 empty lines', '\n'.repeat(13), '\n'.repeat(12)],
  ['of 601 characters', 'a'.repeat(601), 'a'.repeat(600)],
  ['with an emoji over the cut', `${'a'.repeat(599)}🙂`, 'a'.repeat(599)],
  [
    'of few long lines',
    `${'a'.repeat(400)}\n${'b'.repeat(400)}`,
    `${'a'.repeat(400)}\n${'b'.repeat(199)}`,
  ],
])('a long text says Show all: %s', (_, text, closed) => {
  const onShowAll = vi.fn();
  render(block({ text, onShowAll }));
  expect(textElement().textContent).toBe(closed);
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  expect(onShowAll).toHaveBeenCalledTimes(1);
});

test.each([
  ['of 12 lines', linesOf(12)],
  ['of 12 lines with a line break at the end', `${linesOf(12)}\n`],
  ['of 600 characters', 'a'.repeat(600)],
])('a text that fits has no button: %s', (_, text) => {
  render(block({ text }));
  expect(textElement().textContent).toBe(text);
  expect(screen.queryByRole('button')).toBeNull();
});

test('a whole text that fits has no button', () => {
  render(block({ text: 'a', isWhole: true }));
  expect(screen.queryByRole('button')).toBeNull();
});

test('a cut text says Show all though it fits', () => {
  const { rerender } = render(block({ text: 'a', isCut: true }));
  expect(screen.getByRole('button').textContent).toBe('Show all');
  rerender(block({ text: 'a', isCut: false }));
  expect(screen.queryByRole('button')).toBeNull();
});

test('Loading takes no press', () => {
  const onShowAll = vi.fn();
  const { rerender } = render(block({ text: 'a', isCut: true, onShowAll }));
  const button = screen.getByRole('button', { name: 'Show all' });
  button.focus();
  rerender(block({ text: 'a', isCut: true, isLoading: true, onShowAll }));
  expect(button.textContent).toBe('Loading');
  expect(button.getAttribute('aria-disabled')).toBe('true');
  // `disabled` would take the focus away.
  expect(document.activeElement).toBe(button);
  expect(button.hasAttribute('disabled')).toBe(false);
  fireEvent.click(button);
  expect(onShowAll).not.toHaveBeenCalled();
});

test('a notice stands under the block and comes into view', () => {
  const notice = 'Not loaded: no connection to the server. Press Show all to try again.';
  const { rerender } = render(block({ text: 'a', isCut: true }));
  expect(screen.queryByRole('alert')).toBeNull();
  rerender(block({ text: 'a', isCut: true, notice }));
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(notice);
  const isAfterButton = screen.getByRole('button').compareDocumentPosition(alert);
  expect(isAfterButton).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(scrollIntoView.mock.contexts).toEqual([alert]);
  rerender(block({ text: 'a', isCut: true, notice }));
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
});

test('Show less brings the top back', () => {
  render(<OpenedByItsButton text={linesOf(100)} />);
  const button = screen.getByRole('button', { name: 'Show all' });
  button.focus();
  fireEvent.click(button);
  expect(button.textContent).toBe('Show less');
  expect(document.activeElement).toBe(button);
  expect(textElement().textContent).toBe(linesOf(100));
  expect(scrollIntoView).not.toHaveBeenCalled();

  // The place of the top is known only once the text is short again.
  let textWhenScrolled = '';
  scrollIntoView.mockImplementation(() => {
    textWhenScrolled = textElement().textContent;
  });
  fireEvent.click(button);
  expect(button.textContent).toBe('Show all');
  expect(document.activeElement).toBe(button);
  expect(textWhenScrolled).toBe(`${linesOf(12)}\n`);
  expect(scrollIntoView.mock.calls).toEqual([[{ block: 'nearest' }]]);
  const [top] = scrollIntoView.mock.contexts as HTMLElement[];
  expect(top?.nextElementSibling).toBe(textElement());
});
