import { type MouseEvent, type RefObject, useLayoutEffect, useRef } from 'react';
import { focusMessageList } from './archived-notice.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useWholePress } from './use-whole-press.ts';
import './skip-question.css';

/** What a press sends, as a message of the owner's. */
export const SKIP_WORDS = 'Skip this question.';

type SkipQuestionProps = {
  // Its room at the end of the messages stays also while it does not show.
  isShown: boolean;
  // When the page last moved what stands among the messages.
  linesChangedAt: RefObject<number>;
  // When "Go to latest" last went. This button comes into view as that goes.
  latestGoneAt: RefObject<number>;
  onSkip(): void;
};

/** Stands at the end of the messages of a meeting, right above the message box. */
export function SkipQuestion(props: SkipQuestionProps) {
  const { isShown, linesChangedAt, latestGoneAt, onSkip } = props;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const cameAt = useRef(Number.NEGATIVE_INFINITY);
  const { handlers } = useWholePress(isShown, () => {
    const changedAt = Math.max(cameAt.current, linesChangedAt.current, latestGoneAt.current);
    if (!isPressTooSoonAfter(changedAt)) onSkip();
  });

  useLayoutEffect(() => {
    if (isShown) {
      cameAt.current = performance.now();
      return;
    }
    const button = buttonRef.current;
    if (button && document.activeElement === button) {
      focusMessageList(button.matches(':focus-visible'));
    }
  }, [isShown]);

  // A tap leaves the focus where it was, so a phone's keyboard stays as it is.
  function keepFocus(event: MouseEvent) {
    event.preventDefault();
  }

  return (
    <div className="skip-question">
      <button
        ref={buttonRef}
        type="button"
        className="quiet-button skip-question-button"
        data-shown={isShown}
        onMouseDown={keepFocus}
        {...handlers}
      >
        Skip this question
      </button>
    </div>
  );
}
