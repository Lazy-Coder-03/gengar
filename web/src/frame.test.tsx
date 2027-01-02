import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { Frame } from './frame.tsx';

function frame(props: Partial<ComponentProps<typeof Frame>> = {}) {
  return (
    <Frame
      title="Plan the garden"
      isNewChat={false}
      announcement=""
      chatListColumn={
        <nav aria-label="Chats">
          <button type="button">In the column</button>
        </nav>
      }
      ledge={<textarea aria-label="Message" />}
      onOpenChatList={() => {}}
      onNewChat={() => {}}
      onBackToChat={() => {}}
      {...props}
    >
      {props.children ?? <p>The messages</p>}
    </Frame>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('the bar names the chat in the only level one heading', () => {
  render(frame());
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Plan the garden');
});

test('the title stands in a bdi', () => {
  render(frame());
  const heading = screen.getByRole('heading', { level: 1 });
  expect(heading.querySelector('bdi')?.textContent).toBe('Plan the garden');
});

test('a new chat is headed New chat', () => {
  render(frame({ title: '', isNewChat: true }));
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('New chat');
});

test('an existing chat whose title is not known yet is headed Chat', () => {
  render(frame({ title: undefined, isNewChat: false }));
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Chat');
});

test('the menu button follows the title', () => {
  render(frame({ menuButton: <button type="button">Menu for this chat</button> }));
  const heading = screen.getByRole('heading', { level: 1 });
  const menuButton = screen.getByRole('button', { name: 'Menu for this chat' });
  expect(heading.nextElementSibling).toBe(menuButton);
  expect(menuButton.nextElementSibling).toBe(screen.getByRole('button', { name: 'New chat' }));
});

test('the title takes no more room than its words, and New chat stays at the right', () => {
  expect(styleRule('.frame-title')).toContain('flex: 0 1 auto;');
  expect(styleRule('.frame-new-chat:last-child')).toContain('margin-left: auto;');
});

test('the glyph button opens the chat list', () => {
  const onOpenChatList = vi.fn();
  render(frame({ onOpenChatList }));
  fireEvent.click(screen.getByRole('button', { name: 'Open the chat list' }));
  expect(onOpenChatList).toHaveBeenCalledTimes(1);
});

test('the New chat button starts a new chat', () => {
  const onNewChat = vi.fn();
  render(frame({ onNewChat }));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(onNewChat).toHaveBeenCalledTimes(1);
});

test('the New chat button is left out while a new chat is open', () => {
  render(frame({ isNewChat: true }));
  expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
});

test('the children are in main, followed by the ledge', () => {
  render(frame());
  const main = screen.getByRole('main');
  expect(main.textContent).toBe('The messages');
  const field = screen.getByRole('textbox', { name: 'Message' });
  expect(main.compareDocumentPosition(field)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});

test('the chat list column comes before the chat', () => {
  render(frame());
  const column = screen.getByRole('navigation', { name: 'Chats' });
  expect(column.compareDocumentPosition(screen.getByRole('main'))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

test('the document is titled after the chat', () => {
  const { rerender } = render(frame());
  expect(document.title).toBe('Plan the garden – Gengar');
  rerender(frame({ title: 'Fix the gate' }));
  expect(document.title).toBe('Fix the gate – Gengar');
});

test('a new chat leaves the document title as the name alone', () => {
  render(frame({ title: 'New chat', isNewChat: true }));
  expect(document.title).toBe('Gengar');
});

test('a chat whose title is not known yet is titled Chat in the document', () => {
  render(frame({ title: undefined }));
  expect(document.title).toBe('Chat – Gengar');
});

test('the document title drops the chat when a new chat is opened', () => {
  const { rerender } = render(frame());
  rerender(frame({ isNewChat: true }));
  expect(document.title).toBe('Gengar');
});

test('the glyph is left to the button that names it', () => {
  render(frame());
  const button = screen.getByRole('button', { name: 'Open the chat list' });
  expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
});

test('one hidden status line holds the announcement', () => {
  const { rerender } = render(frame({ announcement: 'Replying' }));
  const status = screen.getByRole('status');
  expect(status.textContent).toBe('Replying');
  expect(status.className).toBe('visually-hidden');
  rerender(frame({ announcement: 'Reply finished' }));
  expect(screen.getByRole('status').textContent).toBe('Reply finished');
});

test('the first Tab stop skips to the message box without changing the address', () => {
  const { container } = render(frame());
  const link = screen.getByRole('link', { name: 'Skip to the message box' });
  expect(container.querySelector('a[href], button, textarea')).toBe(link);
  const followed = fireEvent.click(link);
  expect(followed).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }));
});

test('the frame follows the visible height for as long as it is shown', () => {
  const viewport = Object.assign(new EventTarget(), { height: 640, offsetTop: 0, scale: 1 });
  vi.stubGlobal('visualViewport', viewport);
  const { unmount } = render(<StrictMode>{frame()}</StrictMode>);
  expect(document.documentElement.style.getPropertyValue('--app-height')).toBe('640px');
  unmount();
  expect(document.documentElement.style.getPropertyValue('--app-height')).toBe('');
});

// At an address of the memories

const allMemories = { view: 'auto' as const };

function memoriesFrame(props: Partial<ComponentProps<typeof Frame>> = {}) {
  return frame({ memories: allMemories, ...props });
}

test('the memories are headed Memories, with Back to chat in the place of New chat', () => {
  render(memoriesFrame());
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Memories');
  const back = screen.getByRole('button', { name: 'Back to chat' });
  expect(back.parentElement?.lastElementChild).toBe(back);
  expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('Back to chat stands also over a new chat, and says that it was pressed', () => {
  const onBackToChat = vi.fn();
  render(memoriesFrame({ isNewChat: true, onBackToChat }));
  fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
  expect(onBackToChat).toHaveBeenCalledTimes(1);
});

test('the document is titled after the memories, and never after the text of one', () => {
  const { rerender } = render(memoriesFrame());
  expect(document.title).toBe('Memories – Gengar');
  rerender(memoriesFrame({ memories: { view: 'list' }, isNewChat: true }));
  expect(document.title).toBe('Memories – Gengar');
  rerender(memoriesFrame({ memories: { memoryId: '7' } }));
  expect(document.title).toBe('Memory – Gengar');
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Memories');
  rerender(frame());
  expect(document.title).toBe('Plan the garden – Gengar');
});

test('the heading takes no focus, also at the memories', () => {
  render(memoriesFrame());
  expect(document.activeElement).toBe(document.body);
  expect(screen.getByRole('heading', { level: 1 }).hasAttribute('tabindex')).toBe(false);
});

test('what scrolls takes the focus on arrival, which stays where it went after that', () => {
  const region = <div className="memories-page" tabIndex={-1} />;
  const { container, rerender } = render(frame());
  screen.getByRole('button', { name: 'New chat' }).focus();
  rerender(memoriesFrame({ children: region }));
  expect(document.activeElement).toBe(container.querySelector('.memories-page'));

  const back = screen.getByRole('button', { name: 'Back to chat' });
  back.focus();
  rerender(memoriesFrame({ children: region, memories: { view: 'list' } }));
  expect(document.activeElement).toBe(back);
});

test('a row that took the focus on arrival keeps it', () => {
  const { container } = render(
    frame({
      page: { name: 'Reminders', heading: 'Reminders and loops' },
      children: (
        <div className="memories-page" tabIndex={-1}>
          <div className="row" ref={(row) => row?.focus()} tabIndex={-1} />
        </div>
      ),
    }),
  );
  expect(document.activeElement).toBe(container.querySelector('.row'));
});

test('at the memories the first Tab stop skips to what scrolls under the bar', () => {
  const region = <div className="memories-page" tabIndex={-1} />;
  const { container } = render(memoriesFrame({ children: region }));
  screen.getByRole('button', { name: 'Back to chat' }).focus();
  expect(screen.queryByRole('link', { name: 'Skip to the message box' })).toBeNull();
  const link = screen.getByRole('link', { name: 'Skip to the memories' });
  expect(container.querySelector('a[href], button')).toBe(link);
  expect(fireEvent.click(link)).toBe(false);
  expect(document.activeElement).toBe(container.querySelector('.memories-page'));
});

test('the second tap of a double tap on Back to chat starts no new chat', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(5_000);
  const onNewChat = vi.fn();
  const { rerender } = render(memoriesFrame({ onNewChat }));
  fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
  rerender(frame({ onNewChat }));
  clock.mockReturnValue(5_399);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(onNewChat).not.toHaveBeenCalled();
  clock.mockReturnValue(5_400);
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(onNewChat).toHaveBeenCalledTimes(1);
});

// jsdom has no layout, so the rules that place the frame are read from the stylesheet.
function styleRule(selector: string): string {
  // The line break in front lets the first rule of the file be found like any other.
  const styles = `\n${readFileSync(join(import.meta.dirname, 'frame.css'), 'utf8')}`;
  const start = styles.indexOf(`\n${selector} {`);
  return styles.slice(start, styles.indexOf('}', start));
}

test('the frame follows the visible area out of the clip of the body', () => {
  const rule = styleRule('.frame');
  expect(rule).toContain('position: fixed;');
  expect(rule).toContain('inset: var(--app-top, 0px) 0 auto;');
  expect(rule).toContain('height: var(--app-height, 100dvh);');
});

test('a long title is cut where its direction starts, at the end of the name', () => {
  const rule = styleRule('.frame-title bdi');
  expect(rule).toContain('display: block;');
  expect(rule).toContain('overflow: hidden;');
  expect(rule).toContain('text-overflow: ellipsis;');
  expect(rule).toContain('white-space: nowrap;');
});

test('the title has the width of the reading column at every text size', () => {
  expect(styleRule('.frame-bar-contents')).toContain(
    'max-width: calc(600px + 2 * var(--space-16));',
  );
});

test('Back to chat stands at the right at every width', () => {
  const styles = readFileSync(join(import.meta.dirname, 'frame.css'), 'utf8');
  expect(styles).toContain('\n.frame-back-to-chat {\n  margin-left: auto;\n}');
  const wideRules = styles.slice(styles.indexOf('@media (min-width: 56.25em)'));
  expect(wideRules).toContain('.frame-new-chat {\n    display: none;');
  expect(wideRules).not.toContain('.frame-back-to-chat');
});

test('a title of the page itself breaks between its words, and is never cut', () => {
  expect(styleRule('.frame-bar-contents[data-title="whole"]')).toContain('flex-wrap: wrap;');
  expect(styleRule('.frame-bar-contents[data-title="whole"]')).toContain('row-gap: 0;');
  const title = styleRule('.frame-bar-contents[data-title="whole"] .frame-title');
  expect(title).toContain('flex: 1 1 0;');
  // Until its longest word fits no more, Back to chat stands beside it.
  expect(title).toContain('min-width: min-content;');
  const words = styleRule('.frame-bar-contents[data-title="whole"] .frame-title bdi');
  expect(words).toContain('white-space: normal;');
});

test.each<[string, Partial<ComponentProps<typeof Frame>>, string]>([
  ['the memories', { memories: { view: 'auto' } }, 'whole'],
  ['the reminders', { page: { name: 'Reminders', heading: 'Reminders and loops' } }, 'whole'],
  ['a chat', { title: 'Repot the fern' }, 'cut'],
  ['a run', { page: { name: 'Run', heading: 'Disk', isNamedByOwner: true } }, 'cut'],
])('the title of %s', (_, props, title) => {
  render(frame(props));
  const contents = document.querySelector<HTMLElement>('.frame-bar-contents');
  expect(contents?.dataset.title).toBe(title);
});

test('the focus goes to the page in sight, and not to one that is kept unseen before it', () => {
  render(
    frame({
      page: { name: 'Loop', heading: 'Reminders and loops' },
      children: (
        <>
          <section className="memories-page" aria-label="Kept" tabIndex={-1} hidden />
          <section className="memories-page" aria-label="Loop" tabIndex={-1} />
        </>
      ),
    }),
  );
  expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Loop' }));
});

test('a page of its own name in the place of the chat has its title, link and heading', () => {
  render(
    frame({
      page: { name: 'Loop', heading: 'Reminders and loops' },
      children: <section className="memories-page" aria-label="Loop" tabIndex={-1} />,
    }),
  );
  const scrolled = screen.getByRole('region', { name: 'Loop' });
  expect(document.title).toBe('Loop – Gengar');
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Reminders and loops');
  expect(document.activeElement).toBe(scrolled);
  screen.getByRole('button', { name: 'Back to chat' }).focus();
  fireEvent.click(screen.getByRole('link', { name: 'Skip to the loop' }));
  expect(document.activeElement).toBe(scrolled);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull();
});

test('a page over the chat can lead back to another place than the chat', () => {
  const backButton = <button type="button">Back to loop</button>;
  render(
    frame({ page: { name: 'Run', heading: 'Free disk space', isNamedByOwner: true, backButton } }),
  );
  expect(document.title).toBe('Run – Gengar');
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Free disk space');
  // It is the owner's own name, which a browser that translates the page leaves as it is.
  expect(document.querySelector('h1 bdi')?.getAttribute('translate')).toBe('no');
  expect(screen.getByRole('button', { name: 'Back to loop' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Back to chat' })).toBeNull();
});
