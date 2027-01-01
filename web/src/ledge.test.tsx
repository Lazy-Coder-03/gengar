import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChosenFiles } from './chosen-files.tsx';
import { Ledge, type LedgeNotice } from './ledge.tsx';
import type { ChosenFile, Notice } from './types.ts';

type Props = Parameters<typeof Ledge>[0];

let touchDevice = false;
let sizeWatchers: { element: Element; callback: () => void }[] = [];

// jsdom has no ResizeObserver.
class FakeResizeObserver {
  private readonly callback: () => void;

  constructor(callback: () => void) {
    this.callback = callback;
  }

  observe(element: Element) {
    sizeWatchers.push({ element, callback: this.callback });
  }

  disconnect() {
    sizeWatchers = sizeWatchers.filter(({ callback }) => callback !== this.callback);
  }
}

beforeEach(() => {
  touchDevice = false;
  sizeWatchers = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.useFakeTimers();
  // jsdom has no matchMedia.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)' && touchDevice,
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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
    unmount: view.unmount,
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

test('a notice that stays is marked for the stylesheet, and keeps its look', () => {
  renderLedge({ notice: { text: 'Not sent.', stays: true } });
  const alert = screen.getByRole('alert');
  expect(alert.dataset.stays).toBe('true');
  expect(alert.dataset.tone).toBeUndefined();
  expect(alert.querySelector('svg')).not.toBeNull();
});

test('a notice that goes by itself gives the focus of its button to the field', () => {
  const action = { label: 'Show', onPress: vi.fn() };
  const notice: LedgeNotice = { text: 'One is due.', stays: true, action };
  const { change } = renderLedge({ notice });
  const field = screen.getByRole('textbox');
  const button = () => screen.getByRole('button', { name: 'Show' });
  change({ notice: undefined });
  expect(document.activeElement).toBe(document.body);

  change({ notice });
  button().focus();
  change({ notice: { ...notice, text: 'Two are due.' } });
  expect(document.activeElement).toBe(button());
  // Another one whose button takes its place.
  const other = { text: 'Not sent.', action: { label: 'Try again', onPress: vi.fn() } };
  change({ notice: other });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Try again' }));

  // This one goes with a press, which decides where the focus goes.
  change({ notice: undefined });
  expect(document.activeElement).toBe(document.body);

  change({ notice });
  button().focus();
  change({ notice: undefined });
  expect(document.activeElement).toBe(field);
  // Only once, and not at a later drawing.
  field.blur();
  change({ text: 'And the onions?' });
  expect(document.activeElement).toBe(document.body);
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

// The files of the message

type FilesParts = NonNullable<Props['files']>;

function filesParts(changes: Partial<FilesParts> = {}): FilesParts {
  const { chosen = [] } = changes;
  return {
    chosen,
    rows: (
      <ChosenFiles files={chosen} onRemove={vi.fn()} onTryAgain={vi.fn()} onLastRemoved={vi.fn()} />
    ),
    isLoaded: true,
    blocksSend: false,
    mayAdd: vi.fn(() => true),
    add: vi.fn(),
    tellWhyNotSent: vi.fn(),
    ...changes,
  };
}

function chosenFile(key: string, changes: Partial<ChosenFile> = {}): ChosenFile {
  return {
    key,
    name: `${key}.txt`,
    state: 'there',
    canTryAgain: false,
    isNews: true,
    file: { id: key, name: `${key}.txt`, mediaType: 'text/plain', sizeBytes: 12 },
    ...changes,
  };
}

function failedFile(key: string, isNews = true): ChosenFile {
  const sentence = 'No answer from the server.';
  return chosenFile(key, { state: 'failed', file: undefined, sentence, isNews });
}

function filesButton() {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Add files' });
}

function chooser() {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('the box has no chooser');
  return input;
}

const textFile = () => new File(['peas'], 'peas.txt', { type: 'text/plain' });

test('Files opens the chooser', () => {
  const files = filesParts();
  renderLedge({ files, controls: <button type="button">Sonnet, medium</button> });
  expect(filesButton().textContent).toBe('Files');
  expect(filesButton().type).toBe('button');
  expect(filesButton().previousElementSibling?.className).toBe('ledge-controls');
  expect([...document.querySelectorAll('button')].slice(-2)).toEqual([filesButton(), mainButton()]);
  // Not shown, it takes no focus and no screen reader finds it.
  expect(chooser().hidden).toBe(true);
  expect(chooser().multiple).toBe(true);
  expect(chooser().hasAttribute('accept')).toBe(false);

  const open = vi.spyOn(chooser(), 'click');
  fireEvent.click(filesButton());
  expect(files.mayAdd).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledOnce();
  // Safari gives a pressed button no focus.
  expect(document.activeElement).toBe(filesButton());
});

test('a press with five files opens nothing', () => {
  const files = filesParts({ mayAdd: vi.fn(() => false) });
  renderLedge({ files });
  const open = vi.spyOn(chooser(), 'click');
  fireEvent.click(filesButton());
  expect(files.mayAdd).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
});

test('chosen files are added, the same one again too', () => {
  const files = filesParts();
  renderLedge({ files });
  const chosen = [textFile(), textFile()];
  // What a browser lets a page do is to empty the value.
  const emptied = vi.fn();
  Object.defineProperty(chooser(), 'value', { set: emptied });
  fireEvent.change(chooser(), { target: { files: chosen } });
  expect(files.add).toHaveBeenCalledExactlyOnceWith(chosen);
  expect(emptied).toHaveBeenCalledExactlyOnceWith('');
});

test.each<Props['phase']>(['sending', 'running', 'stopping'])(
  'Files while a reply runs: %s',
  (phase) => {
    const files = filesParts();
    renderLedge({ files, phase });
    const open = vi.spyOn(chooser(), 'click');
    fireEvent.click(filesButton());
    expect(open).toHaveBeenCalledOnce();
    fireEvent.change(chooser(), { target: { files: [textFile()] } });
    expect(files.add).toHaveBeenCalledOnce();
  },
);

test('no Files where nothing can be sent', () => {
  const files = filesParts({ chosen: [chosenFile('a')], blocksSend: true });
  const { change } = renderLedge({ files, takesNothing: true });
  expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();
  expect(document.querySelector('.ledge-files')).toBeNull();
  expect(screen.queryByRole('list')).toBeNull();
  change({ files: { ...files, isLoaded: false } });
  expect(document.querySelector('.ledge-files')).toBeNull();
  change({ files });
  fireEvent.paste(field(), { clipboardData: clipboard([textFile()]) });
  fireEvent.click(mainButton());
  expect(files.add).not.toHaveBeenCalled();
  expect(files.tellWhyNotSent).not.toHaveBeenCalled();

  change({ takesNothing: false, files: undefined });
  expect(document.querySelector('.ledge-files')).toBeNull();
});

test('while the chat loads Files keeps its room without words', () => {
  renderLedge({ files: filesParts({ isLoaded: false }) });
  expect(screen.queryByRole('button', { name: 'Add files' })).toBeNull();
  const room = document.querySelector<HTMLElement>('.ledge-files');
  expect(room?.textContent).toBe('');
  expect(room?.dataset.room).toBe('Files');
  expect(room?.getAttribute('aria-hidden')).toBe('true');
});

test('the focus after choosing', () => {
  const { change } = renderLedge({ files: filesParts() });
  fireEvent.click(filesButton());
  fireEvent.change(chooser(), { target: { files: [textFile()] } });
  // So that Enter sends.
  expect(document.activeElement).toBe(field());

  touchDevice = true;
  change({ files: filesParts() });
  fireEvent.click(filesButton());
  fireEvent.change(chooser(), { target: { files: [textFile()] } });
  expect(document.activeElement).toBe(filesButton());
});

test('a press on Files may take the focus, and one on a row leaves it in the field', () => {
  renderLedge({ files: filesParts({ chosen: [chosenFile('a')] }) });
  field().focus();
  expect(fireEvent.mouseDown(filesButton())).toBe(true);
  expect(fireEvent.mouseDown(screen.getByRole('button', { name: /^Remove/ }))).toBe(false);
  expect(document.activeElement).toBe(field());
});

test('files go to the chat where Files was pressed, whatever is shown by then', () => {
  const pressedIn = filesParts();
  const shownThen = filesParts();
  const { change } = renderLedge({ files: pressedIn });
  const choose = () => fireEvent.change(chooser(), { target: { files: [textFile()] } });
  fireEvent.click(filesButton());
  // The other chat loads, is gone, then stands there.
  change({ chatKey: '2', files: filesParts({ isLoaded: false }) });
  choose();
  expect(pressedIn.add).toHaveBeenCalledTimes(1);
  change({ files: shownThen, takesNothing: true });
  choose();
  expect(pressedIn.add).toHaveBeenCalledTimes(2);
  change({ takesNothing: false });
  choose();
  expect(pressedIn.add).toHaveBeenCalledTimes(3);
  expect(shownThen.add).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(field());

  fireEvent.click(filesButton());
  choose();
  expect(shownThen.add).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(field());
});

test('a press on the room of Files leaves the focus in the field', () => {
  renderLedge({ files: filesParts({ isLoaded: false }) });
  field().focus();
  const room = document.querySelector('.ledge-files') as HTMLElement;
  expect(fireEvent.mouseDown(room)).toBe(false);
  expect(document.activeElement).toBe(field());
});

test('a held Enter presses Files once', () => {
  renderLedge({ files: filesParts() });
  expect(fireEvent.keyDown(filesButton(), { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyDown(filesButton(), { key: 'Enter', repeat: true })).toBe(false);
});

test('a press in the box and a choice leave a long text where it is scrolled to', () => {
  renderLedge({ files: filesParts() });
  const focus = vi.spyOn(field(), 'focus');
  fireEvent.mouseDown(document.querySelector('.ledge-column') as HTMLElement);
  fireEvent.click(filesButton());
  fireEvent.change(chooser(), { target: { files: [textFile()] } });
  expect(focus.mock.calls).toEqual([[{ preventScroll: true }], [{ preventScroll: true }]]);
});

function clipboard(files: File[], text = '') {
  return { files, getData: (type: string) => (type === 'text/plain' ? text : '<b>peas</b>') };
}

test('pasted files are added', () => {
  const files = filesParts();
  renderLedge({ files });
  const pasted = [textFile(), textFile()];
  expect(fireEvent.paste(field(), { clipboardData: clipboard(pasted) })).toBe(false);
  expect(files.add).toHaveBeenCalledExactlyOnceWith(pasted);
});

test('a paste of text and a file pastes the text', () => {
  const files = filesParts();
  const { change } = renderLedge({ files });
  expect(fireEvent.paste(field(), { clipboardData: clipboard([textFile()], 'peas') })).toBe(true);
  expect(fireEvent.paste(field(), { clipboardData: clipboard([], 'peas') })).toBe(true);
  expect(files.add).not.toHaveBeenCalled();
  change({ files: undefined });
  expect(fireEvent.paste(field(), { clipboardData: clipboard([textFile()]) })).toBe(true);
});

test('files alone make Send ready', () => {
  const { props, change } = renderLedge({ files: filesParts() });
  // The rows are given also without files, so that the last one can close.
  expect(cannotPress()).toBe(true);
  change({ files: filesParts({ chosen: [chosenFile('a')] }) });
  expect(state()).toBe('ready');
  expect(cannotPress()).toBe(false);
  fireEvent.keyDown(field(), { key: 'Enter' });
  fireEvent.click(mainButton());
  expect(props.onSend).toHaveBeenCalledTimes(2);
});

test('Send that does not count tells why', () => {
  const files = filesParts({ chosen: [chosenFile('a')], blocksSend: true });
  const { props, change } = renderLedge({ text: 'hello', files });
  expect(state()).toBe('out');
  expect(cannotPress()).toBe(true);
  fireEvent.click(mainButton());
  expect(files.tellWhyNotSent).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(files.tellWhyNotSent).toHaveBeenCalledTimes(2);

  // Where Enter makes a new line, or the button is another, nothing is told.
  fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
  touchDevice = true;
  fireEvent.keyDown(field(), { key: 'Enter' });
  touchDevice = false;
  change({ phase: 'running' });
  fireEvent.keyDown(field(), { key: 'Enter' });
  wait(400);
  fireEvent.click(mainButton());
  expect(props.onStop).toHaveBeenCalledOnce();
  expect(files.tellWhyNotSent).toHaveBeenCalledTimes(2);
  expect(props.onSend).not.toHaveBeenCalled();
});

test('the files stand above the words in one area, with the command list before the field', () => {
  const files = filesParts({ chosen: [chosenFile('a')] });
  renderLedge({ files, commandList: commandList() });
  const area = document.querySelector('.ledge-words');
  expect(area?.contains(screen.getByRole('list', { name: 'Files of this message' }))).toBe(true);
  expect(area?.lastElementChild).toBe(field().parentElement);
  expect(field().parentElement?.previousElementSibling?.id).toBe('commands');
});

/** jsdom has no layout: an area of 100 px, words of 300 px, and rows that share a height. */
function drawArea() {
  const area = document.querySelector('.ledge-words') as HTMLElement;
  const rows = area.firstElementChild as HTMLElement;
  let rowsHeight = 0;
  let areaHeight = 100;
  let wordsHeight = 300;
  const wordsAlone = () => !('withFiles' in (area.parentElement as HTMLElement).dataset);
  const define = (element: HTMLElement, name: string, get: () => number) =>
    Object.defineProperty(element, name, { get, configurable: true });
  define(area, 'clientHeight', () => areaHeight);
  define(area, 'scrollHeight', () => (wordsAlone() ? areaHeight : rowsHeight + wordsHeight));
  define(rows, 'offsetHeight', () => rowsHeight);
  define(field(), 'clientHeight', () =>
    wordsAlone() ? Math.min(areaHeight, wordsHeight) : wordsHeight,
  );
  define(field(), 'scrollHeight', () => wordsHeight);
  let areaScrollTop = 0;
  Object.defineProperty(area, 'scrollTop', {
    get: () => areaScrollTop,
    set: (top: number) => {
      areaScrollTop = Math.max(0, Math.min(top, area.scrollHeight - areaHeight));
    },
  });
  area.getBoundingClientRect = () => new DOMRect(0, 0, 100, areaHeight);
  vi.spyOn(HTMLLIElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLLIElement,
  ) {
    const items = Array.from(this.parentElement?.children ?? []);
    const height = rowsHeight / items.length;
    return new DOMRect(0, items.indexOf(this) * height - area.scrollTop, 100, height);
  });
  const tellSizeOf = (changed: Element) => {
    for (const { element, callback } of sizeWatchers) if (element === changed) callback();
  };
  const scrollTo = (element: HTMLElement, top: number) => {
    element.scrollTop = top;
    fireEvent.scroll(element);
  };
  scrollTo(field(), 200);
  return {
    area,
    scrollTo,
    growRowsTo(height: number) {
      rowsHeight = height;
      tellSizeOf(rows);
    },
    lowerAreaTo(height: number) {
      areaHeight = height;
      tellSizeOf(area);
    },
    setWordsHeight(height: number) {
      wordsHeight = height;
    },
  };
}

test('the area stands at its end after files were added', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo, scrollTo, setWordsHeight } = drawArea();
  setWordsHeight(38);
  scrollTo(field(), 0);
  const [a, b, c] = [chosenFile('a'), chosenFile('b'), chosenFile('c')];
  change({ files: filesParts({ chosen: [a, b, c] }) });
  // The rows grow as they come.
  growRowsTo(100);
  expect(area.scrollTop).toBe(38);
  growRowsTo(150);
  expect(area.scrollTop).toBe(88);
  wait(300);

  // With a row in sight a file that changes or goes moves nothing.
  scrollTo(area, 20);
  change({ files: filesParts({ chosen: [chosenFile('a', { percent: 40 }), b, c] }) });
  change({ files: filesParts({ chosen: [b, c] }) });
  growRowsTo(120);
  change({ text: 'hello' });
  expect(area.scrollTop).toBe(20);
  change({ files: filesParts({ chosen: [b, c, chosenFile('d')] }) });
  expect(area.scrollTop).toBe(58);
});

test.each([
  ['at its start', 0],
  ['in its middle', 120],
  ['at its end', 200],
])('the newest row shows after files were added to a long text, seen %s', (_, top) => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo, scrollTo } = drawArea();
  field().focus();
  scrollTo(field(), top);
  change({ files: filesParts({ chosen: [chosenFile('a')] }) });
  // The field is as high as its text from here on, so the browser sets it to its start.
  scrollTo(field(), 0);
  growRowsTo(30);
  growRowsTo(50);
  expect(area.scrollTop).toBe(0);
  wait(300);

  scrollTo(area, 170);
  change({ files: filesParts({ chosen: [chosenFile('a'), chosenFile('b')] }) });
  growRowsTo(100);
  expect(area.scrollTop).toBe(50);
});

test('a letter typed while a row still grows gives the view back to the words', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo, scrollTo } = drawArea();
  change({ files: filesParts({ chosen: [chosenFile('a')] }) });
  scrollTo(field(), 0);
  growRowsTo(20);
  change({ text: 'x' });
  // The browser brings the caret into view.
  scrollTo(area, 150);
  growRowsTo(50);
  expect(area.scrollTop).toBe(180);

  // A file that only gets further does not.
  const chosen = [chosenFile('a'), chosenFile('b')];
  change({ files: filesParts({ chosen }) });
  change({ files: filesParts({ chosen: [...chosen] }) });
  growRowsTo(100);
  expect(area.scrollTop).toBe(50);
});

test('a row that gets the focus while others still grow stays in view', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo, scrollTo } = drawArea();
  change({ files: filesParts({ chosen: [chosenFile('a'), chosenFile('b'), chosenFile('c')] }) });
  scrollTo(field(), 0);
  growRowsTo(120);
  expect(area.scrollTop).toBe(80);
  screen.getByRole('button', { name: 'Remove file 1, a.txt' }).focus();
  expect(area.scrollTop).toBe(0);
  growRowsTo(150);
  expect(area.scrollTop).toBe(0);

  // Files that are added after that show again.
  change({ files: filesParts({ chosen: ['a', 'b', 'c', 'd'].map((key) => chosenFile(key)) }) });
  growRowsTo(200);
  expect(area.scrollTop).toBe(150);
});

test('a row that gets the focus while all of them fit stays in view', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo, scrollTo, setWordsHeight } = drawArea();
  setWordsHeight(38);
  scrollTo(field(), 0);
  change({ files: filesParts({ chosen: [chosenFile('a'), chosenFile('b')] }) });
  growRowsTo(40);
  screen.getByRole('button', { name: 'Remove file 1, a.txt' }).focus();
  growRowsTo(100);
  expect(area.scrollTop).toBe(0);
});

test('a row that goes leaves the owner at the place in a long text', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo, scrollTo } = drawArea();
  change({ files: filesParts({ chosen: [chosenFile('a')] }) });
  scrollTo(field(), 0);
  growRowsTo(50);
  wait(300);

  scrollTo(area, 190);
  change({ files: filesParts() });
  growRowsTo(0);
  expect(area.scrollTop).toBe(140);
  // The words scroll alone once the row has closed.
  const contents = document.querySelector<HTMLElement>('.ledge-contents');
  expect(contents?.dataset.withFiles).toBe('true');
  wait(300);
  expect(contents?.dataset.withFiles).toBeUndefined();
  expect(field().scrollTop).toBe(140);
});

test('the files of another chat bring the area to its end', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo, scrollTo } = drawArea();
  change({ chatKey: '2', files: filesParts({ chosen: [chosenFile('a')] }) });
  scrollTo(field(), 0);
  growRowsTo(50);
  expect(area.scrollTop).toBe(250);
});

test('what is in view stays when a row gets higher or a keyboard opens', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo, lowerAreaTo, scrollTo, setWordsHeight } = drawArea();
  change({ files: filesParts({ chosen: [chosenFile('a')] }) });
  scrollTo(field(), 0);
  growRowsTo(50);
  wait(300);
  // Where the browser leaves it after a letter at the end.
  scrollTo(area, 245);
  growRowsTo(94);
  expect(area.scrollTop).toBe(294);
  area.scrollTop = 0;
  lowerAreaTo(60);
  expect(area.scrollTop).toBe(334);
  scrollTo(area, 170);
  growRowsTo(100);
  expect(area.scrollTop).toBe(176);

  scrollTo(area, 340);
  // Nothing scrolls, so the browser tells of nothing.
  setWordsHeight(600);
  change({ text: 'longer than before' });
  growRowsTo(110);
  expect(area.scrollTop).toBe(350);
});

test('the area is let go of when the box leaves the page', () => {
  const { change, unmount } = renderLedge({ files: filesParts() });
  const { area } = drawArea();
  change({ files: filesParts({ chosen: [chosenFile('a')] }) });
  unmount();
  expect(sizeWatchers).toEqual([]);
  area.scrollTop = 20;
  wait(300);
  expect(area.scrollTop).toBe(20);
});

function chosenWith(failed: string[]) {
  const keys = ['a', 'b', 'c', 'd', 'e'];
  return keys.map((key) => (failed.includes(key) ? failedFile(key) : chosenFile(key)));
}

test('the row of a file that fails comes into view, but not while the owner writes', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo, scrollTo } = drawArea();
  change({ files: filesParts({ chosen: chosenWith([]) }) });
  growRowsTo(250);
  wait(300);

  field().focus();
  scrollTo(area, 120);
  change({ files: filesParts({ chosen: chosenWith(['a']) }) });
  expect(area.scrollTop).toBe(120);

  filesButton().focus();
  // Above the area, then below it, then in sight.
  change({ files: filesParts({ chosen: chosenWith(['a', 'b']) }) });
  expect(area.scrollTop).toBe(50);
  wait(300);
  change({ files: filesParts({ chosen: chosenWith(['a', 'b', 'd']) }) });
  expect(area.scrollTop).toBe(100);
  wait(300);
  change({ files: filesParts({ chosen: chosenWith(['a', 'b', 'c', 'd']) }) });
  expect(area.scrollTop).toBe(100);
});

test('a file that fails while the rows still grow stays in view', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo } = drawArea();
  filesButton().focus();
  change({ files: filesParts({ chosen: chosenWith([]) }) });
  growRowsTo(100);
  wait(200);
  change({ files: filesParts({ chosen: chosenWith(['d']) }) });
  expect(area.scrollTop).toBe(60);
  // The time of the choice is over, and that of the failure is not.
  wait(150);
  growRowsTo(250);
  expect(area.scrollTop).toBe(150);
});

test('a file refused at once shows its row, also with the focus in the field', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo } = drawArea();
  field().focus();
  change({ files: filesParts({ chosen: chosenWith([]) }) });
  growRowsTo(250);
  expect(area.scrollTop).toBe(200);
  change({ files: filesParts({ chosen: chosenWith(['b']) }) });
  expect(area.scrollTop).toBe(50);

  // In the very moment of the choice.
  const refused = [...chosenWith(['b']), failedFile('f'), chosenFile('g')];
  change({ files: filesParts({ chosen: refused }) });
  growRowsTo(350);
  expect(area.scrollTop).toBe(250);
});

test('a failure found when the draft was opened does not count as one', () => {
  const { change } = renderLedge({ files: filesParts() });
  const { area, growRowsTo } = drawArea();
  change({ files: filesParts({ chosen: [failedFile('a', false), chosenFile('b')] }) });
  growRowsTo(100);
  expect(area.scrollTop).toBe(50);
});

test('the first focus on words that stand there puts the caret after them, later ones leave it', () => {
  renderLedge({ text: 'In May they need water' });
  field().setSelectionRange(0, 0);
  act(() => field().focus());
  expect([field().selectionStart, field().selectionEnd]).toEqual([22, 22]);

  field().setSelectionRange(6, 6);
  act(() => field().blur());
  act(() => field().focus());
  expect(field().selectionStart).toBe(6);
});

test('a press on words that stand there decides the caret, also at the first focus', () => {
  renderLedge({ text: 'In May they need water' });
  field().setSelectionRange(6, 6);
  fireEvent.pointerDown(field());
  act(() => field().focus());
  expect(field().selectionStart).toBe(6);
});

test('a finger that only scrolled the words does not count as a press', () => {
  renderLedge({ text: 'In May they need water' });
  field().setSelectionRange(0, 0);
  fireEvent.pointerDown(field());
  fireEvent.pointerCancel(field());
  act(() => field().focus());
  expect(field().selectionStart).toBe(22);
});

test('words that are only drawn do not move the caret, as Safari gives the focus with it', () => {
  const setSelectionRange = vi.spyOn(HTMLTextAreaElement.prototype, 'setSelectionRange');
  renderLedge({ text: 'In May they need water' });
  expect(setSelectionRange).not.toHaveBeenCalled();
});
