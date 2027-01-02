import { type MouseEvent, type ReactNode, useEffect, useRef } from 'react';
import { followVisibleHeight } from './app-height.ts';
import type { MemoriesPlace } from './chat-address.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import './frame.css';

type FrameProps = {
  title?: string;
  isNewChat: boolean;
  // Given at an address of the memories, which stand in the place of the chat, without its ledge.
  memories?: MemoriesPlace;
  // Any other page in the place of the chat. The browser's title and the skip link say its name, so
  // no text of the owner belongs there.
  page?: {
    name: string;
    heading: string;
    isNamedByOwner?: boolean; // the heading, which is then cut where it does not fit
    backButton?: ReactNode; // in the place of Back to chat
  };
  announcement: string;
  menuButton?: ReactNode;
  chatListColumn: ReactNode;
  ledge: ReactNode;
  onOpenChatList(): void;
  onNewChat(): void;
  onBackToChat(): void;
  children: ReactNode;
};

function ChatListGlyph() {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    >
      <path d="M3 5h14M3 10h14M3 15h9" />
    </svg>
  );
}

/** What scrolls under the bar on the pages that stand in the place of the chat. */
function scrolledPageIn(main: HTMLElement | null) {
  // One that is kept for a form that was laid aside can stand unseen beside it.
  return main?.querySelector<HTMLElement>('.memories-page:not([hidden]), .message-list');
}

export function Frame(props: FrameProps) {
  const { title, isNewChat, memories, page, announcement, chatListColumn, ledge, children } = props;
  // Of the page that stands in the place of the chat.
  const pageName = memories ? 'Memories' : page?.name;
  // The names of chats and loops are the owner's and can be long. Any other title is the page's own.
  const isOwnTitle = pageName !== undefined && !page?.isNamedByOwner;
  const mainRef = useRef<HTMLElement>(null);
  const ledgeRef = useRef<HTMLDivElement>(null);
  const wentBackAt = useRef(Number.NEGATIVE_INFINITY);

  useEffect(() => followVisibleHeight(), []);

  let heading = page?.heading ?? pageName ?? title;
  if (!heading) heading = isNewChat ? 'New chat' : 'Chat';

  let documentTitle = isNewChat ? 'Gengar' : `${heading} – Gengar`;
  // The text of a memory or a reminder never goes into the browser's history.
  if (pageName) documentTitle = `${pageName} – Gengar`;
  if (memories && 'memoryId' in memories) documentTitle = 'Memory – Gengar';
  useEffect(() => {
    document.title = documentTitle;
  }, [documentTitle]);

  // On arrival alone: from one view of the memories to another the focus stays where it is. On what
  // scrolls, so that the page keys work at once. Without the ring, which the browser would also draw
  // after a tap or a reload.
  useEffect(() => {
    if (!pageName) return;
    const scrolled = scrolledPageIn(mainRef.current);
    // The reminders give it to the row that the address names.
    if (!scrolled?.contains(document.activeElement)) scrolled?.focus({ focusVisible: false });
  }, [pageName]);

  function focusMessageBox(event: MouseEvent) {
    // Following the link would change the address, and only a change of chat does that.
    event.preventDefault();
    ledgeRef.current?.querySelector('textarea')?.focus();
  }

  function focusPage(event: MouseEvent) {
    event.preventDefault();
    scrolledPageIn(mainRef.current)?.focus();
  }

  function pressBackToChat() {
    wentBackAt.current = performance.now();
    props.onBackToChat();
  }

  function pressNewChat() {
    // It stands where Back to chat was.
    if (!isPressTooSoonAfter(wentBackAt.current)) props.onNewChat();
  }

  return (
    <div className="frame">
      {pageName ? (
        <a className="frame-skip" href={`#${pageName.toLowerCase()}`} onClick={focusPage}>
          Skip to the {pageName.toLowerCase()}
        </a>
      ) : (
        // biome-ignore lint/a11y/useValidAnchor: a skip link is a link, though the focus is set here
        <a className="frame-skip" href="#message-box" onClick={focusMessageBox}>
          Skip to the message box
        </a>
      )}
      <div className="frame-column">{chatListColumn}</div>
      <div className="frame-pane">
        <header className="frame-bar">
          <div className="frame-bar-contents" data-title={isOwnTitle ? 'whole' : 'cut'}>
            <button
              type="button"
              className="frame-open-chat-list"
              aria-label="Open the chat list"
              onClick={props.onOpenChatList}
            >
              <ChatListGlyph />
            </button>
            <h1 className="frame-title">
              {/* A browser must not translate what the owner named. */}
              <bdi translate={page?.isNamedByOwner ? 'no' : undefined}>{heading}</bdi>
            </h1>
            {!pageName && props.menuButton}
            {!pageName && !isNewChat && (
              <button type="button" className="frame-new-chat" onClick={pressNewChat}>
                New chat
              </button>
            )}
            {pageName &&
              (page?.backButton ?? (
                <button type="button" className="frame-back-to-chat" onClick={pressBackToChat}>
                  Back to chat
                </button>
              ))}
          </div>
        </header>
        <main ref={mainRef} className="frame-main">
          {children}
        </main>
        {!pageName && <div ref={ledgeRef}>{ledge}</div>}
      </div>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </div>
  );
}
