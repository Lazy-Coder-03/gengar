import { fireEvent, render, screen } from '@testing-library/react';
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
  ['exactly 1,000 characters', 'a'.repeat(1_000), ['a'.repeat(1_000)]],
  ['1,000 characters in two lines', `a\n${'b'.repeat(998)}`, [`a\n${'b'.repeat(998)}`]],
  ['one long line', 'a'.repeat(2_001), ['a'.repeat(1_000), 'a'.repeat(1_000), 'a']],
  [
    'cut after the last line break',
    `a\n${'b'.repeat(500)}\n${'c'.repeat(600)}`,
    [`a\n${'b'.repeat(500)}\n`, 'c'.repeat(600)],
  ],
  ['a line break as the 1,000th character', `${'a'.repeat(999)}\nb`, [`${'a'.repeat(999)}\n`, 'b']],
  ['a line break as the 1,001st character', `${'a'.repeat(1_000)}\nb`, ['a'.repeat(1_000), '\nb']],
  [
    'an emoji over the cut',
    `${'a'.repeat(999)}🙂${'b'.repeat(1_000)}`,
    ['a'.repeat(999), `🙂${'b'.repeat(998)}`, 'bb'],
  ],
  ['an emoji before the cut', `${'a'.repeat(998)}🙂b`, [`${'a'.repeat(998)}🙂`, 'b']],
])('the pieces of a text: %s', (_, text, expected) => {
  render(block({ text, isWhole: true }));
  expect(pieces()).toEqual(expected);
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
