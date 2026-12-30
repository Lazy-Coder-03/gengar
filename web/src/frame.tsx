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

export function Frame(props: FrameProps) {
  const { title, isNewChat, memories, announcement, chatListColumn, ledge, children } = props;
  const isAtMemories = memories !== undefined;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const ledgeRef = useRef<HTMLDivElement>(null);
  const wentBackAt = useRef(Number.NEGATIVE_INFINITY);

  useEffect(() => followVisibleHeight(), []);

  let heading = title;
  if (!heading) heading = isNewChat ? 'New chat' : 'Chat';

  if (isAtMemories) heading = 'Memories';

  let documentTitle = isNewChat ? 'Gengar' : `${heading} – Gengar`;
  // The text of a memory never goes into the browser's history.
  if (memories) documentTitle = `${'memoryId' in memories ? 'Memory' : 'Memories'} – Gengar`;
  useEffect(() => {
    document.title = documentTitle;
  }, [documentTitle]);

  // On arrival alone: from one view of the memories to another the focus stays where it is. Without
  // the ring, which the browser would also draw after a tap or a reload.
  useEffect(() => {
    if (isAtMemories) headingRef.current?.focus({ focusVisible: false });
  }, [isAtMemories]);

  function focusMessageBox(event: MouseEvent) {
    // Following the link would change the address, and only a change of chat does that.
    event.preventDefault();
    ledgeRef.current?.querySelector('textarea')?.focus();
  }

  function focusHeading(event: MouseEvent) {
    event.preventDefault();
    headingRef.current?.focus();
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
      {isAtMemories ? (
        // biome-ignore lint/a11y/useValidAnchor: a skip link is a link, though the focus is set here
        <a className="frame-skip" href="#memories" onClick={focusHeading}>
          Skip to the memories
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
          <div className="frame-bar-contents" data-shows={isAtMemories ? 'memories' : 'chat'}>
            <button
              type="button"
              className="frame-open-chat-list"
              aria-label="Open the chat list"
              onClick={props.onOpenChatList}
            >
              <ChatListGlyph />
            </button>
            {/* With a key of its own, so that the heading of a chat does not keep the focus. */}
            <h1
              key={isAtMemories ? 'memories' : 'chat'}
              ref={headingRef}
              className="frame-title"
              tabIndex={isAtMemories ? -1 : undefined}
            >
              <bdi>{heading}</bdi>
            </h1>
            {!isAtMemories && props.menuButton}
            {!isAtMemories && !isNewChat && (
              <button type="button" className="frame-new-chat" onClick={pressNewChat}>
                New chat
              </button>
            )}
            {isAtMemories && (
              <button type="button" className="frame-back-to-chat" onClick={pressBackToChat}>
                Back to chat
              </button>
            )}
          </div>
        </header>
        <main className="frame-main">{children}</main>
        {!isAtMemories && <div ref={ledgeRef}>{ledge}</div>}
      </div>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </div>
  );
}
