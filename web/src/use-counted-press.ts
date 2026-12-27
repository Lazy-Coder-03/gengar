import {
  type KeyboardEvent,
  type MouseEvent,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';

const WAIT_MILLISECONDS = 800;
// A scroll this soon after the frame of a change is the page's, not the owner's.
const PAGE_SCROLLS_WITHIN_MILLISECONDS = 100;
// The browser rounds places to fractions of a pixel.
const MOVED_AT_LEAST_PIXELS = 1;

// `top` and `left` are where the owner sees the button: the on-screen keyboard and a zoom move the
// visible part. A scroll changes them, but not `topInContents`.
function placeOf(button: HTMLElement) {
  const { top, left } = button.getBoundingClientRect();
  const contents = button.closest('.message-list-contents')?.getBoundingClientRect();
  const viewport = window.visualViewport;
  return {
    top: top - (viewport?.offsetTop ?? 0),
    left: left - (viewport?.offsetLeft ?? 0),
    topInContents: top - (contents?.top ?? 0),
  };
}

function isApart(one: number, other: number) {
  return Math.abs(one - other) >= MOVED_AT_LEAST_PIXELS;
}

// More than half of the button is above or below what the list shows.
function isOutOfSight(button: HTMLElement) {
  const list = button.closest('.message-list')?.getBoundingClientRect();
  if (!list) return false;
  const { top, bottom } = button.getBoundingClientRect();
  const middle = (top + bottom) / 2;
  return middle < list.top || middle > list.bottom;
}

const BRINGS_INTO_VIEW = 'gengar-brings-into-view';
export const BROUGHT_INTO_VIEW = 'gengar-brought-into-view';

// Shows an element that has just come. Decision buttons that this moves wait again: without the
// first event they would take it for a scroll of the owner. The second one tells the list the same.
export function bringIntoView(element: HTMLElement | null) {
  if (!element) return;
  document.dispatchEvent(new Event(BRINGS_INTO_VIEW));
  element.scrollIntoView({ block: 'nearest' });
  document.dispatchEvent(new Event(BROUGHT_INTO_VIEW));
}

// Calls `restartIfMoved` whenever the button may have moved, until the signal.
function followMoves(
  button: HTMLElement,
  signal: AbortSignal,
  restartIfMoved: (isOwnersScroll: boolean) => void,
) {
  let pageChangedAt = Number.NEGATIVE_INFINITY;

  // The scroll that a change causes comes with the next frame, however late that is, so the time
  // runs from there.
  function notePageChange() {
    pageChangedAt = Number.POSITIVE_INFINITY;
    requestAnimationFrame(() => {
      pageChangedAt = performance.now();
    });
  }

  function handlePageChange() {
    notePageChange();
    restartIfMoved(false);
  }

  function handleScroll() {
    const isOwnersScroll = performance.now() - pageChangedAt > PAGE_SCROLLS_WITHIN_MILLISECONDS;
    restartIfMoved(isOwnersScroll);
  }

  // A scroll does not bubble.
  document.addEventListener('scroll', handleScroll, { capture: true, signal });
  // A button such as "Go to latest" scrolls the list without a change of any size.
  document.addEventListener('click', notePageChange, { capture: true, signal });
  document.addEventListener(BRINGS_INTO_VIEW, notePageChange, { signal });
  // What slides in changes no size and scrolls nothing, so only the end of its movement tells.
  document.addEventListener('animationend', () => restartIfMoved(false), { signal });
  document.addEventListener('transitionend', () => restartIfMoved(false), { signal });

  // The page moves along with the visible part in a listener of its own. By the next frame it has.
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', () => requestAnimationFrame(handlePageChange), { signal });
  viewport?.addEventListener('scroll', () => requestAnimationFrame(handleScroll), { signal });

  const list = button.closest('.message-list');
  const contents = list?.querySelector('.message-list-contents');
  if (!list || !contents) return;

  const sizes = new ResizeObserver(handlePageChange);
  // The contents of a short chat are as high as the list and keep that size while text grows in
  // them, so each message is watched too.
  const watchMessages = () => {
    for (const message of contents.children) sizes.observe(message);
  };
  sizes.observe(list);
  sizes.observe(contents);
  watchMessages();
  const messages = new MutationObserver(() => {
    watchMessages();
    handlePageChange();
  });
  messages.observe(contents, { childList: true });

  signal.addEventListener('abort', () => {
    sizes.disconnect();
    messages.disconnect();
  });
}

function isUnder(button: HTMLElement, cover: HTMLElement) {
  const below = button.getBoundingClientRect();
  const above = cover.getBoundingClientRect();
  const sharesRows = below.top < above.bottom && below.bottom > above.top;
  const sharesColumns = below.left < above.right && below.right > above.left;
  return sharesRows && sharesColumns;
}

// Calls `restart` when "Go to latest" no longer lies over the button, until the signal. It floats over
// the last messages, unless the strip for waiting commands holds it.
function followGoToLatest(button: HTMLElement, signal: AbortSignal, restart: () => void) {
  const latest = button
    .closest('.message-list-area')
    ?.querySelector<HTMLElement>('.message-list-latest');
  if (!latest) return;

  const handleGone = () => {
    if (latest.dataset.shown === 'false' && isUnder(button, latest)) restart();
  };

  const observer = new MutationObserver(handleGone);
  observer.observe(latest, { attributeFilter: ['data-shown'] });
  // It takes every tap until it has faded out, and the owner can scroll a button under it meanwhile.
  latest.addEventListener('transitionend', handleGone, { signal });
  signal.addEventListener('abort', () => observer.disconnect());
}

// For a button that a mistaken tap must not press. A press counts only when the button could be
// pressed and stood still in sight for 800 ms before the press began.
export function useCountedPress(canPress: boolean, onPress: () => void) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [isReady, setIsReady] = useState(false);
  const [restarts, setRestarts] = useState(0);
  // The state reaches a handler only with the next render, so the handlers go by this.
  const isReadyNow = useRef(false);
  const place = useRef({ top: 0, left: 0, topInContents: 0 });
  // The press of a finger or mouse whose click is still to come.
  const pointerPress = useRef<'may count' | 'spoiled'>(undefined);

  function endReadiness() {
    isReadyNow.current = false;
    if (pointerPress.current) pointerPress.current = 'spoiled';
    setIsReady(false);
  }

  function restartWait() {
    endReadiness();
    setRestarts((count) => count + 1);
  }

  // Remembers where the button stands, and says whether anything but the owner's scroll moved it.
  function updatePlaceAndCheckMove(isOwnersScroll: boolean) {
    if (!buttonRef.current) return false;
    const before = place.current;
    const now = placeOf(buttonRef.current);
    // Text above can grow in the very frame of the owner's scroll.
    const movedInContents = isApart(now.topInContents, before.topInContents);
    const movedOnScreen = isApart(now.top, before.top) || isApart(now.left, before.left);
    if (!movedInContents && !movedOnScreen) return false;
    place.current = now;
    return movedInContents || !isOwnersScroll;
  }

  // Before the browser paints, so no press on the new button gets in first.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each restart begins a new wait
  useLayoutEffect(() => {
    if (!canPress) return;
    const timer = setTimeout(() => {
      isReadyNow.current = true;
      setIsReady(true);
    }, WAIT_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      endReadiness();
    };
  }, [canPress, restarts]);

  // Without `flushSync` the browser would paint the button once more as ready.
  const restartBeforePaint = useEffectEvent(() => flushSync(restartWait));

  const restartIfMoved = useEffectEvent((isOwnersScroll: boolean) => {
    if (updatePlaceAndCheckMove(isOwnersScroll)) restartBeforePaint();
  });

  const beginPointerPress = useEffectEvent((event: PointerEvent) => {
    restartIfMoved(false);
    // VoiceOver on an iPhone names the wrong element here. Its events have no size.
    const isFromScreenReader = event.width === 0 && event.height === 0;
    const isOnButton = isFromScreenReader || event.target === buttonRef.current;
    pointerPress.current = isOnButton && isReadyNow.current ? 'may count' : 'spoiled';
  });

  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!button) return;
    place.current = placeOf(button);
    const listening = new AbortController();
    const { signal } = listening;
    followMoves(button, signal, (isOwnersScroll) => restartIfMoved(isOwnersScroll));

    // What hid the page or lay over the button is gone, and a tap meant for it can still come. A
    // small window over the page leaves it visible, so the focus counts too.
    const handleUncovered = () => restartBeforePaint();
    document.addEventListener('visibilitychange', handleUncovered, { signal });
    window.addEventListener('focus', handleUncovered, { signal });
    // The `close` of a dialog does not bubble.
    document.addEventListener('close', handleUncovered, { capture: true, signal });
    followGoToLatest(button, signal, handleUncovered);

    const forgetPointerPress = () => {
      pointerPress.current = undefined;
    };
    document.addEventListener('pointerdown', (event) => beginPointerPress(event), {
      capture: true,
      signal,
    });
    document.addEventListener(
      'pointerup',
      () => {
        // It began before the button was there.
        pointerPress.current ??= 'spoiled';
      },
      { capture: true, signal },
    );
    document.addEventListener('pointercancel', forgetPointerPress, { capture: true, signal });
    // Not while capturing: the button's own handler goes first.
    document.addEventListener('click', forgetPointerPress, { signal });
    // Firefox makes a click of a Space that comes up, also when its keydown was prevented.
    button.addEventListener(
      'keyup',
      (event) => {
        if (event.key === ' ') event.preventDefault();
      },
      { signal },
    );

    return () => listening.abort();
  }, []);

  function press() {
    // The page may have moved the button without an event yet.
    if (updatePlaceAndCheckMove(false)) {
      restartWait();
      return;
    }
    if (!isReadyNow.current) return;
    // The second tap of a double tap comes before the page has drawn what the first one did.
    restartWait();
    onPress();
  }

  function handleClick(event: MouseEvent) {
    // A click without a pointer, such as a screen reader's, has the detail 0.
    if (event.detail > 0 && pointerPress.current === 'spoiled') return;
    press();
  }

  // A held Enter clicks a button again and again, and a Space clicks when it comes up, maybe long
  // after it went down. So a key counts as it goes down, and makes no click.
  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (event.repeat) return;
    const button = buttonRef.current;
    // The focus stays on a button that was scrolled away, where Space is meant to turn the page.
    if (button && isOutOfSight(button)) {
      // The other button of the card comes into view with it, and waits again as well.
      bringIntoView(button);
      restartWait();
      return;
    }
    press();
  }

  return { buttonRef, isReady, handleClick, handleKeyDown };
}
