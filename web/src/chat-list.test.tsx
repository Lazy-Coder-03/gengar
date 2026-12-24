import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatList, ChatListDrawer } from './chat-list.tsx';
import type { ChatSummary } from './types.ts';

const NOW = new Date(2026, 11, 24, 18, 0);

function chat(id: string, firstWords: string, created: Date): ChatSummary {
  const createdAt = created.toISOString();
  return { id, title: null, firstWords, createdAt, archivedAt: null };
}

const garden = chat('1', 'Plan the garden', new Date(2026, 11, 24, 9, 5));
const gate = chat('2', 'Fix the gate', new Date(2026, 2, 3, 12, 0));
const soup = chat('3', 'A soup for six', new Date(2025, 11, 24, 12, 0));

function list(props: Partial<ComponentProps<typeof ChatList>> = {}) {
  return (
    <ChatList
      status="loaded"
      chats={[gate, soup, garden]}
      archivedChats={[]}
      view="chats"
      onViewChange={() => {}}
      refreshFailed={false}
      onOpenChat={() => {}}
      onNewChat={() => {}}
      onRetry={() => {}}
      {...props}
    />
  );
}

function rowTexts(): (string | null)[] {
  return screen.queryAllByRole('link').map((link) => link.firstElementChild?.textContent ?? null);
}

function dateOf(name: RegExp): string | null | undefined {
  return screen.getByRole('link', { name }).querySelector('time')?.textContent;
}

function formatted(chatSummary: ChatSummary, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(undefined, options).format(new Date(chatSummary.createdAt));
}

function failureLine(): HTMLElement | null {
  return screen.queryByRole('alert');
}

function skeletonRows(container: HTMLElement): number {
  return container.querySelectorAll('.skeleton').length;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('it is a navigation named Chats with the product name and New chat', () => {
  render(list());
  expect(screen.getByRole('navigation', { name: 'Chats' }).textContent).toContain('Gengar');
  expect(screen.getByRole('button', { name: 'New chat' })).toBeDefined();
});

test('the rows are newest first and each links to its chat', () => {
  render(list());
  expect(rowTexts()).toEqual(['Plan the garden', 'Fix the gate', 'A soup for six']);
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    '/chats/1',
    '/chats/2',
    '/chats/3',
  ]);
});

test('a row shows the title before the first words', () => {
  render(list({ chats: [{ ...garden, title: 'Spring beds' }] }));
  expect(rowTexts()).toEqual(['Spring beds']);
});

test('the name in a row is set apart from the direction of the text around it', () => {
  render(list({ chats: [{ ...garden, title: 'Spring beds' }] }));
  expect(screen.getByRole('link').querySelector('bdi')?.textContent).toBe('Spring beds');
});

test('a row of first words that the server cut ends with …', () => {
  render(list({ chats: [{ ...garden, firstWords: 'a'.repeat(80) }] }));
  expect(rowTexts()).toEqual([`${'a'.repeat(80)}…`]);
});

test('a chat from today shows the time', () => {
  render(list());
  expect(dateOf(/garden/)).toBe(formatted(garden, { hour: 'numeric', minute: '2-digit' }));
});

test('a chat from earlier this year shows the day and month', () => {
  render(list());
  expect(dateOf(/gate/)).toBe(formatted(gate, { day: 'numeric', month: 'short' }));
});

test('a chat from an earlier year shows the year too', () => {
  render(list());
  expect(dateOf(/soup/)).toBe(formatted(soup, { day: 'numeric', month: 'short', year: 'numeric' }));
});

test('the same day of another month is not today', () => {
  const lastMonth = chat('4', 'Sort the shed', new Date(2026, 10, 24, 9, 0));
  render(list({ chats: [lastMonth] }));
  expect(dateOf(/shed/)).toBe(formatted(lastMonth, { day: 'numeric', month: 'short' }));
});

test('each date keeps the moment it stands for', () => {
  render(list());
  const time = screen.getByRole('link', { name: /garden/ }).querySelector('time');
  expect(time?.getAttribute('datetime')).toBe(garden.createdAt);
});

test('only the open chat is marked as the current page', () => {
  render(list({ openChatId: '2' }));
  const current = screen.getAllByRole('link').map((link) => link.getAttribute('aria-current'));
  expect(current).toEqual([null, 'page', null]);
});

test('a press on a row opens the chat without loading a page', () => {
  const onOpenChat = vi.fn();
  render(list({ onOpenChat }));
  const followed = fireEvent.click(screen.getByRole('link', { name: /gate/ }));
  expect(followed).toBe(false);
  expect(onOpenChat).toHaveBeenCalledWith('2');
});

test.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'])(
  'a press with %s is left to the browser',
  (key) => {
    const onOpenChat = vi.fn();
    render(list({ onOpenChat }));
    // jsdom cannot follow a link, so the press is stopped after the row has seen it.
    let leftToBrowser = false;
    const stop = (event: Event) => {
      leftToBrowser = !event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener('click', stop);
    fireEvent.click(screen.getByRole('link', { name: /gate/ }), { [key]: true });
    window.removeEventListener('click', stop);
    expect(leftToBrowser).toBe(true);
    expect(onOpenChat).not.toHaveBeenCalled();
  },
);

test('the New chat button starts a new chat', () => {
  const onNewChat = vi.fn();
  render(list({ onNewChat }));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(onNewChat).toHaveBeenCalledTimes(1);
});

test('loading shows nothing for 300 ms and then five skeleton rows', () => {
  const { container } = render(<StrictMode>{list({ status: 'loading', chats: [] })}</StrictMode>);
  act(() => vi.advanceTimersByTime(299));
  expect(skeletonRows(container)).toBe(0);
  expect(screen.queryByText(/No chats yet/)).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(skeletonRows(container)).toBe(5);
  // The grey blocks say nothing, so they are not read out.
  expect(screen.queryByRole('list')).toBeNull();
});

test('the wait for the skeleton rows ends with the loading', () => {
  const { rerender } = render(list({ status: 'loading', chats: [] }));
  rerender(list());
  expect(vi.getTimerCount()).toBe(0);
});

test('a loaded list without chats says so', () => {
  render(list({ chats: [] }));
  expect(screen.getByText('No chats yet. Your first message starts one.')).toBeDefined();
  expect(failureLine()).toBeNull();
});

test('a list that did not load says so, offers another try and keeps New chat', () => {
  const onRetry = vi.fn();
  const onNewChat = vi.fn();
  render(list({ status: 'failed', chats: [], onRetry, onNewChat }));
  expect(failureLine()?.textContent).toBe('The chat list did not load.');
  expect(failureLine()?.querySelector('svg')).not.toBeNull();
  expect(screen.queryByText(/No chats yet/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(onNewChat).toHaveBeenCalledTimes(1);
});

test('a failed refresh keeps the rows with the failure line above them', () => {
  render(list({ refreshFailed: true }));
  expect(rowTexts()).toHaveLength(3);
  const line = failureLine() as HTMLElement;
  expect(line.textContent).toBe('The chat list did not load.');
  expect(line.compareDocumentPosition(screen.getByRole('list'))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

test('a list that loaded shows no failure line', () => {
  render(list());
  expect(failureLine()).toBeNull();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test.each([
  ['a list that did not load', { status: 'failed' as const, chats: [] }],
  ['a failed refresh', { refreshFailed: true }],
])('Try again after %s hands the focus to New chat of the same list', (_, props) => {
  render(
    <>
      {list(props)}
      {list(props)}
    </>,
  );
  const retry = screen.getAllByRole('button', { name: 'Try again' })[1] as HTMLElement;
  retry.focus();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(screen.getAllByRole('button', { name: 'New chat' })[1]);
});

function archived(summary: ChatSummary): ChatSummary {
  return { ...summary, archivedAt: NOW.toISOString() };
}

function archivedView(props: Partial<ComponentProps<typeof ChatList>> = {}) {
  return list({ view: 'archived', chats: [], ...props });
}

function footButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Archived' });
}

test('Archived stands at the foot of an empty list too', () => {
  render(list({ chats: [] }));
  const navigation = screen.getByRole('navigation', { name: 'Chats' });
  expect(navigation.lastElementChild?.contains(footButton())).toBe(true);
  // A press on it must not close the drawer as a row does.
  expect(footButton().closest('.chat-list-row')).toBeNull();
});

test.each([
  ['loading', { status: 'loading' as const, chats: [] }],
  ['not loaded', { status: 'failed' as const, chats: [] }],
])('Archived stands at the foot of a list that is %s', (_, props) => {
  render(list(props));
  expect(footButton()).toBeDefined();
});

test('the foot is a row of 44 px under a line of 1 px', () => {
  // jsdom has no layout, so this reads the stylesheet itself.
  const stylesheet = readFileSync(join(import.meta.dirname, 'chat-list.css'), 'utf8');
  const foot = /\n\.chat-list-foot \{([^}]*)\}/.exec(stylesheet)?.[1];
  expect(foot).toContain('border-top: 1px solid var(--color-line);');
  const button = /\n\.chat-list-archived \{([^}]*)\}/.exec(stylesheet)?.[1];
  expect(button).toContain('min-height: 44px;');
});

test('a name from right to left is cut at its end, on the element that sets its direction', () => {
  const stylesheet = readFileSync(join(import.meta.dirname, 'chat-list.css'), 'utf8');
  const name = /\n\.chat-list-chat-name bdi \{([^}]*)\}/.exec(stylesheet)?.[1];
  expect(name).toContain('display: block;');
  expect(name).toContain('overflow: hidden;');
  expect(name).toContain('text-overflow: ellipsis;');
  expect(name).toContain('white-space: nowrap;');
});

test('a press on Archived asks for the view', () => {
  const onViewChange = vi.fn();
  render(list({ onViewChange }));
  fireEvent.click(footButton());
  expect(onViewChange).toHaveBeenCalledWith('archived');
});

test('the view has Back, the heading Archived and nothing of the main list', () => {
  const onViewChange = vi.fn();
  render(list({ view: 'archived', archivedChats: [archived(gate)], onViewChange }));
  expect(screen.getByRole('heading', { level: 2, name: 'Archived' })).toBeDefined();
  expect(rowTexts()).toEqual(['Fix the gate']);
  expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Archived' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(onViewChange).toHaveBeenCalledWith('chats');
});

test('the view lists archived chats newest first', () => {
  render(archivedView({ archivedChats: [gate, soup, garden].map(archived), openChatId: '2' }));
  expect(rowTexts()).toEqual(['Plan the garden', 'Fix the gate', 'A soup for six']);
  expect(dateOf(/gate/)).toBe(formatted(gate, { day: 'numeric', month: 'short' }));
  expect(screen.getByRole('link', { name: /gate/ }).getAttribute('aria-current')).toBe('page');
});

test('a slow load shows grey rows after 300 ms', () => {
  const { container } = render(archivedView({ status: 'loading' }));
  act(() => vi.advanceTimersByTime(299));
  expect(skeletonRows(container)).toBe(0);
  expect(screen.queryByText(/No archived chats/)).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(skeletonRows(container)).toBe(5);
});

test('no archived chats says how to archive one', () => {
  render(list({ view: 'archived' }));
  const sentence = 'No archived chats. Archive one from its menu to take it out of the list.';
  expect(screen.getByText(sentence).className).toBe('chat-list-empty');
  expect(screen.queryByRole('link')).toBeNull();
});

test('a list that did not load offers Try again', () => {
  const onRetry = vi.fn();
  render(archivedView({ status: 'failed', onRetry }));
  expect(failureLine()?.textContent).toBe('The chat list did not load.');
  expect(screen.queryByText(/No archived chats/)).toBeNull();
  const retry = screen.getByRole('button', { name: 'Try again' });
  retry.focus();
  fireEvent.click(retry);
  expect(onRetry).toHaveBeenCalledTimes(1);
  // The view has no New chat, so Back takes the focus.
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
});

test('a failed reread stands above the rows', () => {
  render(archivedView({ archivedChats: [archived(gate)], refreshFailed: true }));
  expect(rowTexts()).toEqual(['Fix the gate']);
  const line = failureLine() as HTMLElement;
  expect(line.compareDocumentPosition(screen.getByRole('list'))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

test('a main list of archived chats points to Archived', () => {
  render(list({ chats: [], archivedChats: [archived(gate)] }));
  const sentence = 'No chats here. Your archived chats are under Archived, below.';
  expect(screen.getByText(sentence)).toBeDefined();
  expect(screen.queryByText(/No chats yet/)).toBeNull();
});

function SwitchingList(props: Partial<ComponentProps<typeof ChatList>>) {
  const [view, setView] = useState<ComponentProps<typeof ChatList>['view']>('chats');
  return list({ ...props, view, onViewChange: setView });
}

// The rows are what scrolls, so an element kept from the other view would keep its place.
test('each view draws its rows in a list of its own, which starts at the top', () => {
  render(<SwitchingList archivedChats={[archived(gate)]} />);
  const mainRows = screen.getByRole('list');
  fireEvent.click(footButton());
  const archivedRows = screen.getByRole('list');
  expect(archivedRows).not.toBe(mainRows);
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('list')).not.toBe(archivedRows);
});

// A browser clicks again for each repeat of a held Enter, unless the keydown is prevented.
test.each(['Archived', 'Back'])('a held Enter on %s does not click again', (name) => {
  render(<SwitchingList />);
  if (name === 'Back') fireEvent.click(footButton());
  const button = screen.getByRole('button', { name });
  expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(button, { key: 'Tab', repeat: true })).toBe(true);
});

test('Archived gives the focus to Back', () => {
  render(<SwitchingList />);
  footButton().focus();
  fireEvent.click(footButton());
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
});

test('Back gives the focus to Archived', () => {
  render(<SwitchingList />);
  fireEvent.click(footButton());
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(document.activeElement).toBe(footButton());
});

// jsdom has no modal dialog: these do what the browser does that the drawer relies on.
function fakeModalDialog() {
  const showModal = vi.fn(function show(this: HTMLDialogElement) {
    this.open = true;
  });
  HTMLDialogElement.prototype.showModal = showModal;
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.dispatchEvent(new Event('close')));
  };
  return showModal;
}

function fakeWidth() {
  const query = Object.assign(new EventTarget(), { matches: false });
  const matchMedia = vi.fn(() => query);
  vi.stubGlobal('matchMedia', matchMedia);
  const widen = (matches: boolean) => {
    query.matches = matches;
    act(() => {
      query.dispatchEvent(Object.assign(new Event('change'), { matches }));
    });
  };
  return { matchMedia, widen };
}

type OpenerProps = { onClose?: () => void; columnView?: 'chats' | 'archived' };

function Opener({ onClose, columnView = 'chats' }: OpenerProps) {
  const [open, setOpen] = useState(false);
  const close = () => {
    onClose?.();
    setOpen(false);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Glyph
      </button>
      <ChatListDrawer open={open} onClose={close}>
        {list({ status: 'failed', chats: [gate] })}
        {list()}
      </ChatListDrawer>
      <div data-testid="column">{list({ view: columnView })}</div>
    </>
  );
}

function openDrawer(onClose?: () => void, columnView?: 'chats' | 'archived') {
  const showModal = fakeModalDialog();
  const width = fakeWidth();
  const view = render(
    <StrictMode>
      <Opener onClose={onClose} columnView={columnView} />
    </StrictMode>,
  );
  const glyph = screen.getByRole('button', { name: 'Glyph' });
  glyph.focus();
  fireEvent.click(glyph);
  act(() => vi.runAllTimers());
  const dialog = view.container.querySelector('dialog') as HTMLDialogElement;
  return { dialog, glyph, showModal, ...width };
}

test('a closed drawer shows no dialog', () => {
  const showModal = fakeModalDialog();
  fakeWidth();
  render(
    <ChatListDrawer open={false} onClose={() => {}}>
      {list()}
    </ChatListDrawer>,
  );
  expect(showModal).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('opening shows a modal dialog, focuses New chat and adds no history entry', () => {
  const entries = window.history.length;
  const onClose = vi.fn();
  const { dialog, showModal } = openDrawer(onClose);
  expect(showModal).toHaveBeenCalled();
  expect(dialog.open).toBe(true);
  expect(screen.getByRole('dialog', { name: 'Chat list' })).toBe(dialog);
  expect(document.activeElement?.textContent).toBe('New chat');
  expect(window.history.length).toBe(entries);
  expect(onClose).not.toHaveBeenCalled();
});

test('focus returns to where it was when a press on the scrim closes the drawer', () => {
  const { dialog, glyph } = openDrawer();
  // The scrim is the dialog's own backdrop, so the press lands on the dialog itself.
  fireEvent.click(dialog);
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(glyph);
});

test('focus returns when a chosen row closes the drawer', () => {
  const { dialog, glyph } = openDrawer();
  fireEvent.click(screen.getAllByRole('link', { name: /garden/ })[0] as HTMLElement);
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(glyph);
});

test('focus returns when New chat closes the drawer', () => {
  const { dialog, glyph } = openDrawer();
  fireEvent.click(screen.getAllByRole('button', { name: 'New chat' })[0] as HTMLElement);
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(glyph);
});

test('a press elsewhere in the drawer leaves it open', () => {
  const { dialog } = openDrawer();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  fireEvent.click(screen.getAllByText('Gengar')[0] as HTMLElement);
  expect(dialog.open).toBe(true);
});

test('focus returns when the browser closes the dialog, as Escape does', () => {
  const onClose = vi.fn();
  const { dialog, glyph } = openDrawer(onClose);
  act(() => {
    dialog.close();
    vi.runAllTimers();
  });
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(glyph);
});

test('closing the drawer from outside reports nothing back', () => {
  const onClose = vi.fn();
  const { dialog } = openDrawer(onClose);
  fireEvent.click(dialog);
  act(() => vi.runAllTimers());
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('a close that is reported after the drawer opened again is ignored', () => {
  const onClose = vi.fn();
  const { dialog, glyph } = openDrawer(onClose);
  fireEvent.click(dialog);
  fireEvent.click(glyph);
  act(() => vi.runAllTimers());
  expect(dialog.open).toBe(true);
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('widening closes the drawer', () => {
  const { dialog, matchMedia, widen } = openDrawer();
  expect(matchMedia).toHaveBeenCalledWith('(min-width: 900px)');
  widen(true);
  expect(dialog.open).toBe(false);
});

test('widening hands the focus to New chat of the column, as the glyph is gone', () => {
  const { widen } = openDrawer();
  widen(true);
  const column = screen.getByTestId('column');
  expect(document.activeElement).toBe(column.querySelector('.chat-list-new'));
});

test('widening hands the focus to Back of a column that shows the Archived view', () => {
  const { widen } = openDrawer(undefined, 'archived');
  widen(true);
  const column = screen.getByTestId('column');
  expect(document.activeElement).toBe(column.querySelector('.chat-list-back'));
});

test('a change to a narrow window leaves the drawer open', () => {
  const { dialog, widen } = openDrawer();
  widen(false);
  expect(dialog.open).toBe(true);
});

test('a closed drawer no longer watches the width', () => {
  const onClose = vi.fn();
  const { dialog, widen } = openDrawer(onClose);
  fireEvent.click(dialog);
  widen(true);
  expect(onClose).toHaveBeenCalledTimes(1);
});
