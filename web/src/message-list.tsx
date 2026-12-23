import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './message-list.css';

// Closer to the end than this counts as being at it.
const AT_END_PIXELS = 64;

// What the list remembers about the chat on screen between renders.
type Position = {
  chatKey: string;
  sentCount: number;
  isOpened: boolean;
  isFollowing: boolean;
  lastScrollTop: number;
};

function unopened(chatKey: string, sentCount: number): Position {
  return { chatKey, sentCount, isOpened: false, isFollowing: false, lastScrollTop: 0 };
}

function pixelsBelow(list: HTMLElement) {
  return list.scrollHeight - list.scrollTop - list.clientHeight;
}

function scrollList(list: HTMLElement, position: Position, top: number) {
  list.scrollTop = top;
  position.lastScrollTop = list.scrollTop;
}

function goToEnd(list: HTMLElement, position: Position) {
  position.isFollowing = true;
  scrollList(list, position, list.scrollHeight);
}

// The list only ever scrolls itself down, so a move up away from the end is the owner's. New text
// moves nothing, so it is not mistaken for one.
function noteScroll(list: HTMLElement, position: Position) {
  const below = pixelsBelow(list);
  const movedDown = list.scrollTop > position.lastScrollTop;
  const movedUp = list.scrollTop < position.lastScrollTop;
  position.lastScrollTop = list.scrollTop;
  // Zoom leaves fractions of a pixel.
  if (below <= 1) {
    position.isFollowing = true;
  } else if (movedUp) {
    position.isFollowing = false;
  } else if (movedDown && below <= AT_END_PIXELS) {
    position.isFollowing = true;
  }
}

// The owner's last message goes to the top; the browser stops at the end when less follows.
function openAtLastSent(list: HTMLElement, position: Position) {
  const sent = list.querySelectorAll<HTMLElement>('[data-role="user"]');
  const last = sent[sent.length - 1];
  if (!last) return;
  position.isOpened = true;
  scrollList(list, position, last.offsetTop);
  position.isFollowing = pixelsBelow(list) <= AT_END_PIXELS;
}

function isAwayFromEnd(list: HTMLElement, position: Position) {
  return !position.isFollowing && pixelsBelow(list) > AT_END_PIXELS;
}

type MessageListProps = { chatKey: string; sentCount: number; children: ReactNode };

// The one scrolling box of the chat.
export function MessageList({ chatKey, sentCount, children }: MessageListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const contentsRef = useRef<HTMLDivElement>(null);
  const positionRef = useRef(unopened(chatKey, sentCount));
  const [isAway, setIsAway] = useState(false);

  // After every render and before the browser paints, as the messages may just have arrived.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (positionRef.current.chatKey !== chatKey) {
      positionRef.current = unopened(chatKey, sentCount);
    }
    const position = positionRef.current;
    if (sentCount > position.sentCount) {
      position.isOpened = true;
      goToEnd(list, position);
    } else if (!position.isOpened) {
      openAtLastSent(list, position);
    }
    position.sentCount = sentCount;
    setIsAway(isAwayFromEnd(list, position));
  });

  // Text that arrives changes the height of the contents; the keyboard changes that of the view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each chat has new contents to watch
  useEffect(() => {
    const list = listRef.current;
    const contents = contentsRef.current;
    if (!list || !contents) return;
    const observer = new ResizeObserver(() => {
      const position = positionRef.current;
      // The owner may have scrolled up and the event of it not yet arrived.
      noteScroll(list, position);
      if (position.isFollowing) goToEnd(list, position);
      setIsAway(isAwayFromEnd(list, position));
    });
    observer.observe(list);
    observer.observe(contents);
    return () => observer.disconnect();
  }, [chatKey]);

  function handleScroll() {
    const list = listRef.current;
    if (!list) return;
    noteScroll(list, positionRef.current);
    setIsAway(isAwayFromEnd(list, positionRef.current));
  }

  function goToLatest() {
    const list = listRef.current;
    if (!list) return;
    // The button hides on this press and would take the focus with it.
    list.focus();
    goToEnd(list, positionRef.current);
    setIsAway(false);
  }

  return (
    <div className="message-list-area">
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls */}
      <div
        ref={listRef}
        className="message-list"
        role="group"
        aria-label="Messages"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard scrolls the list
        tabIndex={0}
        onScroll={handleScroll}
      >
        {/* Keyed by the chat, so that another chat's contents fade in. */}
        <div key={chatKey} ref={contentsRef} className="message-list-contents">
          {children}
        </div>
      </div>
      <button
        type="button"
        className="quiet-button message-list-latest"
        data-shown={isAway}
        onClick={goToLatest}
      >
        Go to latest
      </button>
    </div>
  );
}
