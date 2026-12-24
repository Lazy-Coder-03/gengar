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
// A scroll this soon after the page changed is the page's, not the owner's.
const PAGE_SCROLLS_WITHIN_MILLISECONDS = 100;
// The browser rounds places to fractions of a pixel.
const MOVED_AT_LEAST_PIXELS = 1;

// Where the owner sees the button. The on-screen keyboard and a zoom move the visible part.
function placeOnScreen(button: HTMLElement) {
  const { top, left } = button.getBoundingClientRect();
  const viewport = window.visualViewport;
  return { top: top - (viewport?.offsetTop ?? 0), left: left - (viewport?.offsetLeft ?? 0) };
}

// Calls `look` whenever the button may have moved. Returns the function that stops it.
function followMoves(button: HTMLElement, look: (isOwnersScroll: boolean) => void): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  let pageChangedAt = Number.NEGATIVE_INFINITY;

  function handlePageChange() {
    pageChangedAt = performance.now();
    look(false);
  }

  function handleScroll() {
    look(performance.now() - pageChangedAt > PAGE_SCROLLS_WITHIN_MILLISECONDS);
  }

  // A scroll does not bubble.
  document.addEventListener('scroll', handleScroll, { capture: true, signal });
  // A button such as "Go to latest" scrolls the list without a change of any size.
  document.addEventListener(
    'click',
    () => {
      pageChangedAt = performance.now();
    },
    { capture: true, signal },
  );

  // The page moves along with the visible part in a listener of its own. By the next frame it has.
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', () => requestAnimationFrame(handlePageChange), { signal });
  viewport?.addEventListener('scroll', () => requestAnimationFrame(handleScroll), { signal });

  const list = button.closest('.message-list');
  const contents = list?.querySelector('.message-list-contents');
  if (!list || !contents) return () => listening.abort();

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

  return () => {
    listening.abort();
    sizes.disconnect();
    messages.disconnect();
  };
}

// For a button that a mistaken tap must not press. A press counts only when the button could be
// pressed and stood still for 800 ms before the press began.
export function useCountedPress(canPress: boolean, onPress: () => void) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [isReady, setIsReady] = useState(false);
  const [restarts, setRestarts] = useState(0);
  // The state reaches a handler only with the next render, so the handlers go by this.
  const isReadyNow = useRef(false);
  const place = useRef({ top: 0, left: 0 });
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

  // Remembers where the button stands, and says whether that is another place than before.
  function hasMoved() {
    if (!buttonRef.current) return false;
    const now = placeOnScreen(buttonRef.current);
    const down = Math.abs(now.top - place.current.top);
    const across = Math.abs(now.left - place.current.left);
    if (down < MOVED_AT_LEAST_PIXELS && across < MOVED_AT_LEAST_PIXELS) return false;
    place.current = now;
    return true;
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

  const look = useEffectEvent((isOwnersScroll: boolean) => {
    // Without `flushSync` the browser would paint the button once in its new place as ready.
    if (hasMoved() && !isOwnersScroll) flushSync(restartWait);
  });

  const beginPointerPress = useEffectEvent((event: PointerEvent) => {
    look(false);
    // VoiceOver on an iPhone names the wrong element here. Its events have no size.
    const isFromScreenReader = event.width === 0 && event.height === 0;
    const isOnButton = isFromScreenReader || event.target === buttonRef.current;
    pointerPress.current = isOnButton && isReadyNow.current ? 'may count' : 'spoiled';
  });

  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (!button) return;
    place.current = placeOnScreen(button);
    const stopFollowing = followMoves(button, (isOwnersScroll) => look(isOwnersScroll));

    const listening = new AbortController();
    const { signal } = listening;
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

    return () => {
      stopFollowing();
      listening.abort();
    };
  }, []);

  function press() {
    // The page may have moved the button without an event yet.
    if (hasMoved()) {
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
    if (!event.repeat) press();
  }

  return { buttonRef, isReady: canPress && isReady, handleClick, handleKeyDown };
}
