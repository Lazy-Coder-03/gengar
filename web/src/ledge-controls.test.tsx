import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { chatFiguresFrom } from './chat-figures.ts';
import { ContextControl, ModelControl } from './ledge-controls.tsx';

const NAME = 'Model and effort for the next message: Sonnet, medium';

function modelRoom() {
  return document.querySelector<HTMLElement>('.ledge-controls-model');
}

test('the model control says what the next message goes with', () => {
  render(
    <ModelControl
      choice={{ model: 'sonnet', effort: 'medium' }}
      isOpen={false}
      onOpen={() => {}}
    />,
  );
  const control = screen.getByRole('button', { name: NAME });
  expect(control.textContent).toBe('Sonnet, medium');
  expect(control.getAttribute('aria-haspopup')).toBe('dialog');
  expect(control.getAttribute('aria-expanded')).toBe('false');
  // The stylesheet of the sheet looks for this name.
  expect(modelRoom()).toBe(control);
});

test('a press opens and has the focus, which Safari does not give', () => {
  const onOpen = vi.fn();
  const choice = { model: 'opus', effort: 'max' } as const;
  const { rerender } = render(<ModelControl choice={choice} isOpen={false} onOpen={onOpen} />);
  const control = screen.getByRole('button', { name: /Opus, max$/ });
  fireEvent.click(control);
  expect(onOpen).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(control);
  rerender(<ModelControl choice={choice} isOpen onOpen={onOpen} />);
  expect(control.getAttribute('aria-expanded')).toBe('true');
});

test('without a choice it keeps its room, and takes no press or focus', () => {
  const onOpen = vi.fn();
  render(<ModelControl choice={undefined} isOpen={false} onOpen={onOpen} />);
  const room = modelRoom() as HTMLElement;
  expect(screen.queryByRole('button')).toBeNull();
  expect(room.textContent).toBe('');
  // The stylesheet takes the room from words that nobody sees or hears.
  expect(room.dataset.room).toBe('Sonnet, medium');
  expect(room.getAttribute('aria-hidden')).toBe('true');
  expect(room.tabIndex).toBe(-1);
  fireEvent.click(room);
  expect(onOpen).not.toHaveBeenCalled();
});

const newChat = chatFiguresFrom([]);

function contextUse(tokens: number) {
  return { tokens, limitTokens: 200_000, parts: [] };
}

test.each([
  ['a known use', { contextUse: contextUse(84_000) }, '42% full', '42% full'],
  ['a new or just cleared chat', {}, '0% full', '0% full'],
  ['a first reply that runs', { holdsNothing: false }, '0% full', '0% full'],
  ['a use that is not known', { hasEndedReplySinceClear: true }, '?% full', '?% full, not known'],
])('the context control says how full the context is: %s', (_, figures, words, spoken) => {
  render(<ContextControl figures={{ ...newChat, ...figures }} isOpen={false} onOpen={() => {}} />);
  const control = screen.getByRole('button', { name: `Context and cost: ${spoken}` });
  expect(control.textContent).toBe(words);
  expect(control.className).toBe('ledge-controls-context');
  expect(control.getAttribute('aria-haspopup')).toBe('dialog');
});

test('a press on the context control opens and has the focus', () => {
  const onOpen = vi.fn();
  const { rerender } = render(<ContextControl figures={newChat} isOpen={false} onOpen={onOpen} />);
  const control = screen.getByRole('button');
  expect(control.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(control);
  expect(onOpen).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(control);
  rerender(<ContextControl figures={newChat} isOpen onOpen={onOpen} />);
  expect(control.getAttribute('aria-expanded')).toBe('true');
});

test('without figures the context control keeps its room, and takes no press or focus', () => {
  const onOpen = vi.fn();
  render(<ContextControl figures={undefined} isOpen={false} onOpen={onOpen} />);
  const room = document.querySelector<HTMLElement>('.ledge-controls-context') as HTMLElement;
  expect(screen.queryByRole('button')).toBeNull();
  expect(room.textContent).toBe('');
  expect(room.getAttribute('aria-hidden')).toBe('true');
  expect(room.tabIndex).toBe(-1);
  fireEvent.click(room);
  expect(onOpen).not.toHaveBeenCalled();
});
