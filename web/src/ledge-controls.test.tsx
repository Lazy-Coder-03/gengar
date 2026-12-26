import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ModelControl } from './ledge-controls.tsx';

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
