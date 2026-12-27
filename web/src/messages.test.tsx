import { act, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatState, Message, ReplyStatus } from './messages.tsx';
import type { ShownMessage, ToolCall } from './types.ts';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function reply(changes: Partial<ShownMessage> = {}): ShownMessage {
  return {
    id: '2',
    key: '2',
    role: 'assistant',
    text: '',
    readLength: 0,
    status: 'done',
    error: null,
    files: [],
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
    <ReplyStatus
      message={reply(changes)}
      awaitsFirstWord={false}
      endsWithStepLine={false}
      connectionLost={false}
      onNewChat={() => {}}
      {...props}
    />,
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

test('only a message just sent is marked as arriving, and only one taken back as leaving', () => {
  const role = 'assistant';
  const { container, rerender } = render(<Message role={role}>Hi.</Message>);
  const article = container.querySelector('article') as HTMLElement;
  expect(article.dataset).toMatchObject({ role: 'assistant' });
  expect(article.matches('[data-arrived], [data-leaving], [inert]')).toBe(false);
  rerender(
    <Message role={role} isArriving>
      Hi.
    </Message>,
  );
  expect(article.matches('[data-arrived]:not([data-leaving], [inert])')).toBe(true);
  // Its words are in the message box again, so nobody reads or presses them here.
  rerender(
    <Message role={role} isLeaving>
      Hi.
    </Message>,
  );
  expect(article.matches('[data-leaving][inert]:not([data-arrived])')).toBe(true);
  // The room is what gets smaller.
  expect(article.matches('.messages-room > article')).toBe(true);
});

function isWorking(container: HTMLElement) {
  return container.querySelector('.working-line') !== null;
}

test.each(['', 'Leeks'])(
  'the working line stays until a word is shown, not until one arrived (%j)',
  (text) => {
    const { container } = renderStatus({ status: 'running', text }, { awaitsFirstWord: true });
    expect(isWorking(container)).toBe(true);
    expect(container.textContent).toBe('Working');
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

test('the working line stays when a reply ended before its first word was shown', () => {
  const { container } = renderStatus({ text: 'Yes.' }, { awaitsFirstWord: true });
  expect(isWorking(container)).toBe(true);
});

test('running with words on screen shows nothing', () => {
  const { container } = renderStatus({ status: 'running', text: 'So far' });
  expect(container.innerHTML).toBe('');
});

function step(textPosition: number, status = 'running'): ToolCall {
  return {
    id: '4',
    parentToolCallId: null,
    name: 'Bash',
    status,
    textPosition,
    inputText: '{}',
    isInputCut: false,
    result: null,
    isResultCut: false,
  };
}

test.each([
  ['a step that runs at the end of the text', 'I look.', step(7), true],
  ['blanks alone after the step', 'I look.\n\n', step(7), true],
  ['a step that ended and nothing after it', 'I look.', step(7, 'done'), true],
  ['a step that runs with text after it', 'I look. Now', step(7), false],
])('the working line with %s: %s', (_, text, toolCall, isShown) => {
  const { container } = renderStatus({ status: 'running', text, toolCalls: [toolCall] });
  expect(isWorking(container)).toBe(isShown);
});

test('a reply that ended with a step has no working line', () => {
  const { container } = renderStatus({ text: 'I look.', toolCalls: [step(7, 'done')] });
  expect(container.innerHTML).toBe('');
});

test.each(['', 'So far'])('a lost connection is said under a running reply (%j)', (text) => {
  const { container } = renderStatus({ status: 'running', text }, { connectionLost: true });
  expect(container.textContent).toBe(
    'Connection lost. The reply carries on, and this page is reconnecting.',
  );
  // The line above it stands still.
  expect(container.firstElementChild?.matches('.working-line[data-still]')).toBe(true);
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

test.each([
  ['failed', 'No reply.'],
  ['interrupted', 'Cut off when the server restarted.'],
] as const)('Edit and send again under a failed reply: %s', (status, sentence) => {
  const onEditAgain = vi.fn();
  const { container } = renderStatus({ status }, { onEditAgain });
  const button = screen.getByRole('button', { name: 'Edit and send again' });
  expect(button.className).toBe('quiet-button messages-button');
  expect(button.getAttribute('type')).toBe('button');
  expect(button.previousElementSibling?.textContent).toBe(sentence);
  expect(container.lastElementChild).toBe(button);
  fireEvent.click(button);
  expect(onEditAgain).toHaveBeenCalledTimes(1);
});

test('no second press for 400 ms', () => {
  const onEditAgain = vi.fn();
  renderStatus({ status: 'failed' }, { onEditAgain });
  const button = screen.getByRole('button', { name: 'Edit and send again' });
  // Until it is prevented, the browser gives the focus to what is pressed.
  expect(fireEvent.mouseDown(button)).toBe(true);
  fireEvent.click(button);
  wait(399);
  // By then the focus is in the message box, and a phone's keyboard would close.
  expect(fireEvent.mouseDown(button)).toBe(false);
  fireEvent.click(button);
  expect(onEditAgain).toHaveBeenCalledTimes(1);
  wait(1);
  expect(fireEvent.mouseDown(button)).toBe(true);
  fireEvent.click(button);
  expect(onEditAgain).toHaveBeenCalledTimes(2);
});

test.each(['failed', 'interrupted'] as const)('no button without the handler: %s', (status) => {
  renderStatus({ status });
  expect(screen.queryByRole('button')).toBeNull();
});

test.each(['running', 'done', 'stopped', 'end-not-saved'] as const)(
  'a reply that is %s cannot be sent again',
  (status) => {
    renderStatus({ status, text: 'So far' }, { onEditAgain: () => {} });
    expect(screen.queryByRole('button', { name: 'Edit and send again' })).toBeNull();
  },
);

test.each([true, false])(
  'Edit and send again leaves its focus to the message list when it goes: focused %s',
  (isFocused) => {
    const list = (onEditAgain?: () => void) => (
      <StrictMode>
        <div className="message-list" tabIndex={-1}>
          <ReplyStatus
            message={reply({ status: 'failed' })}
            awaitsFirstWord={false}
            endsWithStepLine={false}
            connectionLost={false}
            onNewChat={() => {}}
            onEditAgain={onEditAgain}
          />
        </div>
      </StrictMode>
    );
    const { container, rerender } = render(list(() => {}));
    if (isFocused) screen.getByRole('button', { name: 'Edit and send again' }).focus();
    rerender(list());
    const focused = isFocused ? container.firstElementChild : document.body;
    expect(document.activeElement).toBe(focused);
  },
);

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

test('a deleted chat says so and offers New chat', () => {
  const onNewChat = vi.fn();
  const { container } = render(
    <ChatState state="deleted" onRetry={() => {}} onNewChat={onNewChat} />,
  );
  expect(container.textContent).toBe('This chat was deleted.New chat');
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(onNewChat).toHaveBeenCalledTimes(1);
});

test.each([
  ['deleted', 'This chat was deleted.'],
  ['missing', 'This chat does not exist.'],
] as const)('a %s chat tells of a text that went with it', (state, sentence) => {
  const { container } = render(
    <ChatState state={state} isTextGone={true} onRetry={() => {}} onNewChat={() => {}} />,
  );
  const lines = Array.from(container.children, (line) => line.textContent);
  expect(lines).toEqual([sentence, 'What you had not sent is gone too.', 'New chat']);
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
        awaitsFirstWord={false}
        endsWithStepLine={false}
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
