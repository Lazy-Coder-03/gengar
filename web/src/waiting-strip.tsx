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
  // Where "Show waiting command" is: in the strip, or without room for that over the end of the list,
  // where "Go to latest" floats otherwise.
  place: 'strip' | 'floating' | 'nowhere';
  // The list is away from its end, so "Go to latest" shows.
  isAway: boolean;
  onShowWaiting(): void;
  onGoToLatest: MouseEventHandler;
};

/**
 * The row above the message box while a command waits, or in a low view the one button that floats
 * over the list. "Go to latest" is one element with the row and without: the decision buttons watch
 * it, and it keeps its focus when it changes place.
 */
export function WaitingStrip(props: WaitingStripProps) {
  const { place, isAway, onShowWaiting, onGoToLatest } = props;
  const changedAt = useRef(Number.NEGATIVE_INFINITY);
  const latestRef = useRef<HTMLButtonElement>(null);
  const lostFocusRef = useRef<{ showedRing: boolean }>(undefined);

  // React runs what this returns while the button is still in the page.
  const rememberFocusOnRemoval = useCallback((button: HTMLButtonElement) => {
    return () => {
      if (document.activeElement !== button) return;
      lostFocusRef.current = { showedRing: showsRing(button) };
    };
  }, []);

  useLayoutEffect(() => {
    if (lostFocusRef.current) focusMessageList(lostFocusRef.current.showedRing);
    lostFocusRef.current = undefined;
    if (place === 'nowhere') return;
    const noteChange = () => {
      changedAt.current = performance.now();
    };
    noteChange();
    // "Go to latest" can come where this button was.
    return noteChange;
  }, [place]);

  useLayoutEffect(() => {
    const latest = latestRef.current;
    if (isAway || !latest || document.activeElement !== latest) return;
    focusMessageList(showsRing(latest));
  }, [isAway]);

  // Each comes where the other was, so a tap meant for that can still come.
  function unlessJustChanged(act: MouseEventHandler) {
    return (event: MouseEvent) => {
      if (!isPressTooSoonAfter(changedAt.current)) act(event);
    };
  }

  return (
    <div
      className="waiting-strip"
      data-shown={place === 'strip'}
      data-floats={place === 'floating'}
    >
      <div className="waiting-strip-column">
        {place !== 'nowhere' && (
          <button
            ref={rememberFocusOnRemoval}
            type="button"
            className="quiet-button waiting-strip-show"
            onClick={unlessJustChanged(onShowWaiting)}
          >
            Show waiting command
          </button>
        )}
        <button
          ref={latestRef}
          type="button"
          className="quiet-button message-list-latest"
          data-shown={isAway}
          onClick={unlessJustChanged(onGoToLatest)}
        >
          Go to latest
        </button>
      </div>
    </div>
  );
}
