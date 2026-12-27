import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { DecisionButtons } from './decision-buttons.tsx';

const onDecide = vi.fn();

beforeEach(() => {
  onDecide.mockReset();
  vi.useFakeTimers();
  return () => {
    vi.useRealTimers();
  };
});

type Shown = { canAllow?: boolean; rowSentence?: string; pending?: 'allow' | 'deny' };

function card({ canAllow = true, rowSentence, pending }: Shown = {}) {
  return (
    <StrictMode>
      <h3>Gengar wants to run a command</h3>
      <p id="reason">It waits for your decision.</p>
      <DecisionButtons
        canAllow={canAllow}
        rowSentence={rowSentence}
        pending={pending}
        describedBy="reason"
        deny={{ words: 'Deny', pendingWords: 'Denying', onPress: () => onDecide('deny') }}
        allow={{ words: 'Allow', pendingWords: 'Allowing', onPress: () => onDecide('allow') }}
      />
    </StrictMode>
  );
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function row() {
  return document.querySelector('.decision-buttons-sentence') as HTMLElement;
}

function isReady(name: string) {
  return button(name).getAttribute('aria-disabled') === 'false';
}

function wait(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function tap(element: Element) {
  fireEvent.pointerDown(element);
  fireEvent.pointerUp(element);
  fireEvent.click(element, { detail: 1 });
}

/** The buttons after they have stood still for long enough. */
function renderReady(shown: Shown = {}) {
  const rendered = render(card(shown));
  wait(800);
  return rendered;
}

test('Deny comes before Allow', () => {
  render(card());
  expect(screen.getAllByRole('button').map((each) => each.textContent)).toEqual(['Deny', 'Allow']);
});

test('a button that is not ready says so and stays reachable', () => {
  render(card());
  for (const name of ['Deny', 'Allow']) {
    expect(isReady(name)).toBe(false);
    expect(button(name).hasAttribute('disabled')).toBe(false);
    button(name).focus();
    expect(document.activeElement).toBe(button(name));
  }
  wait(800);
  expect(isReady('Deny')).toBe(true);
  expect(isReady('Allow')).toBe(true);
  expect(document.activeElement).toBe(button('Allow'));
});

test('a button that is not ready keeps the focus it had', () => {
  const { rerender } = renderReady();
  button('Allow').focus();
  rerender(card({ canAllow: false }));
  expect(isReady('Allow')).toBe(false);
  expect(document.activeElement).toBe(button('Allow'));
});

test('Deny can be pressed while Allow cannot', () => {
  renderReady({ canAllow: false });
  expect(isReady('Deny')).toBe(true);
  expect(isReady('Allow')).toBe(false);
  tap(button('Allow'));
  fireEvent.keyDown(button('Allow'), { key: 'Enter' });
  fireEvent.click(button('Allow'));
  expect(onDecide).not.toHaveBeenCalled();
  tap(button('Deny'));
  expect(onDecide.mock.calls).toEqual([['deny']]);
});

test('Allow that becomes ready does not make Deny wait', () => {
  const { rerender } = renderReady({ canAllow: false });
  rerender(card({ canAllow: true }));
  expect(isReady('Deny')).toBe(true);
  expect(isReady('Allow')).toBe(false);
  wait(800);
  expect(isReady('Allow')).toBe(true);
});

test('nothing but Allow allows', () => {
  render(card({ rowSentence: 'You can allow it once the reply has ended.' }));
  tap(button('Allow'));
  fireEvent.keyDown(button('Allow'), { key: 'Enter' });
  wait(800);
  expect(onDecide).not.toHaveBeenCalled();

  fireEvent.keyDown(button('Allow'), { key: 'Enter', repeat: true });
  fireEvent.keyDown(button('Allow'), { key: 'Escape' });
  fireEvent.mouseOver(button('Allow'));
  button('Allow').focus();
  tap(row());
  tap(row().parentElement as HTMLElement);
  tap(button('Deny').parentElement as HTMLElement);
  tap(screen.getByRole('heading'));
  for (const element of [row(), screen.getByRole('heading'), document.body]) {
    fireEvent.keyDown(element, { key: 'Enter' });
    fireEvent.keyDown(element, { key: ' ' });
  }
  expect(onDecide).not.toHaveBeenCalled();

  tap(button('Deny'));
  wait(800);
  fireEvent.keyDown(button('Deny'), { key: 'Enter' });
  expect(onDecide.mock.calls).toEqual([['deny'], ['deny']]);
});

test('nothing but Allow allows: a press of it does, once', () => {
  renderReady();
  tap(button('Allow'));
  tap(button('Allow'));
  fireEvent.keyDown(button('Allow'), { key: 'Enter', repeat: true });
  expect(onDecide.mock.calls).toEqual([['allow']]);
});

test.each([
  ['allow', ['Deny', 'Allowing']],
  ['deny', ['Denying', 'Allow']],
] as const)('a pending decision is named in its button: %s', (pending, words) => {
  const { rerender } = renderReady();
  rerender(card({ pending }));
  expect(screen.getAllByRole('button').map((each) => each.textContent)).toEqual(words);
  wait(5000);
  for (const word of words) {
    expect(isReady(word)).toBe(false);
    tap(button(word));
    fireEvent.keyDown(button(word), { key: 'Enter' });
  }
  expect(onDecide).not.toHaveBeenCalled();
});

test('after a decision that did not arrive both buttons wait and can be pressed again', () => {
  const { rerender } = renderReady({ pending: 'allow' });
  rerender(card());
  tap(button('Allow'));
  expect(onDecide).not.toHaveBeenCalled();
  wait(800);
  tap(button('Allow'));
  expect(onDecide.mock.calls).toEqual([['allow']]);
});

test('the row keeps its place', () => {
  const { rerender } = render(card());
  const emptyRow = row();
  expect(emptyRow.textContent).toBe('');
  rerender(card({ rowSentence: 'You can allow it once there is an explanation.' }));
  expect(row()).toBe(emptyRow);
  expect(row().textContent).toBe('You can allow it once there is an explanation.');
  expect(row().previousElementSibling?.contains(button('Allow'))).toBe(true);
});

test('both buttons are described by the card and by the row under them', () => {
  render(card({ rowSentence: 'You can allow it once the reply has ended.' }));
  for (const name of ['Deny', 'Allow']) {
    const ids = button(name).getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'It waits for your decision.',
      'You can allow it once the reply has ended.',
    ]);
  }
});

test('the caller names the buttons and says what a press does', () => {
  const onCancel = vi.fn();
  const onAllow = vi.fn();
  const other = (pending?: 'allow') => (
    <DecisionButtons
      canAllow
      rowSentence={undefined}
      pending={pending}
      describedBy="reason"
      deny={{ words: 'Cancel', onPress: onCancel }}
      allow={{ words: 'Always allow', pendingWords: 'Allowing', onPress: onAllow }}
    />
  );
  const { rerender } = render(other());
  wait(800);
  tap(button('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(onAllow).not.toHaveBeenCalled();
  tap(button('Always allow'));
  expect(onAllow).toHaveBeenCalledTimes(1);
  rerender(other('allow'));
  expect(screen.getAllByRole('button').map((each) => each.textContent)).toEqual([
    'Cancel',
    'Allowing',
  ]);
  // The stylesheet keeps the width of these words.
  expect(button('Allowing').dataset.words).toBe('Always allow');
});

test('a button in the row describes neither Deny nor Allow', () => {
  render(
    <DecisionButtons
      canAllow
      rowSentence={undefined}
      rowButton={<button type="button">More</button>}
      pending={undefined}
      describedBy="reason"
      deny={{ words: 'Deny', onPress: () => {} }}
      allow={{ words: 'Allow', onPress: () => {} }}
    />,
  );
  expect(row().contains(button('More'))).toBe(true);
  for (const name of ['Deny', 'Allow']) {
    expect(button(name).getAttribute('aria-describedby')).toBe('reason');
  }
});
