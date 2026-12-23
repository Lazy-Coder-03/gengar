import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import './message-list.css';

// Closer to the end than this counts as being at it.
const AT_END_PIXELS = 64;

// What the list remembers about the chat on screen between renders.
type Position = {
  chatKey: string;
  sentCount: number;
  isOpened: boolean;
  isFollowing: boolean;
  // Where the list was when last read or set, and how far down it could go then.
  lastScrollTop: number;
  lastEnd: number;
  // The heights when the list was opened, or last seen to change its size.
  seenContentsHeight: number;
  seenViewHeight: number;
  // The sent messages of the last render, and whether the one just sent is still to appear.
  sentShown: number;
  isAwaitingSent: boolean;
};

function unopened(chatKey: string, sentCount: number): Position {
  return {
    chatKey,
    sentCount,
    isOpened: false,
    isFollowing: false,
    lastScrollTop: 0,
    lastEnd: 0,
    seenContentsHeight: 0,
    seenViewHeight: 0,
    sentShown: 0,
    isAwaitingSent: false,
  };
}

function pixelsBelow(list: HTMLElement) {
  return list.scrollHeight - list.scrollTop - list.clientHeight;
}

// Safari reports a place above the top while the list bounces there.
function placeOf(list: HTMLElement) {
  return Math.max(list.scrollTop, 0);
}

function rememberPlace(list: HTMLElement, position: Position) {
  position.lastScrollTop = placeOf(list);
  position.lastEnd = list.scrollHeight - list.clientHeight;
}

function rememberSize(list: HTMLElement, position: Position) {
  position.seenContentsHeight = list.scrollHeight;
  position.seenViewHeight = list.clientHeight;
}

function hasNewSize(list: HTMLElement, position: Position) {
  if (list.scrollHeight !== position.seenContentsHeight) return true;
  return list.clientHeight !== position.seenViewHeight;
}

function scrollList(list: HTMLElement, position: Position, top: number) {
  list.scrollTop = top;
  rememberPlace(list, position);
}

function goToEnd(list: HTMLElement, position: Position) {
  position.isFollowing = true;
  scrollList(list, position, list.scrollHeight);
}

// Reads what the owner did since the last look. The list only scrolls itself down, and the browser
// moves it up only as far as the end, so any other move up is the owner's.
function noteScroll(list: HTMLElement, position: Position) {
  const top = placeOf(list);
  // A bounce past the end, or contents that shrank, leave the old position beyond the old or new end.
  const previousTop = Math.min(position.lastScrollTop, position.lastEnd);
  const below = pixelsBelow(list);
  // The end as it is, or as it was before text arrived that the owner had not seen.
  const reachedEnd = below <= AT_END_PIXELS || position.lastEnd - top <= AT_END_PIXELS;
  // Zoom leaves fractions of a pixel.
  if (below <= 1) {
    position.isFollowing = true;
  } else if (top < previousTop) {
    position.isFollowing = false;
  } else if (top > previousTop && reachedEnd) {
    position.isFollowing = true;
  }
  rememberPlace(list, position);
}

function sentMessages(list: HTMLElement) {
  return list.querySelectorAll<HTMLElement>('[data-role="user"]');
}

// The owner's last message goes to the top; the browser stops at the end when less follows.
function openAtLastSent(list: HTMLElement, position: Position) {
  const sent = sentMessages(list);
  const last = sent[sent.length - 1];
  if (!last) return;
  position.isOpened = true;
  scrollList(list, position, last.offsetTop);
  rememberSize(list, position);
  position.isFollowing = pixelsBelow(list) <= AT_END_PIXELS;
}

// The message just sent gets its mark, which makes it rise into place, once it is in the list.
function markArrival(list: HTMLElement, position: Position) {
  const sent = sentMessages(list);
  const last = sent[sent.length - 1];
  if (position.isAwaitingSent && last && sent.length > position.sentShown) {
    last.dataset.arrived = 'true';
    position.isAwaitingSent = false;
  }
  position.sentShown = sent.length;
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
      position.isAwaitingSent = true;
      goToEnd(list, position);
    } else if (position.isOpened) {
      // Before later text grows the contents, a move the browser made is noted.
      noteScroll(list, position);
    } else {
      openAtLastSent(list, position);
    }
    markArrival(list, position);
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
      // The first call comes with nothing changed, and must not move a list just opened.
      if (position.isFollowing && hasNewSize(list, position)) goToEnd(list, position);
      rememberSize(list, position);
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

  function goToLatest(event: MouseEvent) {
    const list = listRef.current;
    if (!list) return;
    // The button hides on this press and would take the focus with it. A tap on an iPhone leaves the
    // focus in the message box, where it keeps the keyboard open.
    if (document.activeElement === event.currentTarget) list.focus();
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
