import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Ledge } from './ledge.tsx';
import type { Notice } from './types.ts';

type Props = Parameters<typeof Ledge>[0];

let touchDevice = false;

beforeEach(() => {
  touchDevice = false;
  vi.useFakeTimers();
  // jsdom has no matchMedia.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)' && touchDevice,
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderLedge(changes: Partial<Props> = {}) {
  const props: Props = {
    chatKey: '1',
    text: '',
    onTextChange: vi.fn(),
    phase: 'idle',
    connectionLost: false,
    canSend: true,
    notice: undefined,
    onSend: vi.fn(),
    onStop: vi.fn(),
    ...changes,
  };
  const view = render(<Ledge {...props} />);
  return {
    props,
    change(next: Partial<Props>) {
      Object.assign(props, next);
      view.rerender(<Ledge {...props} />);
    },
  };
}

function field() {
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
}

function mainButton() {
  const button = document.querySelector<HTMLButtonElement>('.ledge-button');
  if (!button) throw new Error('the ledge has no main button');
  return button;
}

function state() {
  return document.querySelector('form')?.dataset.state;
}

function cannotPress() {
  return mainButton().getAttribute('aria-disabled') === 'true';
}

function wait(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

test.each(['', '  \n '])('empty or only spaces (%j): Send cannot be pressed', (text) => {
  const { props } = renderLedge({ text });
  expect(mainButton().textContent).toBe('Send');
  expect(cannotPress()).toBe(true);
  expect(mainButton().disabled).toBe(false);
  expect(state()).toBe('out');
  expect(field().placeholder).toBe('Write a message');
  expect(field().readOnly).toBe(false);
  fireEvent.click(mainButton());
  expect(props.onSend).not.toHaveBeenCalled();
});

test('a box that takes nothing says so', () => {
  const notice: Notice = { text: 'Not sent.', action: { label: 'Undo', onPress: vi.fn() } };
  const { props, change } = renderLedge({ text: 'hello', phase: 'sending' });
  field().focus();
  change({ phase: 'idle', text: '', notice, takesNothing: true });
  expect(field().placeholder).toBe('Nothing can be sent here');
  expect(field().parentElement?.dataset.text).toBe('Nothing can be sent here');
  expect(field().readOnly).toBe(true);
  expect(document.activeElement).toBe(field());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.querySelector('.ledge')?.textContent).not.toContain('Not sent.');
  expect(state()).toBe('out');
  expect(mainButton().textContent).toBe('Send');

  // Whatever the page still says of the text.
  change({ text: 'hello', canSend: true });
  expect(cannotPress()).toBe(true);
  fireEvent.click(mainButton());
  fireEvent.keyDown(field(), { key: 'Enter' });
  fireEvent.keyDown(field(), { key: 'Enter', repeat: true });
  expect(props.onSend).not.toHaveBeenCalled();
});

test('text ready: the state is ready and a press sends', () => {
  const { props } = renderLedge({ text: 'hello' });
  expect(mainButton().textContent).toBe('Send');
  expect(cannotPress()).toBe(false);
  expect(state()).toBe('ready');
  expect(field().readOnly).toBe(false);
  // The stylesheet sizes the field from this copy of its text.
  expect(field().parentElement?.dataset.text).toBe('hello');
  fireEvent.click(mainButton());
  expect(props.onSend).toHaveBeenCalledOnce();
});

test('sending: the word changes after 200 ms and the field is read-only', () => {
  const { props, change } = renderLedge({ text: 'hello' });
  change({ phase: 'sending' });
  expect(state()).toBe('sending');
  expect(cannotPress()).toBe(true);
  expect(field().readOnly).toBe(true);
  expect(field().value).toBe('hello');
  wait(199);
  expect(mainButton().textContent).toBe('Send');
  wait(1);
  expect(mainButton().textContent).toBe('Sending');
  wait(400);
  fireEvent.click(mainButton());
  expect(props.onSend).not.toHaveBeenCalled();
});

test('a second send waits 200 ms for its word again', () => {
  const { change } = renderLedge({ text: 'hello', phase: 'sending' });
  wait(200);
  change({ phase: 'idle' });
  expect(mainButton().textContent).toBe('Send');
  change({ phase: 'sending' });
  expect(mainButton().textContent).toBe('Send');
});

test('a send answered at once leaves no word behind for the next', () => {
  const { change } = renderLedge({ text: 'hello', phase: 'sending' });
  wait(100);
  change({ phase: 'idle' });
  change({ phase: 'sending' });
  wait(150);
  expect(mainButton().textContent).toBe('Send');
  wait(50);
  expect(mainButton().textContent).toBe('Sending');
});

test('reply running: Stop, and the field takes the next message', () => {
  const { props } = renderLedge({ phase: 'running' });
  expect(mainButton().textContent).toBe('Stop');
  expect(cannotPress()).toBe(false);
  expect(state()).toBe('running');
  expect(field().readOnly).toBe(false);
  fireEvent.click(mainButton());
  expect(props.onStop).toHaveBeenCalledOnce();
});

test('stopping: cannot be pressed, and the reply still counts as running', () => {
  const { props } = renderLedge({ phase: 'stopping', text: 'next' });
  expect(mainButton().textContent).toBe('Stopping');
  expect(cannotPress()).toBe(true);
  expect(state()).toBe('running');
  expect(field().readOnly).toBe(false);
  fireEvent.click(mainButton());
  expect(props.onStop).not.toHaveBeenCalled();
  expect(props.onSend).not.toHaveBeenCalled();
});

test('connection lost while running: Stop, and the state is lost', () => {
  renderLedge({ phase: 'running', connectionLost: true });
  expect(mainButton().textContent).toBe('Stop');
  expect(cannotPress()).toBe(false);
  expect(state()).toBe('lost');
  expect(field().readOnly).toBe(false);
});

test('not sent: the text is kept under the notice and Send is ready again', () => {
  const { change } = renderLedge({ text: 'hello', phase: 'sending' });
  change({ phase: 'idle', notice: { text: 'Not sent.' } });
  expect(screen.getByRole('alert').textContent).toBe('Not sent.');
  expect(mainButton().textContent).toBe('Send');
  expect(state()).toBe('ready');
  expect(field().value).toBe('hello');
});

test('cannot send: Send cannot be pressed and the field stays editable', () => {
  const { props } = renderLedge({ text: 'hello', canSend: false });
  expect(mainButton().textContent).toBe('Send');
  expect(cannotPress()).toBe(true);
  expect(state()).toBe('out');
  expect(field().readOnly).toBe(false);
  fireEvent.click(mainButton());
  expect(props.onSend).not.toHaveBeenCalled();
});

test('typing is handed to the owner of the text', () => {
  const { props } = renderLedge();
  fireEvent.change(field(), { target: { value: 'hi' } });
  expect(props.onTextChange).toHaveBeenCalledWith('hi');
});

test('Enter sends with a mouse and keyboard', () => {
  const { props } = renderLedge({ text: 'hello' });
  const kept = fireEvent.keyDown(field(), { key: 'Enter' });
  expect(kept).toBe(false);
  expect(props.onSend).toHaveBeenCalledOnce();
});

test.each<[string, object]>([
  ['with Shift', { key: 'Enter', shiftKey: true }],
  ['that confirms an input method word', { key: 'Enter', isComposing: true }],
  ['that confirms an input method word in Safari', { key: 'Enter', keyCode: 229 }],
  ['not pressed, another key', { key: 'a' }],
])('Enter %s is left to the field', (_name, key) => {
  const { props } = renderLedge({ text: 'hello' });
  expect(fireEvent.keyDown(field(), key)).toBe(true);
  expect(props.onSend).not.toHaveBeenCalled();
});

test('Enter on a touch device makes a new line', () => {
  touchDevice = true;
  const { props } = renderLedge({ text: 'hello' });
  expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true);
  expect(props.onSend).not.toHaveBeenCalled();
});

test.each<[string, Partial<Props>]>([
  ['the field is empty', { text: ' ' }],
  ['sending is not allowed', { canSend: false }],
  ['a message is being sent', { phase: 'sending' }],
  ['a reply is running', { phase: 'running' }],
])('Enter does nothing while %s', (_name, changes) => {
  const { props } = renderLedge({ text: 'hello', ...changes });
  expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(false);
  expect(props.onSend).not.toHaveBeenCalled();
  expect(props.onStop).not.toHaveBeenCalled();
});

test('a double tap never stops', () => {
  const { props, change } = renderLedge({ text: 'hello' });
  fireEvent.click(mainButton());
  change({ phase: 'sending' });
  change({ phase: 'running', text: '' });
  fireEvent.click(mainButton());
  wait(399);
  fireEvent.click(mainButton());
  expect(props.onStop).not.toHaveBeenCalled();
  wait(1);
  fireEvent.click(mainButton());
  expect(props.onStop).toHaveBeenCalledOnce();
});

test('a double tap never stops: a late Stop does not send', () => {
  const { props, change } = renderLedge({ text: 'half', phase: 'running' });
  change({ phase: 'stopping' });
  wait(400);
  change({ phase: 'idle' });
  fireEvent.click(mainButton());
  wait(399);
  fireEvent.click(mainButton());
  expect(props.onSend).not.toHaveBeenCalled();
  wait(1);
  fireEvent.click(mainButton());
  expect(props.onSend).toHaveBeenCalledOnce();
});

test('a double tap never stops: each change of the button starts the 400 ms again', () => {
  const { props, change } = renderLedge({ text: 'half' });
  change({ phase: 'running' });
  wait(200);
  change({ phase: 'idle' });
  wait(399);
  fireEvent.click(mainButton());
  expect(props.onSend).not.toHaveBeenCalled();
  wait(1);
  fireEvent.click(mainButton());
  expect(props.onSend).toHaveBeenCalledOnce();
});

test('the main button does not submit the form', () => {
  renderLedge({ text: 'hello' });
  expect(mainButton().type).toBe('button');
});

test('focus stays on Stop when it is pressed', () => {
  renderLedge({ phase: 'running' });
  mainButton().focus();
  fireEvent.click(mainButton());
  expect(document.activeElement).toBe(mainButton());
});

test.each<[Partial<Props>, string]>([
  [{ phase: 'idle' }, 'out'],
  [{ phase: 'idle', text: 'hello' }, 'ready'],
  [{ phase: 'sending', text: 'hello' }, 'sending'],
  [{ phase: 'stopping' }, 'lost'],
])('without a connection, %j has the state %s', (changes, expected) => {
  renderLedge({ ...changes, connectionLost: true });
  expect(state()).toBe(expected);
});

test('focus stays in the field after a send', () => {
  renderLedge({ text: 'hello' });
  mainButton().focus();
  fireEvent.click(mainButton());
  expect(document.activeElement).toBe(field());
});

test('focus stays on a button that cannot be pressed', () => {
  renderLedge();
  mainButton().focus();
  fireEvent.click(mainButton());
  expect(document.activeElement).toBe(mainButton());
});

test('the copy behind an empty field has the placeholder, so the field grows with it', () => {
  renderLedge({ text: '' });
  expect(field().parentElement?.dataset.text).toBe(field().placeholder);
});

test('a press beside the box leaves the focus where it is', () => {
  renderLedge();
  const form = document.querySelector('form') as HTMLFormElement;
  expect(fireEvent.mouseDown(form)).toBe(false);
  expect(document.activeElement).not.toBe(field());
  field().focus();
  expect(fireEvent.mouseDown(form)).toBe(false);
  expect(document.activeElement).toBe(field());
});

test('focus stays in the field: a press anywhere in the box focuses it', () => {
  renderLedge({ notice: { text: 'Not sent.' } });
  const box = document.querySelector('.ledge-column') as HTMLElement;
  expect(fireEvent.mouseDown(box)).toBe(false);
  expect(document.activeElement).toBe(field());
  field().blur();
  fireEvent.mouseDown(screen.getByText('Not sent.'));
  expect(document.activeElement).toBe(field());
});

test('focus stays in the field: a press on a button does not take it or bring it', () => {
  renderLedge({ phase: 'running' });
  // A prevented mousedown is how a browser is told to leave the focus where it is.
  expect(fireEvent.mouseDown(mainButton())).toBe(false);
  expect(document.activeElement).not.toBe(field());
});

test('focus stays in the field: a press in the field is the browser’s own', () => {
  renderLedge({ text: 'hello' });
  expect(fireEvent.mouseDown(field())).toBe(true);
});

test('notice: an alert with the mark and its action as a quiet button', () => {
  const onPress = vi.fn();
  renderLedge({
    notice: { text: 'Your login has ended.', action: { label: 'Log in again', onPress } },
  });
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toContain('Your login has ended.');
  expect(alert.querySelector('svg')).not.toBeNull();
  // The stylesheet wraps a long sentence by this class.
  expect(
    screen.getByText('Your login has ended.').closest('.ledge-notice-sentence'),
  ).not.toBeNull();
  const action = screen.getByRole<HTMLButtonElement>('button', { name: 'Log in again' });
  expect(action.className).toBe('quiet-button');
  // A submit button would reload the page.
  expect(action.type).toBe('button');
  fireEvent.click(action);
  expect(onPress).toHaveBeenCalledOnce();
  expect(alert.compareDocumentPosition(field())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test('notice: none without one, and no button without an action', () => {
  const { change } = renderLedge();
  expect(screen.queryByRole('alert')).toBeNull();
  change({ notice: { text: 'Not sent.' } });
  expect(screen.getByRole('alert').querySelector('button')).toBeNull();
});

function region() {
  return screen.getByRole('status');
}

const archived: Notice = {
  text: 'This chat is archived.',
  tone: 'plain',
  action: { label: 'Put back', onPress: vi.fn() },
};

test('a plain notice has no mark and is a status', () => {
  const { change } = renderLedge();
  // Many screen readers read only what comes into a status that was there before.
  const before = region();
  expect(before.textContent).toBe('');
  change({ notice: archived });
  expect(region()).toBe(before);
  expect(region().textContent).toBe('This chat is archived.Put back');
  expect(screen.queryByRole('alert')).toBeNull();
  const notice = document.querySelector<HTMLElement>('.ledge-notice');
  expect(notice?.dataset.tone).toBe('plain');
  expect(notice?.querySelector('svg')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Put back' }));
  expect(archived.action?.onPress).toHaveBeenCalledOnce();
});

test('a notice with the mark is an alert and in no status', () => {
  const { change } = renderLedge({ notice: { text: 'Not sent.' } });
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByRole('alert').dataset.tone).toBeUndefined();
  change({ notice: undefined });
  // The words of a notice that closes are not read out once more.
  expect(region().textContent).toBe('');
});

test('a plain notice keeps its look while it closes', () => {
  const { change } = renderLedge({ notice: archived });
  change({ notice: undefined });
  expect(region().textContent).toBe('');
  expect(closingNotice()?.dataset.tone).toBe('plain');
  expect(closingNotice()?.querySelector('svg')).toBeNull();
});

test('a busy button takes no press', () => {
  const onPress = vi.fn();
  renderLedge({
    notice: { ...archived, action: { label: 'Put back', onPress, busyWord: 'Putting back' } },
  });
  // Its name for a screen reader is the word alone, from the press on.
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Putting back' });
  expect(button.getAttribute('aria-disabled')).toBe('true');
  // A disabled button would lose the focus.
  expect(button.disabled).toBe(false);
  expect(button.querySelector('.ledge-notice-label')?.textContent).toBe('Put back');
  expect(button.querySelector('.ledge-notice-busy-word')?.textContent).toBe('Putting back');
  fireEvent.click(button);
  expect(onPress).not.toHaveBeenCalled();
});

test('the same words for another chat are a new notice, which does not grow', () => {
  const { change } = renderLedge({ notice: archived });
  const notice = () => document.querySelector<HTMLElement>('.ledge-notice');
  const first = notice();
  change({ text: 'Hi' });
  expect(notice()).toBe(first);
  expect(first?.dataset.inPlace).toBeUndefined();
  change({ chatKey: '2', notice: { ...archived } });
  // A status is read out for what comes into it, and the same element stays unsaid.
  expect(notice()).not.toBe(first);
  expect(region().contains(notice())).toBe(true);
  expect(notice()?.dataset.inPlace).toBe('true');
});

test('one notice for two chats does not grow for the second', () => {
  const { change } = renderLedge({ notice: archived });
  change({ chatKey: '2' });
  expect(document.querySelector<HTMLElement>('.ledge-notice')?.dataset.inPlace).toBe('true');
});

test('a notice that comes with another chat grows', () => {
  const { change } = renderLedge();
  change({ chatKey: '2', notice: archived });
  expect(document.querySelector<HTMLElement>('.ledge-notice')?.dataset.inPlace).toBeUndefined();
});

test('the button keeps the focus when it gets busy and when its try fails', () => {
  const action = { label: 'Put back', onPress: vi.fn() };
  const { change } = renderLedge({ notice: { ...archived, action } });
  const button = screen.getByRole('button', { name: 'Put back' });
  button.focus();
  change({ notice: { ...archived, action: { ...action, busyWord: 'Putting back' } } });
  expect(document.activeElement).toBe(button);
  change({ notice: { text: 'Not put back.', action: { ...action, label: 'Try again' } } });
  expect(document.activeElement).toBe(button);
  expect(screen.getByRole('alert').textContent).toBe('Not put back.Try again');
  expect(button.getAttribute('aria-disabled')).toBe('false');
});

test('the controls stand between the field and the main button, in the order of Tab', () => {
  const { change } = renderLedge({ controls: <button type="button">Sonnet, medium</button> });
  const order = [...document.querySelectorAll('textarea, button')];
  expect(order).toEqual([
    field(),
    screen.getByRole('button', { name: 'Sonnet, medium' }),
    mainButton(),
  ]);
  change({ controls: undefined });
  expect(document.querySelector('.ledge-controls')).toBeNull();
});

test('a press on a control may take the focus, and one beside it keeps it in the field', () => {
  renderLedge({ controls: <button type="button">Sonnet, medium</button> });
  field().focus();
  // Without the browser's own answer to `mousedown` the field would keep the focus.
  expect(fireEvent.mouseDown(screen.getByRole('button', { name: 'Sonnet, medium' }))).toBe(true);
  expect(fireEvent.mouseDown(mainButton())).toBe(false);
  expect(fireEvent.mouseDown(document.querySelector('.ledge-row') as HTMLElement)).toBe(false);
  expect(document.activeElement).toBe(field());
});

function commandList(pressKey = vi.fn(() => false)) {
  return {
    element: <div id="commands" role="listbox" aria-label="Commands" />,
    listId: 'commands',
    markedId: 'commands-clear',
    pressKey,
  };
}

const LIST_ATTRIBUTES = [
  'aria-autocomplete',
  'aria-haspopup',
  'aria-controls',
  'aria-activedescendant',
];

test('the field names its list', () => {
  const { change } = renderLedge({ text: '/', commandList: commandList() });
  const list = screen.getByRole('listbox', { name: 'Commands' });
  expect(field().parentElement?.previousElementSibling).toBe(list);
  expect(LIST_ATTRIBUTES.map((name) => field().getAttribute(name))).toEqual([
    'list',
    'listbox',
    'commands',
    'commands-clear',
  ]);

  change({ commandList: undefined });
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(LIST_ATTRIBUTES.filter((name) => field().hasAttribute(name))).toEqual([]);
});

test('a key the list used does not send', () => {
  const pressKey = vi.fn(() => true);
  const { props } = renderLedge({ text: '/clear', commandList: commandList(pressKey) });
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(pressKey).toHaveBeenCalledOnce();
  expect(props.onSend).not.toHaveBeenCalled();
});

test('a key the list did not use does what it did', () => {
  const pressKey = vi.fn(() => false);
  const { props } = renderLedge({ text: '/nothing', commandList: commandList(pressKey) });
  fireEvent.keyDown(field(), { key: 'Enter' });
  fireEvent.keyDown(field(), { key: 'Escape' });
  expect(pressKey).toHaveBeenCalledTimes(2);
  expect(props.onSend).toHaveBeenCalledOnce();
});

test('Enter with a coarse pointer goes to the list', () => {
  touchDevice = true;
  const pressKey = vi.fn(() => true);
  renderLedge({ text: '/', commandList: commandList(pressKey) });
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(pressKey).toHaveBeenCalledOnce();
});

function closingNotice() {
  return document.querySelector<HTMLElement>('.ledge-notice[data-closing]');
}

test('notice: it closes out of reach, then leaves the page', () => {
  const action = { label: 'Log in again', onPress: vi.fn() };
  const { change } = renderLedge({ notice: { text: 'Your login has ended.', action } });
  expect(closingNotice()).toBeNull();
  change({ notice: undefined });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(closingNotice()?.textContent).toContain('Your login has ended.');
  // Neither a press nor the keyboard nor a screen reader reaches an inert element.
  expect(closingNotice()?.hasAttribute('inert')).toBe(true);
  wait(179);
  // The ledge is drawn again meanwhile, as when the owner types.
  change({ text: 'hello' });
  expect(closingNotice()).not.toBeNull();
  wait(1);
  expect(document.querySelector('.ledge-notice')).toBeNull();
});

test('notice: one replaced by another does not close', () => {
  const { change } = renderLedge({ notice: { text: 'Not sent.' } });
  change({ notice: { text: 'Not stopped.' } });
  expect(closingNotice()).toBeNull();
  expect(screen.getByRole('alert').textContent).toBe('Not stopped.');
  change({ notice: undefined });
  expect(closingNotice()?.textContent).toBe('Not stopped.');
});

test('notice: a new one takes the place of one that is closing, and stays', () => {
  const { change } = renderLedge({ notice: { text: 'Not sent.' } });
  change({ notice: undefined });
  wait(100);
  change({ notice: { text: 'Not stopped.' } });
  expect(closingNotice()).toBeNull();
  // Nothing counts down while a notice stands.
  expect(vi.getTimerCount()).toBe(0);
  wait(180);
  expect(screen.getByRole('alert').textContent).toBe('Not stopped.');
});

test('notice: one that comes while another closes takes its room, the same one too', () => {
  const notSent = { text: 'Not sent.' };
  const isInPlace = () => screen.getByRole('alert').hasAttribute('data-in-place');
  const { change } = renderLedge({ notice: notSent });
  expect(isInPlace()).toBe(false);
  change({ notice: undefined });
  change({ notice: notSent });
  expect(isInPlace()).toBe(true);
  change({ notice: undefined });
  wait(180);
  change({ notice: { text: 'Too long by 1.' } });
  // The words of a notice may change while it grows.
  change({ notice: { text: 'Too long by 2.' } });
  expect(isInPlace()).toBe(false);
});

test('notice: each one closes for its whole time', () => {
  const { change } = renderLedge({ notice: { text: 'Not sent.' } });
  change({ notice: undefined });
  wait(100);
  change({ notice: { text: 'Not stopped.' } });
  change({ notice: undefined });
  wait(179);
  expect(closingNotice()?.textContent).toBe('Not stopped.');
  wait(1);
  expect(closingNotice()).toBeNull();
});

test('a notice with words for while it is asked grows after a moment, but not in place', () => {
  const asked: Notice = { text: 'Archived.', tone: 'plain', textWhileAsked: 'Archiving' };
  const { change } = renderLedge();
  change({ notice: asked });
  const notice = document.querySelector<HTMLElement>('.ledge-notice');
  expect(notice?.dataset.delayed).toBe('true');
  expect(notice?.querySelector('.ledge-notice-while-asked')?.textContent).toBe('Archiving');
  // The stylesheet hides the result and the button by this mark.
  expect(notice?.querySelector<HTMLElement>('.ledge-notice-sentence')?.dataset.asked).toBe('true');
  // Its answer takes the words in the box that is growing.
  change({ notice: { text: 'Archived.', tone: 'plain' } });
  expect(document.querySelector('.ledge-notice')).toBe(notice);
  expect(notice?.dataset.delayed).toBe('true');
  expect(notice?.querySelector('.ledge-notice-while-asked')).toBeNull();

  change({ chatKey: '2', notice: asked });
  expect(document.querySelector<HTMLElement>('.ledge-notice')?.dataset.inPlace).toBe('true');
});
