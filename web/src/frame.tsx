import { type MouseEvent, type ReactNode, useEffect, useRef } from 'react';
import { followVisibleHeight } from './app-height.ts';
import './frame.css';

type FrameProps = {
  title?: string;
  isNewChat: boolean;
  announcement: string;
  menuButton?: ReactNode;
  chatListColumn: ReactNode;
  ledge: ReactNode;
  onOpenChatList(): void;
  onNewChat(): void;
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
  const { title, isNewChat, announcement, chatListColumn, ledge, children } = props;
  const ledgeRef = useRef<HTMLDivElement>(null);

  useEffect(() => followVisibleHeight(), []);

  let heading = title;
  if (!heading) heading = isNewChat ? 'New chat' : 'Chat';

  useEffect(() => {
    if (isNewChat) {
      document.title = 'Gengar';
      return;
    }
    document.title = `${heading} – Gengar`;
  }, [heading, isNewChat]);

  function focusMessageBox(event: MouseEvent) {
    // Following the link would change the address, and only a change of chat does that.
    event.preventDefault();
    ledgeRef.current?.querySelector('textarea')?.focus();
  }

  return (
    <div className="frame">
      {/* biome-ignore lint/a11y/useValidAnchor: a skip link is a link, though the focus is set here */}
      <a className="frame-skip" href="#message-box" onClick={focusMessageBox}>
        Skip to the message box
      </a>
      <div className="frame-column">{chatListColumn}</div>
      <div className="frame-pane">
        <header className="frame-bar">
          <div className="frame-bar-contents">
            <button
              type="button"
              className="frame-open-chat-list"
              aria-label="Open the chat list"
              onClick={props.onOpenChatList}
            >
              <ChatListGlyph />
            </button>
            <h1 className="frame-title">
              <bdi>{heading}</bdi>
            </h1>
            {props.menuButton}
            {!isNewChat && (
              <button type="button" className="frame-new-chat" onClick={props.onNewChat}>
                New chat
              </button>
            )}
          </div>
        </header>
        <main className="frame-main">{children}</main>
        <div ref={ledgeRef}>{ledge}</div>
      </div>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </div>
  );
}
