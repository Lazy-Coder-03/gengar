import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { Explanation } from './explanation.tsx';
import type { ExplanationState } from './explanation-state.ts';

const REFUSED: ExplanationState = {
  kind: 'refused',
  sentence: 'This cycle’s credit of $200 is used up',
  canAskAgain: true,
};

type Shown = {
  text?: string | null;
  state?: ExplanationState;
  commandIs?: 'below' | 'above';
  onAskAgain?(): void;
};

function explanation({ text = null, state, commandIs = 'below', onAskAgain = () => {} }: Shown) {
  return <Explanation text={text} state={state} commandIs={commandIs} onAskAgain={onAskAgain} />;
}

function shownParagraphs() {
  return [...document.querySelectorAll('p')].map((paragraph) => paragraph.textContent);
}

function askAgain() {
  return screen.queryByRole('button', { name: 'Ask again' });
}

test('an explanation with markup is shown as text', () => {
  const text =
    'It **deletes** <b>notes</b>.\n\nSee [this](https://example.com) https://example.com';
  render(explanation({ text }));
  const shown = document.querySelector('.explanation-text');
  expect(shown?.textContent).toBe(text);
  expect(shown?.children).toHaveLength(0);
  expect(shown?.getAttribute('dir')).toBe('auto');
});

test('the sentence names where the command is', () => {
  const { rerender } = render(explanation({ text: 'It lists files.' }));
  expect(shownParagraphs()).toEqual([
    'It lists files.',
    'Written by a small model. It can be wrong: what counts is the command below.',
  ]);
  rerender(explanation({ text: 'It lists files.', commandIs: 'above' }));
  expect(shownParagraphs()[1]).toBe(
    'Written by a small model. It can be wrong: what counts is the command above.',
  );
});

test.each<ExplanationState>([
  { kind: 'on-its-way' },
  { kind: 'none' },
  REFUSED,
  { kind: 'no-answer' },
])('a text wins over the state $kind', (state) => {
  render(explanation({ text: 'It lists files.', state }));
  expect(shownParagraphs()[0]).toBe('It lists files.');
  expect(shownParagraphs()).toHaveLength(2);
  expect(askAgain()).toBeNull();
});

test.each<[string, ExplanationState | undefined, string]>([
  ['no state', undefined, 'The explanation is on its way.'],
  ['on-its-way', { kind: 'on-its-way' }, 'The explanation is on its way.'],
  ['none', { kind: 'none' }, 'There is no explanation. Read the command itself.'],
  [
    'refused',
    REFUSED,
    'There is no explanation. This cycle’s credit of $200 is used up. Read the command itself.',
  ],
  [
    'no-answer',
    { kind: 'no-answer' },
    'There is no explanation: the server did not answer. Read the command itself.',
  ],
])('each state of a try has its words: %s', (_, state, words) => {
  render(explanation({ state }));
  expect(shownParagraphs()).toEqual([words]);
  expect(document.querySelector('p')?.className).toBe('explanation-note');
  expect(document.querySelector('svg')).toBeNull();
});

test('Ask again is offered only when a try ended', () => {
  const onAskAgain = vi.fn();
  const { rerender } = render(explanation({ onAskAgain }));
  expect(askAgain()).toBeNull();
  rerender(explanation({ onAskAgain, state: { kind: 'on-its-way' } }));
  expect(askAgain()).toBeNull();

  const ended: ExplanationState[] = [{ kind: 'none' }, { kind: 'no-answer' }, REFUSED];
  for (const state of ended) {
    onAskAgain.mockClear();
    rerender(explanation({ onAskAgain, state }));
    fireEvent.click(askAgain() as HTMLElement);
    expect(onAskAgain.mock.calls).toEqual([[]]);
  }
});

test('what can never be explained has no Ask again', () => {
  render(explanation({ state: { ...REFUSED, canAskAgain: false } }));
  expect(shownParagraphs()[0]).toContain('Read the command itself.');
  expect(askAgain()).toBeNull();
});

// jsdom has no layout, so these read the stylesheet itself.
const stylesheet = readFileSync(join(import.meta.dirname, 'explanation.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

// What the first rule written with exactly this selector declares.
function declared(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[{}]) *${escaped} \\{([^}]*)\\}`).exec(stylesheet)?.[1] ?? '';
}

test('the text keeps its line breaks, is never cut and stands apart from the text around it', () => {
  const text = declared('.explanation-text');
  expect(text).toContain('unicode-bidi: isolate;');
  expect(text).toContain('white-space: pre-wrap;');
  expect(text).toContain('overflow-wrap: anywhere;');
  expect(stylesheet).not.toMatch(/overflow[-xy]*: (?!clip;)|height: (?!44px;)|line-clamp/);
});

test('the text is set off as a quotation, and its marks stay off the command', () => {
  const text = declared('.explanation-text');
  expect(text).toContain('border-left: 1px solid var(--color-line);');
  expect(text).toContain('padding-left: var(--space-12);');
  expect(text).toContain('overflow-y: clip;');
});

test('the text fades in, at once with reduced motion', () => {
  // The token is 0 ms with reduced motion.
  expect(declared('.explanation-text')).toContain(
    'animation: explanation-fade var(--motion-feedback);',
  );
  expect(stylesheet).toContain('@keyframes explanation-fade { from { opacity: 0; } }');
});

test('what stands in place of a text is quiet, and Ask again is 44 px high', () => {
  expect(declared('.explanation-note')).toContain('color: var(--color-text-muted);');
  expect(stylesheet).not.toContain('--color-danger');
  expect(declared('.explanation-ask-again')).toContain('min-height: 44px;');
  expect(declared('.explanation-ask-again:hover')).toContain('var(--color-selected)');
  expect(declared('.explanation-ask-again:active')).toContain('var(--color-line)');
});
