import {
  type MouseEvent,
  type MouseEventHandler,
  useCallback,
  useLayoutEffect,
  useRef,
} from 'react';
import { focusMessageList } from './archived-notice.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import './waiting-strip.css';

function showsRing(button: HTMLElement) {
  return button.matches(':focus-visible');
}

type WaitingStripProps = {
  // A command waits for a decision.
  isShown: boolean;
  // The list is away from its end, so "Go to latest" shows.
  isAway: boolean;
  onShowWaiting(): void;
  onGoToLatest: MouseEventHandler;
};

/**
 * The row above the message box while a command waits. "Go to latest" is one element with it and
 * without: the decision buttons watch it, and it keeps its focus when it changes place.
 */
export function WaitingStrip(props: WaitingStripProps) {
  const { isShown, isAway, onShowWaiting, onGoToLatest } = props;
  const cameAt = useRef(Number.NEGATIVE_INFINITY);
  const latestRef = useRef<HTMLButtonElement>(null);
  const focusThatWent = useRef<{ showedRing: boolean }>(undefined);

  // React runs what this returns while the button is still in the page.
  const keepFocusThatGoes = useCallback((button: HTMLButtonElement) => {
    return () => {
      if (document.activeElement !== button) return;
      focusThatWent.current = { showedRing: showsRing(button) };
    };
  }, []);

  useLayoutEffect(() => {
    if (isShown) {
      cameAt.current = performance.now();
      return;
    }
    if (focusThatWent.current) focusMessageList(focusThatWent.current.showedRing);
    focusThatWent.current = undefined;
  }, [isShown]);

  useLayoutEffect(() => {
    const latest = latestRef.current;
    if (isAway || !latest || document.activeElement !== latest) return;
    focusMessageList(showsRing(latest));
  }, [isAway]);

  // The strip lies where "Go to latest" floated, so a tap meant for that can still come.
  function unlessJustCome(act: MouseEventHandler) {
    return (event: MouseEvent) => {
      if (!isPressTooSoonAfter(cameAt.current)) act(event);
    };
  }

  return (
    <div className="waiting-strip" data-shown={isShown}>
      <div className="waiting-strip-column">
        {isShown && (
          <button
            ref={keepFocusThatGoes}
            type="button"
            className="quiet-button"
            onClick={unlessJustCome(onShowWaiting)}
          >
            Show waiting command
          </button>
        )}
        <button
          ref={latestRef}
          type="button"
          className="quiet-button message-list-latest"
          data-shown={isAway}
          onClick={unlessJustCome(onGoToLatest)}
        >
          Go to latest
        </button>
      </div>
    </div>
  );
}
