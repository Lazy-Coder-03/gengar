import { act, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatState, Message, ReplyStatus } from './messages.tsx';
import type { ShownMessage } from './types.ts';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function reply(changes: Partial<ShownMessage> = {}): ShownMessage {
  return {
    id: '2',
    role: 'assistant',
    text: '',
    status: 'done',
    error: null,
    toolCalls: [],
    commands: [],
    ...changes,
  };
}

function renderStatus(
  changes: Partial<ShownMessage>,
  props: Partial<ComponentProps<typeof ReplyStatus>> = {},
) {
  return render(
    <ReplyStatus message={reply(changes)} connectionLost={false} onNewChat={() => {}} {...props} />,
  );
}

function hasAlertMark(element: HTMLElement) {
  return element.querySelector('svg[aria-hidden="true"]') !== null;
}

function skeletons(container: HTMLElement) {
  return container.querySelectorAll('.skeleton').length;
}

function wait(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

test('a sent message is an article under a hidden "You", marked as the owner\'s', () => {
  // biome-ignore lint/a11y/useValidAriaRole: the role of a message, not an ARIA role
  render(<Message role="user">Water the plants</Message>);
  const article = screen.getByRole('article');
  const heading = screen.getByRole('heading', { level: 2, name: 'You' });
  expect(article.firstElementChild).toBe(heading);
  expect(heading.className).toBe('visually-hidden');
  expect(article.dataset.role).toBe('user');
});

test('a reply is an article under a hidden "Gengar"', () => {
  render(
    // biome-ignore lint/a11y/useValidAriaRole: the role of a message, not an ARIA role
    <Message role="assistant">
      <p>Done.</p>
    </Message>,
  );
  expect(screen.getByRole('heading', { level: 2, name: 'Gengar' })).toBeDefined();
  expect(screen.getByRole('article').dataset.role).toBe('assistant');
});

test('a sent message keeps its line breaks and is not read as Markdown', () => {
  const text = '# not a heading\n**not bold**';
  // biome-ignore lint/a11y/useValidAriaRole: the role of a message, not an ARIA role
  render(<Message role="user">{text}</Message>);
  expect(screen.getByRole('article').lastChild?.textContent).toBe(text);
  expect(screen.getAllByRole('heading')).toHaveLength(1);
});

test('running with no words shows "Working"', () => {
  const { container } = renderStatus({ status: 'running' });
  expect(container.textContent).toBe('Working');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('running with words shows nothing', () => {
  const { container } = renderStatus({ status: 'running', text: 'So far' });
  expect(container.textContent).toBe('');
});

test.each(['', 'So far'])('a lost connection is said under a running reply (%j)', (text) => {
  const { container } = renderStatus({ status: 'running', text }, { connectionLost: true });
  expect(container.textContent).toBe(
    'Connection lost. The reply carries on, and this page is reconnecting.',
  );
});

test('a lost connection says nothing under a reply that ended', () => {
  const { container } = renderStatus(
    { status: 'done', text: 'All of it' },
    { connectionLost: true },
  );
  expect(container.textContent).toBe('');
});

test('a done reply has no mark at all', () => {
  const { container } = renderStatus({ status: 'done', text: 'All of it' });
  expect(container.innerHTML).toBe('');
});

test('a message without a status has no line', () => {
  const { container } = renderStatus({ status: null });
  expect(container.innerHTML).toBe('');
});

test('a stopped reply shows "Stopped", which is no failure', () => {
  const { container } = renderStatus({ status: 'stopped', text: 'So far' });
  expect(container.textContent).toBe('Stopped');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a reply that failed with no text shows the mark and "No reply."', () => {
  renderStatus({ status: 'failed', error: 'The model is busy' });
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe('No reply. The model is busy.');
  expect(hasAlertMark(alert)).toBe(true);
});

test('a reply that failed with text broke off', () => {
  renderStatus({ status: 'failed', text: 'So far', error: 'The model is busy' });
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe('The reply broke off. The model is busy.');
  expect(hasAlertMark(alert)).toBe(true);
});

test.each([
  ['', 'No reply.'],
  ['So far', 'The reply broke off.'],
])('a failure without a sentence from the server says only what happened (%j)', (text, line) => {
  renderStatus({ status: 'failed', text });
  expect(screen.getByRole('alert').textContent).toBe(line);
});

test('an interrupted reply says it was cut off', () => {
  const { container } = renderStatus({ status: 'interrupted', text: 'So far' });
  expect(container.textContent).toBe('Cut off when the server restarted.');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a reply whose end was not saved says so and offers a new chat', () => {
  const onNewChat = vi.fn();
  renderStatus({ status: 'end-not-saved', text: 'All of it' }, { onNewChat });
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe(
    'The reply could not be saved yet. The server tries again when you send the next message here. A new chat works too.',
  );
  expect(hasAlertMark(alert)).toBe(true);
  const button = screen.getByRole('button', { name: 'New chat' });
  expect(button.className).toContain('quiet-button');
  expect(button.getAttribute('type')).toBe('button');
  expect(alert.contains(button)).toBe(false);
  fireEvent.click(button);
  expect(onNewChat).toHaveBeenCalledTimes(1);
});

test('the new chat shows its one sentence', () => {
  const { container } = render(<ChatState state="new" onRetry={() => {}} onNewChat={() => {}} />);
  expect(container.textContent).toBe('The reply keeps going while you are away.');
  expect(container.firstElementChild?.className).toBe('messages-new-chat');
  expect(screen.queryByRole('button')).toBeNull();
});

test('loading shows nothing for 300 ms and then three skeleton blocks', () => {
  const { container } = render(
    <ChatState state="loading" onRetry={() => {}} onNewChat={() => {}} />,
  );
  wait(299);
  expect(container.innerHTML).toBe('');
  wait(1);
  expect(skeletons(container)).toBe(3);
  expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
});

test('a load that ends in time leaves no timer behind', () => {
  const view = render(<ChatState state="loading" onRetry={() => {}} onNewChat={() => {}} />);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test('loading again waits again', () => {
  const props = { onRetry: () => {}, onNewChat: () => {} };
  const { container, rerender } = render(<ChatState state="loading" {...props} />);
  wait(300);
  rerender(<ChatState state="not-loaded" {...props} />);
  rerender(<ChatState state="loading" {...props} />);
  expect(container.innerHTML).toBe('');
});

test('a chat that did not load says so with the mark and offers "Try again"', () => {
  const onRetry = vi.fn();
  render(<ChatState state="not-loaded" onRetry={onRetry} onNewChat={() => {}} />);
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe('This chat did not load.');
  expect(hasAlertMark(alert)).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});

test('a missing chat says so and offers "New chat"', () => {
  const onNewChat = vi.fn();
  const { container } = render(
    <ChatState state="missing" onRetry={() => {}} onNewChat={onNewChat} />,
  );
  expect(container.querySelector('p')?.textContent).toBe('This chat does not exist.');
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(onNewChat).toHaveBeenCalledTimes(1);
});

// Each of these buttons leaves the page on its press and would take the focus with it.
test.each([
  [
    'Try again',
    (press: () => void) => <ChatState state="not-loaded" onRetry={press} onNewChat={() => {}} />,
  ],
  [
    'New chat',
    (press: () => void) => <ChatState state="missing" onRetry={() => {}} onNewChat={press} />,
  ],
  [
    'New chat',
    (press: () => void) => (
      <ReplyStatus
        message={reply({ status: 'end-not-saved' })}
        connectionLost={false}
        onNewChat={press}
      />
    ),
  ],
])('"%s" hands the focus to the message list before it acts', (name, view) => {
  let focusedAtPress: Element | null = null;
  const { container } = render(
    <StrictMode>
      <div className="message-list" tabIndex={-1}>
        {view(() => {
          focusedAtPress = document.activeElement;
        })}
      </div>
    </StrictMode>,
  );
  const button = screen.getByRole('button', { name });
  button.focus();
  fireEvent.click(button);
  expect(focusedAtPress).toBe(container.firstElementChild);
});
