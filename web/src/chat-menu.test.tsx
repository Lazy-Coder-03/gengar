import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatMenu, ChatMenuButton } from './chat-menu.tsx';

const onArchive = vi.fn();
const onPutBack = vi.fn();
const onDelete = vi.fn();

// The dialog remembers its last change from one test to the next. A browser's clock never goes back,
// so each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;

// jsdom has no modal dialog: these do what the browser does that the menu relies on.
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
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

type Chat = ComponentProps<typeof ChatMenu>['chat'];

const kite: Chat = { id: '2', name: 'Build a kite', isArchived: false };

type PageProps = { chat?: Chat; canDelete?: boolean };

function Page({ chat = kite, canDelete = false }: PageProps) {
  const [menu, setMenu] = useState({ isOpen: false, isMade: false });
  return (
    <>
      <ChatMenuButton
        label="Menu for this chat"
        isOpen={menu.isOpen}
        onOpen={() => setMenu({ isOpen: true, isMade: true })}
      />
      <div className="message-list" tabIndex={-1} />
      {menu.isMade && (
        <ChatMenu
          open={menu.isOpen}
          chat={chat}
          onArchive={onArchive}
          onPutBack={onPutBack}
          onDelete={canDelete ? onDelete : undefined}
          onClose={() => setMenu({ isOpen: false, isMade: true })}
        />
      )}
    </>
  );
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function menuButton() {
  return button('Menu for this chat');
}

function dialog() {
  return document.querySelector('dialog') as HTMLDialogElement;
}

function pass(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function openMenu(chat?: Chat, canDelete?: boolean) {
  render(<Page chat={chat} canDelete={canDelete} />, { wrapper: StrictMode });
  fireEvent.click(menuButton());
  pass(400);
}

test('the menu button says whether its menu is open', () => {
  render(<Page />);
  const opener = menuButton();
  expect(opener.getAttribute('aria-haspopup')).toBe('dialog');
  expect(opener.getAttribute('aria-expanded')).toBe('false');
  expect(opener.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  expect(opener.querySelectorAll('circle')).toHaveLength(3);

  fireEvent.click(opener);
  expect(opener.getAttribute('aria-expanded')).toBe('true');
});

test('the menu names the chat and starts at Archive', () => {
  openMenu();
  expect(screen.getByRole('dialog', { name: 'Build a kite' })).toBe(dialog());
  expect(dialog().querySelector('bdi')?.textContent).toBe('Build a kite');
  expect([...dialog().querySelectorAll('button')].map((one) => one.textContent)).toEqual([
    'Close',
    'Archive',
  ]);
  expect(document.activeElement).toBe(button('Archive'));
});

test('a press on Archive closes the menu and archives once', () => {
  openMenu();
  fireEvent.click(button('Archive'));
  expect(dialog().open).toBe(false);
  expect(onArchive).toHaveBeenCalledTimes(1);
  expect(onPutBack).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(menuButton());
});

test("an archived chat's menu says Put back", () => {
  openMenu({ ...kite, isArchived: true });
  expect(screen.queryByRole('button', { name: 'Archive' })).toBeNull();
  expect(document.activeElement).toBe(button('Put back'));
  fireEvent.click(button('Put back'));
  expect(onPutBack).toHaveBeenCalledTimes(1);
  expect(onArchive).not.toHaveBeenCalled();
});

test('Close, Escape and the scrim close it', () => {
  openMenu();
  // What the browser does on Escape and on a phone's Back.
  const pressEscape = () => {
    dialog().close();
    pass(0);
  };
  for (const close of [
    () => fireEvent.click(button('Close')),
    pressEscape,
    () => fireEvent.click(dialog()),
  ]) {
    close();
    expect(dialog().open).toBe(false);
    expect(document.activeElement).toBe(menuButton());
    expect(menuButton().getAttribute('aria-expanded')).toBe('false');
    pass(400);
    fireEvent.click(menuButton());
    pass(400);
    expect(dialog().open).toBe(true);
  }
  expect(onArchive).not.toHaveBeenCalled();
  expect(onPutBack).not.toHaveBeenCalled();
});

test('the focus goes to the message list when the button takes none any more', () => {
  openMenu();
  menuButton().setAttribute('disabled', '');
  fireEvent.click(button('Close'));
  expect(document.activeElement).toBe(document.querySelector('.message-list'));
});

// A browser clicks a button with each Enter that is not prevented, a held one again and again.
function pressEnter(isHeld: boolean) {
  const target = document.activeElement as HTMLElement;
  const enter = createEvent.keyDown(target, { key: 'Enter', repeat: isHeld });
  if (fireEvent(target, enter)) fireEvent.click(target);
}

test('a held Enter opens the menu and archives nothing', () => {
  render(<Page />, { wrapper: StrictMode });
  menuButton().focus();
  pressEnter(false);
  expect(dialog().open).toBe(true);
  expect(document.activeElement).toBe(button('Archive'));
  for (let repeat = 0; repeat < 20; repeat += 1) {
    pass(50);
    pressEnter(true);
  }
  expect(dialog().open).toBe(true);
  expect(onArchive).not.toHaveBeenCalled();
});

test.each([
  ['Archive', kite],
  ['Put back', { ...kite, isArchived: true }],
])('Delete stands apart and asks once, under %s', (act, chat) => {
  openMenu(chat, true);
  const line = screen.getByRole('separator');
  expect(line.previousElementSibling).toBe(button(act));
  expect(line.nextElementSibling).toBe(button('Delete'));
  expect(button('Delete').className).toBe(button(act).className);
  expect(document.activeElement).toBe(button(act));

  fireEvent.click(button('Delete'));
  expect(dialog().open).toBe(false);
  expect(onDelete).toHaveBeenCalledTimes(1);
  expect(onArchive).not.toHaveBeenCalled();
  expect(onPutBack).not.toHaveBeenCalled();
});

test('a held Enter does not reach Delete', () => {
  render(<Page canDelete />, { wrapper: StrictMode });
  menuButton().focus();
  pressEnter(false);
  function hold() {
    for (let repeat = 0; repeat < 20; repeat += 1) {
      pass(50);
      pressEnter(true);
    }
  }
  hold();
  expect(document.activeElement).toBe(button('Archive'));
  pressEnter(false);
  expect(onArchive).toHaveBeenCalledTimes(1);
  hold();
  expect(dialog().open).toBe(false);
  expect(onArchive).toHaveBeenCalledTimes(1);
  expect(onDelete).not.toHaveBeenCalled();
});

test('a menu without onDelete has no Delete', () => {
  openMenu();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  expect(screen.queryByRole('separator')).toBeNull();
});

test('a second tap right after the press that opened it does nothing in it', () => {
  render(<Page />);
  fireEvent.click(menuButton());
  pass(399);
  fireEvent.click(button('Archive'));
  fireEvent.click(dialog());
  expect(onArchive).not.toHaveBeenCalled();
  expect(dialog().open).toBe(true);
});

test('a button that cannot be used says so, keeps the focus and opens nothing', () => {
  const onOpen = vi.fn();
  render(<ChatMenuButton label="Menu for this chat" isOpen={false} isDisabled onOpen={onOpen} />);
  fireEvent.click(menuButton());
  expect(menuButton().getAttribute('aria-disabled')).toBe('true');
  expect(menuButton().hasAttribute('disabled')).toBe(false);
  expect(document.activeElement).toBe(menuButton());
  expect(onOpen).not.toHaveBeenCalled();
});

test('a menu whose button went in an open drawer leaves the focus in the drawer', () => {
  render(
    <dialog open className="chat-list-drawer">
      <button type="button" className="chat-list-new">
        New chat
      </button>
    </dialog>,
  );
  openMenu();
  menuButton().setAttribute('disabled', '');
  fireEvent.click(button('Close'));
  expect(document.activeElement?.className).toBe('chat-list-new');
});
