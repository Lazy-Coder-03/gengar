import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { type ComponentProps, StrictMode, useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatList, ChatListDrawer } from './chat-list.tsx';
import { type ChatListView, useLoadedChats } from './loaded-chats.ts';
import type { Answer, Api, ChatSummary } from './types.ts';
import type { AlwaysAllowedList } from './use-always-allowed-commands.ts';

const NOW = new Date(2026, 11, 24, 18, 0);

function chat(id: string, firstWords: string, created: Date): ChatSummary {
  const createdAt = created.toISOString();
  return {
    id,
    title: null,
    firstWords,
    beganWithFilesAlone: false,
    hasRunningReply: false,
    createdAt,
    archivedAt: null,
  };
}

const garden = chat('1', 'Plan the garden', new Date(2026, 11, 24, 9, 5));
const gate = chat('2', 'Fix the gate', new Date(2026, 2, 3, 12, 0));
const soup = chat('3', 'A soup for six', new Date(2025, 11, 24, 12, 0));

const noAlwaysAllowedCommands: AlwaysAllowedList = {
  status: 'loaded',
  commands: [],
  isKnownEmpty: true,
  removals: {},
  said: { words: '', count: 0 },
  read: async () => {},
  remove: async () => {},
};

function list(props: Partial<ComponentProps<typeof ChatList>> = {}) {
  return (
    <ChatList
      status="loaded"
      chats={[gate, soup, garden]}
      archivedChats={[]}
      view="chats"
      onViewChange={() => {}}
      refreshFailed={false}
      alwaysAllowedCommands={noAlwaysAllowedCommands}
      moves={{}}
      spokenByPage={new Map()}
      isReloading={false}
      onMove={() => {}}
      onOpenMenu={() => {}}
      isAtMemories={false}
      isAtRemindersOrLoops={false}
      onOpenChat={() => {}}
      onOpenMemories={() => {}}
      onOpenReminders={() => {}}
      isMeetingStarting={false}
      hasMeetingFailed={false}
      onOpenMeeting={() => {}}
      onNewChat={() => {}}
      onRetry={() => {}}
      {...props}
    />
  );
}

/** The rows, without the link to the memories at the foot. */
function chatLinks(): HTMLElement[] {
  return screen.queryAllByRole('link').filter((link) => link.matches('.chat-list-row'));
}

function rowTexts(): (string | null)[] {
  return chatLinks().map((link) => link.querySelector('.chat-list-chat-name')?.textContent ?? null);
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
  expect(chatLinks().map((link) => link.getAttribute('href'))).toEqual([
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
  expect(chatLinks()[0]?.querySelector('bdi')?.textContent).toBe('Spring beds');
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

test('at midnight the time of a chat becomes its day, every night', () => {
  const late = chat('5', 'Close the shed', new Date(2026, 11, 26, 9, 0));
  const { rerender } = render(list({ chats: [garden] }));
  const time = formatted(garden, { hour: 'numeric', minute: '2-digit' });
  act(() => vi.advanceTimersByTime(6 * 3_600_000 - 1));
  expect(dateOf(/garden/)).toBe(time);
  act(() => vi.advanceTimersByTime(1));
  expect(dateOf(/garden/)).toBe(formatted(garden, { day: 'numeric', month: 'short' }));
  // The next night has its own.
  expect(vi.getTimerCount()).toBe(1);

  act(() => vi.advanceTimersByTime(24 * 3_600_000));
  rerender(list({ chats: [late] }));
  expect(dateOf(/shed/)).toBe(formatted(late, { hour: 'numeric', minute: '2-digit' }));
  act(() => vi.advanceTimersByTime(24 * 3_600_000));
  expect(dateOf(/shed/)).toBe(formatted(late, { day: 'numeric', month: 'short' }));
});

test('a clock set back before midnight does not stop the new day', () => {
  const { unmount } = render(list({ chats: [garden] }));
  act(() => vi.advanceTimersByTime(6 * 3_600_000 - 10_000));
  vi.setSystemTime(Date.now() - 2_000);
  act(() => vi.advanceTimersByTime(10_000));
  expect(dateOf(/garden/)).toBe(formatted(garden, { hour: 'numeric', minute: '2-digit' }));
  act(() => vi.advanceTimersByTime(2_000));
  expect(dateOf(/garden/)).toBe(formatted(garden, { day: 'numeric', month: 'short' }));
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test('each date keeps the moment it stands for', () => {
  render(list());
  const time = screen.getByRole('link', { name: /garden/ }).querySelector('time');
  expect(time?.getAttribute('datetime')).toBe(garden.createdAt);
});

test('only the open chat is marked as the current page', () => {
  render(list({ openChatId: '2' }));
  const current = chatLinks().map((link) => link.getAttribute('aria-current'));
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
  // The one that waits for midnight.
  expect(vi.getTimerCount()).toBe(1);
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

test.each(['loading', 'loaded', 'failed'] as const)(
  'a late backup is told over the foot of a list that is %s',
  (status) => {
    const lateBackup = 'The nightly backup fails.';
    const { rerender } = render(list({ status, lateBackup }));
    const foot = footButton().parentElement;
    expect(foot?.previousElementSibling?.textContent).toBe(lateBackup);
    rerender(list({ status }));
    expect(screen.queryByText(lateBackup)).toBeNull();
  },
);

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
test.each(['Archived', 'Always allowed commands', 'Back'])(
  'a held Enter on %s does not click again',
  (name) => {
    render(<SwitchingList />);
    if (name === 'Back') fireEvent.click(footButton());
    const button = screen.getByRole('button', { name });
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button, { key: 'Tab', repeat: true })).toBe(true);
  },
);

test.each([
  ['Memories', '/memories', 'onOpenMemories'],
  ['Reminders and loops', '/reminders', 'onOpenReminders'],
])('%s is a link that opens them here, or in a new tab with a modifier key', (name, href, prop) => {
  const onOpen = vi.fn();
  render(list({ [prop]: onOpen }));
  const link = screen.getByRole('link', { name });
  expect(link.getAttribute('href')).toBe(href);
  expect(link.getAttribute('aria-current')).toBeNull();
  link.addEventListener('click', (event) => event.preventDefault(), { once: true });
  fireEvent.click(link, { ctrlKey: true });
  expect(onOpen).not.toHaveBeenCalled();
  expect(fireEvent.click(link)).toBe(false);
  expect(onOpen).toHaveBeenCalledOnce();
});

test.each([
  ['Memories', { isAtMemories: true }],
  ['Reminders and loops', { isAtRemindersOrLoops: true }],
])('at their page the link %s alone is marked as open', (name, place) => {
  render(list(place));
  const link = screen.getByRole('link', { name });
  expect(screen.getAllByRole('link', { current: 'page' })).toEqual([link]);
});

test.each(['Memories', 'Reminders and loops'])('a press on %s closes the drawer', (name) => {
  const onClose = vi.fn();
  HTMLDialogElement.prototype.showModal = vi.fn();
  render(
    <ChatListDrawer open={false} onClose={onClose}>
      {list()}
    </ChatListDrawer>,
  );
  fireEvent.click(screen.getByRole('link', { name, hidden: true }));
  expect(onClose).toHaveBeenCalledOnce();
});

test('the foot has Reminders, Memories, the first meeting, Archived and Always allowed commands', () => {
  render(list({ meetingWords: 'Start the first meeting' }));
  const foot = footButton().parentElement as HTMLElement;
  const rows = Array.from(foot.querySelectorAll('.chat-list-foot-row'));
  expect(rows.map((row) => row.textContent)).toEqual([
    'Reminders and loops',
    'Memories',
    'Start the first meeting',
    'Archived',
    'Always allowed commands',
  ]);
  expect(rows[1]?.className).toBe(rows[0]?.className);
  expect(rows[4]?.className).toBe(rows[3]?.className);
});

test('the row of the first meeting keeps its room until its words are known', () => {
  const { rerender } = render(list());
  const place = document.querySelector('.chat-list-meeting');
  expect(place?.previousElementSibling).toBe(screen.getByRole('link', { name: 'Memories' }));
  expect(place?.childElementCount).toBe(0);
  expect(screen.queryByRole('button', { name: /first meeting/ })).toBeNull();
  rerender(list({ meetingWords: 'Carry on the first meeting' }));
  const row = screen.getByRole('button', { name: 'Carry on the first meeting' });
  expect(row.parentElement).toBe(place);
});

test('a press on the row of the first meeting asks once, and leaves the drawer open', () => {
  const onClose = vi.fn();
  const onOpenMeeting = vi.fn();
  const drawer = (isMeetingStarting: boolean) => (
    <ChatListDrawer open={false} onClose={onClose}>
      {list({ meetingWords: 'Start the first meeting', isMeetingStarting, onOpenMeeting })}
    </ChatListDrawer>
  );
  const { rerender } = render(drawer(false));
  const name = 'Start the first meeting';
  const row = screen.getByRole('button', { name, hidden: true });
  expect(row.getAttribute('aria-disabled')).toBe('false');
  fireEvent.click(row);
  rerender(drawer(true));
  expect(row.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(row);
  expect(onOpenMeeting).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(row, { key: 'Enter', repeat: true })).toBe(false);
});

test('a first meeting that did not open is told right over the foot, and the focus stays', () => {
  const words = { meetingWords: 'Start the first meeting', lateBackup: 'No backup.' };
  const { rerender } = render(list(words));
  const row = screen.getByRole('button', { name: words.meetingWords });
  row.focus();
  rerender(list({ ...words, hasMeetingFailed: true }));
  expect(failureLine()?.textContent).toBe('The meeting did not open. Try again.');
  expect(failureLine()?.querySelector('svg')).not.toBeNull();
  expect(failureLine()?.nextElementSibling).toBe(footButton().parentElement);
  expect(document.activeElement).toBe(row);
  // The page is about to load anew for the login.
  rerender(list({ ...words, hasMeetingFailed: true, isReloading: true }));
  expect(failureLine()).toBeNull();
});

test('the sentence of a failed start keeps its room, unread, until the next start is answered', () => {
  const failed = { meetingWords: 'Start the first meeting', hasMeetingFailed: true };
  const { container, rerender } = render(list(failed));
  const roomOf = () => container.querySelector('.chat-list-meeting-failure');
  const told = roomOf();
  rerender(list({ ...failed, isMeetingStarting: true }));
  expect(roomOf()?.textContent).toBe('The meeting did not open. Try again.');
  expect(roomOf()?.hasAttribute('data-waiting')).toBe(true);
  expect(screen.queryByRole('alert')).toBeNull();
  // A new element, since a screen reader reads an alert that comes and not one that stays.
  rerender(list(failed));
  expect(screen.getByRole('alert')).toBe(roomOf());
  expect(roomOf()).not.toBe(told);
  expect(roomOf()?.hasAttribute('data-waiting')).toBe(false);
});

test.each(['Archived', 'Always allowed commands'])(
  'Back returns the focus to the row that opened the view: %s',
  (name) => {
    render(<SwitchingList />);
    const row = screen.getByRole('button', { name });
    row.focus();
    fireEvent.click(row);
    expect(screen.getByRole('heading', { level: 2, name })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
    const back = screen.getByRole('button', { name: 'Back' });
    expect(document.activeElement).toBe(back);
    fireEvent.click(back);
    expect(document.activeElement).toBe(screen.getByRole('button', { name }));
  },
);

test('the always allowed view tells how an archive asked before it was opened ended', async () => {
  const server = fakeServer();
  fakeModalDialog();
  fakeWidth();
  const view = render(<LiveList api={server.api} view="chats" />);
  await act(async () => {});
  await archive('Fix the gate');
  view.rerender(<LiveList api={server.api} view="always-allowed" />);
  await server.answer(0);
  expect(said()).toBe('Archived');
  // Outside the panel an unseen line would give the drawer something to scroll.
  const panel = screen.getByRole('region', { name: 'Always allowed commands' });
  expect(within(panel).getAllByRole('status')).toHaveLength(screen.getAllByRole('status').length);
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

type OpenerProps = { onClose?: () => void; columnView?: ChatListView };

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

function openDrawer(onClose?: () => void, columnView?: ChatListView) {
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
  expect(matchMedia).toHaveBeenCalledWith('(min-width: 56.25em)');
  widen(true);
  expect(dialog.open).toBe(false);
});

test('widening hands the focus to New chat of the column, as the glyph is gone', () => {
  const { widen } = openDrawer();
  widen(true);
  const column = screen.getByTestId('column');
  expect(document.activeElement).toBe(column.querySelector('.chat-list-new'));
});

test.each(['archived', 'always-allowed'] as const)(
  'widening hands the focus to Back of a column that shows the view %s',
  (view) => {
    const { widen } = openDrawer(undefined, view);
    widen(true);
    const column = screen.getByTestId('column');
    expect(document.activeElement).toBe(column.querySelector('.chat-list-back'));
  },
);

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

const noConnection: Answer<never> = { ok: false, failure: { kind: 'no-connection' } };
const loginEnded: Answer<never> = { ok: false, failure: { kind: 'login-ended' } };
const done: Answer<undefined> = { ok: true, value: undefined };

function refused(status: number, sentence: string): Answer<never> {
  return { ok: false, failure: { kind: 'refused', status, sentence } };
}

// A server whose archive and put back are answered only when the test says so.
function fakeServer(chats = [gate, soup, garden]) {
  let stored = chats;
  const waiting: ((answer: Answer<undefined>) => void)[] = [];
  function ask(chatId: string, archivedAt: string | null) {
    return new Promise<Answer<undefined>>((resolve) => {
      waiting.push((answer) => {
        if (answer.ok) {
          stored = stored.map((one) => (one.id === chatId ? { ...one, archivedAt } : one));
        } else if (answer.failure.kind === 'refused' && answer.failure.status === 404) {
          stored = stored.filter((one) => one.id !== chatId);
        }
        resolve(answer);
      });
    });
  }
  const api = {
    listChats: vi.fn(async () => ({ ok: true as const, value: stored })),
    archiveChat: vi.fn((chatId: string) => ask(chatId, NOW.toISOString())),
    unarchiveChat: vi.fn((chatId: string) => ask(chatId, null)),
  };
  const answer = async (move: number, given: Answer<undefined> = done) => {
    await act(async () => waiting[move]?.(given));
  };
  return { api, answer };
}

type LiveProps = Partial<ComponentProps<typeof ChatList>> & {
  api: ReturnType<typeof fakeServer>['api'];
};

// The list with the moves of a loaded page. "Archive it" and "Put it back" stand for the act of the
// row's menu, "Delete it" for a delete that was answered, and "by a key" for one with a focus ring.
function LiveList({ api, ...props }: LiveProps) {
  const loaded = useLoadedChats(api as unknown as Api, () => {});
  const [menu, setMenu] = useState<{
    opener: string;
    label: string;
    act(): void;
    remove(showedRing: boolean): void;
  }>();
  return (
    <>
      <ChatListDrawer open={props.view !== 'archived'} onClose={() => loaded.settleMoves('chats')}>
        {null}
      </ChatListDrawer>
      {list({
        chats: loaded.chats,
        archivedChats: loaded.archivedChats,
        moves: loaded.moves,
        onMove: (chatId, moveAct) => {
          if (moveAct === 'archive') loaded.archive(chatId);
          else loaded.putBack(chatId);
        },
        menuOpener: menu?.opener,
        onOpenMenu: (chosen, opener, { moveChat, tellDeleted }) => {
          if (loaded.moves[chosen.id]?.step === 'failed') loaded.settleMove(chosen.id);
          const isArchived = chosen.archivedAt !== null;
          const label = isArchived ? 'Put it back' : 'Archive it';
          setMenu({
            opener,
            label,
            act: () => moveChat(chosen.id, isArchived ? 'put-back' : 'archive'),
            remove(showedRing) {
              flushSync(() => {
                setMenu(undefined);
                loaded.markDeleted(chosen.id);
              });
              tellDeleted('Chat deleted, 1 memory kept', showedRing);
            },
          });
        },
        ...props,
      })}
      {menu && (
        <button type="button" onClick={() => setMenu(undefined)}>
          Close it
        </button>
      )}
      {menu && (
        <button
          type="button"
          onClick={() => {
            setMenu(undefined);
            menu.act();
          }}
        >
          {menu.label}
        </button>
      )}
      {menu && (
        <button type="button" onClick={() => menu.remove(false)}>
          Delete it
        </button>
      )}
      {menu && (
        <button type="button" onClick={() => menu.remove(true)}>
          Delete it by a key
        </button>
      )}
      <button type="button" onClick={() => loaded.settleMoves(props.view ?? 'chats')}>
        Elsewhere
      </button>
    </>
  );
}

async function renderLive(
  props: Partial<ComponentProps<typeof ChatList>> = {},
  stored?: ChatSummary[],
) {
  fakeModalDialog();
  fakeWidth();
  const server = fakeServer(stored);
  const view = render(
    <StrictMode>
      <LiveList api={server.api} {...props} />
    </StrictMode>,
  );
  await act(async () => {});
  return { ...server, view };
}

function menuOf(name: string): HTMLElement {
  return screen.getByRole('button', { name: `Menu for ${name}` });
}

async function archive(name: string) {
  fireEvent.click(menuOf(name));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Archive it' })));
}

function rowOf(name: string): HTMLElement {
  const names = screen.getAllByText(name, { selector: 'bdi' });
  return names[0]?.closest('li') as HTMLElement;
}

function undoIn(name: string): HTMLElement {
  return within(rowOf(name)).getByRole('button', { name: /Undo|Putting back|Archiving/ });
}

/** Undo takes no press for 400 ms after it appears. */
function waitForUndo() {
  act(() => vi.advanceTimersByTime(400));
}

async function press(button: HTMLElement) {
  await act(async () => fireEvent.click(button));
}

function said(): string {
  return screen
    .getAllByRole('status')
    .map((line) => line.textContent)
    .join('');
}

test('a row has a link and a menu button', () => {
  render(list({ openChatId: '1' }));
  const link = screen.getByRole('link', { name: /garden/ });
  const button = menuOf('Plan the garden');
  expect(button.getAttribute('aria-haspopup')).toBe('dialog');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  // Outside the link, or a press on it would close the drawer.
  expect(button.closest('.chat-list-row')).toBeNull();
  expect(link.getAttribute('aria-current')).toBe('page');
  expect(link.closest('li')?.contains(button)).toBe(true);
  expect(link.closest('li')?.dataset.open).toBe('true');
  expect(rowOf('Fix the gate').dataset.open).toBeUndefined();
});

test('the menu button leaves the drawer open', () => {
  const { dialog } = openDrawer();
  fireEvent.click(
    screen.getAllByRole('button', { name: 'Menu for Plan the garden' })[0] as Element,
  );
  expect(dialog.open).toBe(true);
});

test('only the pressed button is expanded', () => {
  const onOpenMenu = vi.fn();
  const { rerender } = render(
    <>
      {list({ onOpenMenu })}
      {list({ onOpenMenu })}
    </>,
  );
  const [first] = screen.getAllByRole('button', { name: 'Menu for Plan the garden' });
  fireEvent.click(first as HTMLElement);
  const opener = onOpenMenu.mock.calls[0]?.[1] as string;
  rerender(
    <>
      {list({ menuOpener: opener })}
      {list({ menuOpener: opener })}
    </>,
  );
  const expanded = screen.getAllByRole('button', { expanded: true });
  expect(expanded).toEqual([first]);
});

test('Undo appears only after the answer', async () => {
  const onOpenChat = vi.fn();
  const { api, answer } = await renderLive({ openChatId: '1', onOpenChat });
  await archive('Plan the garden');
  expect(api.archiveChat.mock.calls).toEqual([['1']]);
  const row = rowOf('Plan the garden');
  const link = within(row).getByRole('link');
  expect(link.getAttribute('aria-disabled')).toBe('true');
  expect(menuOf('Plan the garden').getAttribute('aria-disabled')).toBe('true');
  expect(row.textContent).toContain('Archiving');
  expect(within(row).queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(row.textContent).not.toContain('Archived:');
  // Neither control can be pressed.
  fireEvent.click(link);
  fireEvent.click(menuOf('Plan the garden'));
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Archive it' })).toBeNull();
  expect(said()).toBe('');

  await answer(0);
  expect(row.textContent).toBe('Archived:Plan the gardenUndo');
  expect(within(row).queryByRole('link')).toBeNull();
  expect(within(row).queryByRole('button', { name: /Menu for/ })).toBeNull();
  expect(row.dataset.open).toBeUndefined();
  const described = undoIn('Plan the garden').getAttribute('aria-describedby') as string;
  expect(document.getElementById(described)?.textContent).toBe('Archived:Plan the garden');
  expect(said()).toBe('Archived');
});

test('Undo gives the row back at its place', async () => {
  const { api, answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0);
  waitForUndo();
  await press(undoIn('Fix the gate'));
  expect(api.unarchiveChat.mock.calls).toEqual([['2']]);
  const button = undoIn('Fix the gate');
  expect(button.textContent).toBe('UndoPutting back');
  expect(button.getAttribute('aria-disabled')).toBe('true');
  await press(button);
  expect(api.unarchiveChat).toHaveBeenCalledTimes(1);

  await answer(1);
  expect(rowTexts()).toEqual(['Plan the garden', 'Fix the gate', 'A soup for six']);
  expect(menuOf('Fix the gate').getAttribute('aria-disabled')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(said()).toBe('Put back');
});

test('a press on Undo in the moment it appears does nothing', async () => {
  const { api, answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0);
  await press(undoIn('Fix the gate'));
  act(() => vi.advanceTimersByTime(399));
  await press(undoIn('Fix the gate'));
  expect(api.unarchiveChat).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(undoIn('Fix the gate'), { key: 'Enter', repeat: true })).toBe(false);
  act(() => vi.advanceTimersByTime(1));
  await press(undoIn('Fix the gate'));
  expect(api.unarchiveChat).toHaveBeenCalledTimes(1);
});

test('three Undo rows stay for an hour', async () => {
  const { api, answer } = await renderLive();
  for (const name of ['Plan the garden', 'Fix the gate', 'A soup for six']) await archive(name);
  await answer(2);
  await answer(0);
  await answer(1);
  act(() => vi.advanceTimersByTime(3_600_000));
  expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(3);
  await press(undoIn('Fix the gate'));
  await answer(3);
  expect(api.unarchiveChat.mock.calls).toEqual([['2']]);
  expect(rowTexts()).toEqual(['Fix the gate']);
  expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Elsewhere' }));
  waitForRowsToClose();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(rowTexts()).toEqual(['Fix the gate']);
});

test.each([
  ['no connection', noConnection, 'Not archived: no connection to the server.', true],
  ['refused', refused(500, 'The server is busy'), 'Not archived. The server is busy.', true],
  ['an ended login', loginEnded, 'Not archived. Your login has ended.', false],
])('each failure has its sentence under the row: %s', async (_, failed, sentence, canRetry) => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0, failed);
  const row = rowOf('Fix the gate');
  const failure = row.querySelector('.chat-list-failure') as HTMLElement;
  expect(failure.textContent).toBe(canRetry ? `${sentence}Try again` : sentence);
  expect(failure.querySelector('svg')).not.toBeNull();
  // The row itself is as it was, and the list's line says what stands under it.
  expect(within(row).getByRole('link').getAttribute('aria-disabled')).toBeNull();
  expect(menuOf('Fix the gate').getAttribute('aria-disabled')).toBeNull();
  expect(said()).toBe(sentence);
});

test.each([
  ['no connection', noConnection, 'Not put back: no connection to the server.', true],
  ['refused', refused(500, 'The server is busy'), 'Not put back. The server is busy.', true],
  ['an ended login', loginEnded, 'Not put back. Your login has ended.', false],
])('a failed Undo stays an Undo row: %s', async (_, failed, sentence, canRetry) => {
  const { api, answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0);
  waitForUndo();
  await press(undoIn('Fix the gate'));
  await answer(1, failed);
  const row = rowOf('Fix the gate');
  const failure = row.querySelector('.chat-list-failure') as HTMLElement;
  expect(failure.textContent).toBe(canRetry ? `${sentence}Try again` : sentence);
  expect(undoIn('Fix the gate').textContent).toBe('Undo');
  expect(said()).toBe(sentence);
  if (!canRetry) return;
  await press(within(row).getByRole('button', { name: 'Try again' }));
  expect(api.unarchiveChat).toHaveBeenCalledTimes(2);
  expect(row.querySelector('.chat-list-failure')).toBeNull();
});

test('a chat already deleted says so without a button', async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  const row = rowOf('Fix the gate');
  menuOf('Fix the gate').focus();
  await answer(0, refused(404, 'This chat does not exist'));
  expect(row.textContent).toBe('This chat was already deleted.');
  expect(within(row).queryByRole('button')).toBeNull();
  expect(within(row).queryByRole('link')).toBeNull();
  expect(said()).toBe('This chat was already deleted.');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New chat' }));
  fireEvent.click(screen.getByRole('button', { name: 'Elsewhere' }));
  waitForRowsToClose();
  expect(document.querySelector('.chat-list-gone')).toBeNull();
});

test('a failure goes when the drawer closes', async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0, noConnection);
  expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  // The scrim.
  await press(screen.getByRole('dialog', { name: 'Chat list' }));
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test("a failure goes with a press on the row's menu", async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0, noConnection);
  await press(menuOf('Fix the gate'));
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('Try again asks again and leaves the focus on the menu button', async () => {
  const { api, answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0, noConnection);
  const retry = screen.getByRole('button', { name: 'Try again' });
  retry.focus();
  await press(retry);
  expect(api.archiveChat).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(menuOf('Fix the gate'));
  expect(rowOf('Fix the gate').textContent).toContain('Archiving');
  await answer(1);
  expect(document.activeElement).toBe(undoIn('Fix the gate'));
  expect(said()).toBe('Archived');
});

test('a lost answer that the list shows as done ends with Undo and Archived', async () => {
  const { api, answer } = await renderLive();
  await archive('Fix the gate');
  api.listChats.mockResolvedValue({
    ok: true,
    value: [{ ...gate, archivedAt: NOW.toISOString() }, soup, garden],
  });
  await answer(0, noConnection);
  expect(undoIn('Fix the gate')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(said()).toBe('Archived');
});

test("the focus goes to Undo only from the row's menu button", async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  menuOf('Fix the gate').focus();
  await answer(0);
  expect(document.activeElement).toBe(undoIn('Fix the gate'));
  waitForUndo();
  await press(undoIn('Fix the gate'));
  await answer(1);
  expect(document.activeElement).toBe(menuOf('Fix the gate'));

  // The owner has moved on.
  await archive('A soup for six');
  menuOf('Plan the garden').focus();
  await answer(2);
  expect(document.activeElement).toBe(menuOf('Plan the garden'));
});

test('a focused link that the Undo row replaces hands the focus to its words', async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  within(rowOf('Fix the gate')).getByRole('link').focus();
  await answer(0);
  expect(document.activeElement?.textContent).toBe('Archived:Fix the gate');
});

test('a page about to load anew says it is being done and not that it failed', async () => {
  const { answer } = await renderLive({ isReloading: true });
  await archive('Fix the gate');
  await answer(0, loginEnded);
  expect(rowOf('Fix the gate').textContent).toContain('Archiving');
  expect(screen.queryByText(/Not archived/)).toBeNull();
  expect(said()).toBe('');
});

test('the list says nothing of a press made elsewhere', async () => {
  const { answer } = await renderLive({ spokenByPage: new Map([['2', true]]) });
  await archive('Fix the gate');
  await answer(0);
  expect(said()).toBe('');
});

test('of two lists only the pressed one speaks', async () => {
  const onOpenMenu = vi.fn();
  const onMove = vi.fn();
  const both = (moves: ComponentProps<typeof ChatList>['moves']) => (
    <>
      {list({ moves, onOpenMenu, onMove })}
      {list({ moves, onOpenMenu, onMove })}
    </>
  );
  const view = render(both({}));
  const [, second] = screen.getAllByRole('button', { name: 'Menu for Fix the gate' });
  fireEvent.click(second as HTMLElement);
  const { moveChat } = onOpenMenu.mock.calls[0]?.[2] ?? {};
  act(() => moveChat('2', 'archive'));
  expect(onMove).toHaveBeenCalledWith('2', 'archive');
  view.rerender(both({ 2: { act: 'archive', step: 'asking' } }));
  view.rerender(both({ 2: { act: 'archive', step: 'done' } }));
  const lines = screen.getAllByRole('status').map((line) => line.textContent);
  expect(lines).toEqual(['', 'Archived']);
});

test('the focus handed on shows a ring only where the old control did', async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  menuOf('Fix the gate').focus();
  const showedRing = menuOf('Fix the gate').matches(':focus-visible');
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  await answer(0);
  expect(focus.mock.calls).toEqual([[{ focusVisible: showedRing }]]);
  focus.mockRestore();
});

test('a press on a busy Undo takes nothing from the line', async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0);
  await archive('A soup for six');
  waitForUndo();
  await press(undoIn('Fix the gate'));
  await answer(1);
  expect(said()).toBe('Archived');
  await press(undoIn('Fix the gate'));
  expect(said()).toBe('Archived');
});

test('the words of the list wait for an open menu to close and are not said twice', async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  await press(menuOf('A soup for six'));
  await answer(0);
  expect(said()).toBe('');
  await press(screen.getByRole('button', { name: 'Close it' }));
  expect(said()).toBe('Archived');

  await press(menuOf('A soup for six'));
  await press(screen.getByRole('button', { name: 'Close it' }));
  expect(said()).toBe('');
});

test('a second tap after an Undo has ended meets nothing in the row', async () => {
  const onOpenChat = vi.fn();
  const { answer } = await renderLive({ onOpenChat });
  await archive('Fix the gate');
  await answer(0);
  waitForUndo();
  await press(undoIn('Fix the gate'));
  act(() => vi.advanceTimersByTime(1000));
  await answer(1);
  // The menu button and the link have taken the place of Undo.
  await press(menuOf('Fix the gate'));
  await press(within(rowOf('Fix the gate')).getByRole('link'));
  expect(screen.queryByRole('button', { name: 'Archive it' })).toBeNull();
  expect(onOpenChat).not.toHaveBeenCalled();
  waitForUndo();
  await press(menuOf('Fix the gate'));
  expect(screen.getByRole('button', { name: 'Archive it' })).toBeDefined();
});

test('a second tap after Try again meets nothing in the rows that moved up', async () => {
  const onOpenChat = vi.fn();
  const { api, answer } = await renderLive({ onOpenChat });
  await archive('Plan the garden');
  await archive('A soup for six');
  await archive('Fix the gate');
  await answer(0, noConnection);
  await answer(1);
  await answer(2, noConnection);
  waitForUndo();
  await press(within(rowOf('Plan the garden')).getByRole('button', { name: 'Try again' }));
  await press(within(rowOf('Fix the gate')).getByRole('button', { name: 'Try again' }));
  expect(api.archiveChat).toHaveBeenCalledTimes(4);
  await press(within(rowOf('Fix the gate')).getByRole('link'));
  await press(menuOf('Fix the gate'));
  await press(undoIn('A soup for six'));
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Archive it' })).toBeNull();
  expect(api.unarchiveChat).not.toHaveBeenCalled();
  waitForUndo();
  await press(within(rowOf('Fix the gate')).getByRole('link'));
  expect(onOpenChat).toHaveBeenCalledWith('2');
});

/** The Archived view with two chats in it. */
function renderArchive(props: Partial<ComponentProps<typeof ChatList>> = {}) {
  return renderLive({ view: 'archived', ...props }, [archived(gate), archived(soup)]);
}

async function putBack(name: string) {
  fireEvent.click(menuOf(name));
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Put it back' })));
}

function sentenceOf(name: string): string | null | undefined {
  return rowOf(name).querySelector('.chat-list-moved')?.textContent;
}

/** A row that leaves closes over `feedback`. */
function waitForRowsToClose() {
  act(() => vi.advanceTimersByTime(180));
}

test('a row put back from the Archived view has its Undo', async () => {
  const { api, answer } = await renderArchive();
  await putBack('Fix the gate');
  expect(rowOf('Fix the gate').textContent).toContain('Putting back');
  await answer(0);
  expect(sentenceOf('Fix the gate')).toBe('Put back:Fix the gate');
  expect(said()).toBe('Put back');

  waitForUndo();
  await press(undoIn('Fix the gate'));
  expect(api.archiveChat.mock.calls).toEqual([['2']]);
  expect(undoIn('Fix the gate').textContent).toContain('Archiving');
  await answer(1);
  expect(menuOf('Fix the gate')).toBeDefined();
  expect(said()).toBe('Archived');
});

test.each<[string, Answer<never>, string]>([
  ['no connection', noConnection, 'Not put back: no connection to the server.'],
  ['refused', refused(500, 'It broke'), 'Not put back. It broke.'],
])('a put back that failed says so under its row: %s', async (_, failed, sentence) => {
  const { api, answer } = await renderArchive();
  await putBack('Fix the gate');
  await answer(0, failed);
  expect(rowOf('Fix the gate').textContent).toContain(sentence);
  expect(said()).toBe(sentence);
  waitForUndo();
  await press(within(rowOf('Fix the gate')).getByRole('button', { name: 'Try again' }));
  expect(api.unarchiveChat).toHaveBeenCalledTimes(2);
});

test('an Undo that failed in the Archived view stays an Undo row', async () => {
  const { answer } = await renderArchive();
  await putBack('Fix the gate');
  await answer(0);
  waitForUndo();
  await press(undoIn('Fix the gate'));
  await answer(1, noConnection);
  expect(sentenceOf('Fix the gate')).toBe('Put back:Fix the gate');
  expect(said()).toBe('Not archived: no connection to the server.');
});

test('the Archived view tells how an archive asked before it was opened ended', async () => {
  const server = fakeServer();
  fakeModalDialog();
  fakeWidth();
  const onViewChange = vi.fn();
  const view = render(<LiveList api={server.api} view="chats" onViewChange={onViewChange} />);
  await act(async () => {});
  await archive('Fix the gate');
  view.rerender(<LiveList api={server.api} view="archived" onViewChange={onViewChange} />);
  await server.answer(0);
  expect(said()).toBe('Archived');
});

test('a row that leaves stays as it was until it has closed', async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0);
  await press(screen.getByRole('button', { name: 'Elsewhere' }));
  const row = rowOf('Fix the gate');
  expect(row.hasAttribute('inert')).toBe(true);
  expect(row.hasAttribute('data-leaving')).toBe(true);
  expect(sentenceOf('Fix the gate')).toBe('Archived:Fix the gate');
  waitForRowsToClose();
  expect(screen.queryByText('Fix the gate')).toBeNull();
});

test('a closing row takes no press', async () => {
  const onOpenChat = vi.fn();
  const { api, answer } = await renderLive({ onOpenChat });
  await archive('Fix the gate');
  await answer(0);
  waitForUndo();
  await press(screen.getByRole('button', { name: 'Elsewhere' }));
  await press(undoIn('Fix the gate'));
  expect(api.unarchiveChat).not.toHaveBeenCalled();
  // The row below moves up under the pointer.
  await press(screen.getByRole('link', { name: /soup/ }));
  await press(menuOf('A soup for six'));
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Archive it' })).toBeNull();
  waitForUndo();
  await press(screen.getByRole('link', { name: /soup/ }));
  expect(onOpenChat).toHaveBeenCalledWith('3');
});

test('the last row closes before the empty sentence shows', async () => {
  const { answer } = await renderLive({}, [gate]);
  await archive('Fix the gate');
  await answer(0);
  await press(screen.getByRole('button', { name: 'Elsewhere' }));
  expect(screen.queryByText(/No chats here/)).toBeNull();
  waitForRowsToClose();
  expect(screen.getByText(/No chats here/)).toBeDefined();
});

test('the focus in a row that leaves goes to the top of the list', async () => {
  const { answer } = await renderArchive();
  await putBack('Fix the gate');
  await answer(0);
  undoIn('Fix the gate').focus();
  await act(async () =>
    screen
      .getByRole('button', { name: 'Elsewhere' })
      .dispatchEvent(new MouseEvent('click', { bubbles: true })),
  );
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
});

// Deleted from a row

async function deleteFrom(name: string, how = 'Delete it') {
  await press(menuOf(name));
  await press(screen.getByRole('button', { name: how }));
}

test('the list says the words of a delete', async () => {
  await renderLive();
  await deleteFrom('Fix the gate');
  expect(said()).toBe('Chat deleted, 1 memory kept');
  waitForUndo();
  // It is not read out again as the next menu closes.
  await press(menuOf('A soup for six'));
  await press(screen.getByRole('button', { name: 'Close it' }));
  expect(said()).toBe('');
});

test('the focus follows a deleted row', async () => {
  await renderLive();
  await deleteFrom('Fix the gate');
  expect(rowOf('Fix the gate').hasAttribute('inert')).toBe(true);
  expect(document.activeElement).toBe(menuOf('A soup for six'));
  waitForUndo();
  expect(screen.queryByText('Fix the gate')).toBeNull();
});

test('the focus follows a deleted row to a chat made at the same moment', async () => {
  const madeAt = new Date(2026, 5, 1, 8, 0);
  const chats = [chat('10', 'Paint the door', madeAt), chat('9', 'Mend the chair', madeAt), soup];
  await renderLive({}, chats);
  await deleteFrom('Paint the door');
  // The row stays above its neighbour while it closes.
  const rows = Array.from(document.querySelectorAll('.chat-list-item'));
  const names = ['Paint the door', 'Mend the chair', 'A soup for six'];
  expect(rows).toEqual(names.map((name) => rowOf(name)));
  expect(document.activeElement).toBe(menuOf('Mend the chair'));
});

test('the focus after the last row goes to the one before, and then to New chat', async () => {
  await renderLive();
  await deleteFrom('A soup for six');
  expect(document.activeElement).toBe(menuOf('Fix the gate'));
  waitForUndo();
  await deleteFrom('Plan the garden');
  waitForUndo();
  await deleteFrom('Fix the gate');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New chat' }));
});

test('the focus passes over a row without a menu', async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0);
  waitForUndo();
  await deleteFrom('Plan the garden');
  expect(document.activeElement).toBe(menuOf('A soup for six'));
});

test('the focus follows a row that had left before its chat was deleted here', async () => {
  const { api } = await renderLive();
  await press(menuOf('Fix the gate'));
  // Another tab has deleted the chat.
  api.listChats.mockResolvedValue({ ok: true, value: [soup, garden] });
  await act(async () => void window.dispatchEvent(new Event('focus')));
  waitForRowsToClose();
  expect(screen.queryByText('Fix the gate')).toBeNull();
  await press(screen.getByRole('button', { name: 'Delete it' }));
  expect(document.activeElement).toBe(menuOf('A soup for six'));
});

test('the focus goes to Back when the Archived view is empty', async () => {
  await renderArchive();
  await deleteFrom('Fix the gate');
  expect(document.activeElement).toBe(menuOf('A soup for six'));
  waitForUndo();
  await deleteFrom('A soup for six');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
  waitForRowsToClose();
  expect(screen.getByText(/No archived chats/)).toBeDefined();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
});

test.each([
  ['no ring after a tap on Delete', 'Delete it', false],
  ['a ring after Delete by a key', 'Delete it by a key', true],
])('%s', async (_, how, focusVisible) => {
  await renderLive();
  await press(menuOf('Fix the gate'));
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  await press(screen.getByRole('button', { name: how }));
  expect(focus.mock.contexts.at(-1)).toBe(menuOf('A soup for six'));
  expect(focus.mock.lastCall).toEqual([{ focusVisible }]);
  focus.mockRestore();
});

test('a tap on the row that moved up opens nothing', async () => {
  const onOpenChat = vi.fn();
  await renderLive({ onOpenChat });
  await deleteFrom('Fix the gate');
  act(() => vi.advanceTimersByTime(399));
  await press(screen.getByRole('link', { name: /soup/ }));
  await press(menuOf('A soup for six'));
  expect(onOpenChat).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Delete it' })).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  await press(screen.getByRole('link', { name: /soup/ }));
  expect(onOpenChat.mock.calls).toEqual([['3']]);
});

test('an Undo row has no menu and so no Delete', async () => {
  const { answer } = await renderLive();
  await archive('Fix the gate');
  await answer(0);
  expect(undoIn('Fix the gate')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Menu for Fix the gate' })).toBeNull();
});

const photos: ChatSummary = {
  ...chat('4', '', new Date(2026, 11, 24, 10, 5)),
  beganWithFilesAlone: true,
  hasRunningReply: false,
};

test('a row named by its start has no date beside the name', () => {
  render(list({ chats: [garden, photos] }));
  const named = screen.getByRole('link', { name: /Chat from/ });
  expect(named.querySelector('time')).toBeNull();
  expect(dateOf(/Plan the garden/)).toBeTruthy();
});

test.each([
  ['chats', 'archive', 'Archiving'],
  ['archived', 'put-back', 'Putting back'],
] as const)("in %s, %s of such a chat says so in the date's place", (view, act, word) => {
  const moves = { '4': { act, step: 'asking' as const } };
  render(list({ view, chats: [photos], archivedChats: [archived(photos)], moves }));
  const link = screen.getByRole('link', { name: /Chat from/ });
  expect(link.querySelector('.chat-list-date')?.textContent).toBe(word);
  expect(link.querySelector('time')).toBeNull();
});

test.each([
  ['its start', photos, true],
  ['its words', garden, false],
])('the Undo row knows a chat that is named by %s', (_, summary, isMadeName) => {
  const moves = { [summary.id]: { act: 'archive' as const, step: 'done' as const } };
  const { container } = render(list({ chats: [summary], moves }));
  const name = container.querySelector('.chat-list-moved bdi');
  expect(name?.classList.contains('chat-list-made-name')).toBe(isMadeName);
});
