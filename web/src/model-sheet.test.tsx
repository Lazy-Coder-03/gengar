import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { EFFORTS, MODELS, modelName } from './model-choice.ts';
import { ModelSheet } from './model-sheet.tsx';
import type { Choice } from './types.ts';

const onChoose = vi.fn();
const onClose = vi.fn();
const calls: string[] = [];

// The dialog remembers its last change from one test to the next. A browser's clock never goes back,
// so each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;

// jsdom has no modal dialog: these do what the browser does that the sheet relies on.
beforeEach(() => {
  vi.useFakeTimers();
  testCount += 1;
  vi.advanceTimersByTime(testCount * LONGER_THAN_A_TEST);
  HTMLDialogElement.prototype.showModal = function show() {
    this.open = true;
    this.querySelector('button')?.focus();
  };
  HTMLDialogElement.prototype.close = function hide() {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
  calls.length = 0;
  onChoose.mockImplementation((choice: Choice) => calls.push(`choose ${choice.model}`));
  onClose.mockImplementation(() => calls.push('close'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

const sonnetMedium: Choice = { model: 'sonnet', effort: 'medium' };

type PageProps = { startAt?: 'model' | 'effort'; choice?: Choice };

function Page({ startAt = 'model', choice = sonnetMedium }: PageProps) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      <ModelSheet
        open={isOpen}
        choice={choice}
        startAt={startAt}
        onChoose={onChoose}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
      />
    </>
  );
}

function pass(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function opener() {
  return screen.getByRole('button', { name: 'Opener' });
}

function press(element: Element) {
  act(() => (element as HTMLElement).focus());
  fireEvent.click(element);
  pass(400);
}

function openSheet(props: PageProps = {}) {
  render(<Page {...props} />, { wrapper: StrictMode });
  press(opener());
}

function dialog() {
  return document.querySelector('dialog') as HTMLDialogElement;
}

function option(name: string) {
  return screen.getByRole('radio', { name });
}

function namesIn(group: string) {
  const radios = within(screen.getByRole('radiogroup', { name: group })).getAllByRole('radio');
  return radios.map((radio) => radio.textContent);
}

function chosenNames() {
  return screen.getAllByRole('radio', { checked: true }).map((radio) => radio.textContent);
}

// A browser clicks a button with each Enter and Space that is not prevented.
function pressKey(key: string) {
  const target = document.activeElement as HTMLElement;
  const event = createEvent.keyDown(target, { key });
  const isLeftToTheBrowser = fireEvent(target, event);
  if (isLeftToTheBrowser && (key === 'Enter' || key === ' ')) fireEvent.click(target);
}

test('two named groups of radios', () => {
  openSheet();
  expect(screen.getByRole('dialog', { name: 'Model and effort' })).toBe(dialog());
  expect(screen.getByRole('heading', { name: 'Model and effort' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  expect(screen.getAllByRole('radiogroup')).toHaveLength(2);
  expect(namesIn('Model')).toEqual(['Sonnet', 'Opus', 'Haiku', 'Fable']);
  expect(namesIn('Effort')).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  expect(chosenNames()).toEqual(['Sonnet', 'medium']);
  expect(option('Opus').getAttribute('aria-checked')).toBe('false');
});

test('the radios of each group are exactly MODELS and EFFORTS', () => {
  openSheet();
  expect(namesIn('Model')).toEqual(MODELS.map(modelName));
  expect(namesIn('Effort')).toEqual(EFFORTS);
  // A list of its own would go its own way with the next model.
  const component = readFileSync(join(import.meta.dirname, 'model-sheet.tsx'), 'utf8');
  for (const name of [...MODELS, ...EFFORTS]) expect(component).not.toContain(`'${name}'`);
});

test('a press chooses and closes', () => {
  openSheet();
  fireEvent.click(option('Opus'));
  expect(onChoose).toHaveBeenCalledExactlyOnceWith({ model: 'opus', effort: 'medium' });
  expect(calls).toEqual(['choose opus', 'close']);
  expect(dialog().open).toBe(false);
  expect(document.activeElement).toBe(opener());
});

test('a press on an effort chooses the whole choice', () => {
  openSheet();
  fireEvent.click(option('xhigh'));
  expect(onChoose).toHaveBeenCalledExactlyOnceWith({ model: 'sonnet', effort: 'xhigh' });
});

test.each(['Enter', ' '])('the key "%s" on an option chooses and closes', (key) => {
  openSheet();
  act(() => option('Haiku').focus());
  pressKey(key);
  expect(onChoose).toHaveBeenCalledExactlyOnceWith({ model: 'haiku', effort: 'medium' });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test.each(['Sonnet', 'medium'])('the chosen option %s only closes', (name) => {
  openSheet();
  fireEvent.click(option(name));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onChoose).not.toHaveBeenCalled();
  expect(dialog().open).toBe(false);
});

test('Close, Escape and the scrim choose nothing', () => {
  openSheet();
  // What the browser does on Escape and on a phone's Back.
  const pressEscape = () => {
    dialog().close();
    pass(0);
  };
  for (const close of [
    () => fireEvent.click(screen.getByRole('button', { name: 'Close' })),
    pressEscape,
    () => fireEvent.click(dialog()),
  ]) {
    close();
    expect(dialog().open).toBe(false);
    expect(document.activeElement).toBe(opener());
    pass(400);
    press(opener());
    expect(dialog().open).toBe(true);
  }
  expect(onClose).toHaveBeenCalledTimes(3);
  expect(onChoose).not.toHaveBeenCalled();
});

test('arrows move and choose nothing', () => {
  openSheet();
  const moves = [
    ['ArrowRight', 'Opus'],
    ['ArrowDown', 'Haiku'],
    ['End', 'Fable'],
    ['ArrowRight', 'Sonnet'],
    ['ArrowLeft', 'Fable'],
    ['ArrowUp', 'Haiku'],
    ['Home', 'Sonnet'],
  ] as const;
  for (const [key, name] of moves) {
    pressKey(key);
    expect(document.activeElement).toBe(option(name));
  }
  act(() => option('medium').focus());
  pressKey('End');
  expect(document.activeElement).toBe(option('max'));
  pressKey('ArrowRight');
  expect(document.activeElement).toBe(option('low'));
  expect(chosenNames()).toEqual(['Sonnet', 'medium']);
  expect(onChoose).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test("an arrow does not scroll the sheet, and the browser's own keys are left alone", () => {
  openSheet();
  const target = document.activeElement as HTMLElement;
  expect(fireEvent.keyDown(target, { key: 'ArrowDown' })).toBe(false);
  expect(fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Tab' })).toBe(true);
  const back = { key: 'ArrowLeft', altKey: true };
  expect(fireEvent.keyDown(document.activeElement as HTMLElement, back)).toBe(true);
  expect(document.activeElement).toBe(option('Opus'));
});

function tabStops() {
  const radios = screen.getAllByRole('radio');
  return radios.filter((radio) => radio.tabIndex === 0).map((radio) => radio.textContent);
}

test('each group is one stop for Tab, where its focus is, else its chosen one', () => {
  openSheet();
  expect(tabStops()).toEqual(['Sonnet', 'medium']);
  pressKey('ArrowRight');
  expect(tabStops()).toEqual(['Opus', 'medium']);
  act(() => option('medium').focus());
  expect(tabStops()).toEqual(['Sonnet', 'medium']);
});

test.each([
  ['model', 'Fable'],
  ['effort', 'max'],
] as const)('the focus starts on the chosen one, asked for the %s', (startAt, name) => {
  openSheet({ startAt, choice: { model: 'fable', effort: 'max' } });
  expect(document.activeElement).toBe(option(name));
});

test('the focus starts on the chosen one again when the sheet opens anew', () => {
  openSheet();
  pressKey('End');
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  pass(400);
  press(opener());
  expect(document.activeElement).toBe(option('Sonnet'));
});

test('the focus goes where the page says when what had it before is gone', () => {
  const field = document.body.appendChild(document.createElement('textarea'));
  const props = { startAt: 'model', choice: sonnetMedium, onChoose, onClose } as const;
  const { rerender } = render(<ModelSheet {...props} open focusAfterClose={() => field} />);
  rerender(<ModelSheet {...props} open={false} focusAfterClose={() => field} />);
  expect(document.activeElement).toBe(field);
  field.remove();
});
