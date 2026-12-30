import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ChatDialog } from './chat-dialog.tsx';
import { LoginEndedLine } from './login-ended-line.tsx';
import type { CurrentMemory, OneMemory as Memory } from './memories-types.ts';
import { MemoryText } from './memory-text.tsx';
import { scrollByKey } from './scroll-keys.ts';
import { UNCOVERED, useCountedPress } from './use-counted-press.ts';
import { useWholePress } from './use-whole-press.ts';
import './delete-question.css';
import './memory-delete-question.css';

/** Why a memory was not deleted, or is not known to be. A changed one comes as it is now. */
export type DeleteProblem =
  { kind: 'failed' | 'unknown' | 'login-ended' } | { kind: 'changed'; current: CurrentMemory };

/** What the page says of it where the question is gone. */
export const PROBLEM_WORDS: Record<DeleteProblem['kind'], string> = {
  failed: 'Not deleted.',
  unknown: 'Whether it was deleted is not known.',
  changed: 'Not deleted: this memory was changed since you opened it.',
  'login-ended': 'Your login has ended.',
};

type MemoryDeleteQuestionProps = {
  // As its page showed it when the question opened. Nothing in an open question changes with the page.
  memory: Pick<Memory, 'id' | 'text' | 'isPinned' | 'olderVersions' | 'sources'>;
  /** Sends one delete. Without a problem the page is left, and the question goes with it. */
  onDelete(shown: Pick<Memory, 'id' | 'olderVersions'>): Promise<DeleteProblem | undefined>;
  onKeep(): void;
  // Where the focus goes when what had it before is gone.
  focusAfterClose(): HTMLElement | null;
};

/** Asks once before a memory is deleted for good. While the delete runs, nothing closes it. */
export function MemoryDeleteQuestion(props: MemoryDeleteQuestionProps) {
  const { onDelete, onKeep, focusAfterClose } = props;
  const descriptionId = useId();
  const warningId = useId();
  const wordsRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [problem, setProblem] = useState<DeleteProblem>();
  const [changed, setChanged] = useState<CurrentMemory>();
  const memory = { ...props.memory, ...changed };
  const [isShown, setIsShown] = useState(false);
  const [isClosedByBrowser, setIsClosedByBrowser] = useState(false);
  const { handlers: keepHandlers } = useWholePress(!isDeleting, onKeep);

  // Delete remembers where it stands when it is mounted, and in a closed dialog it has no place. This
  // runs after the dialog was shown and before the browser paints.
  useLayoutEffect(() => setIsShown(true), []);

  // `ChatDialog` shows itself only when `open` changes, so `open` goes false and true again.
  useLayoutEffect(() => {
    if (isClosedByBrowser) setIsClosedByBrowser(false);
  }, [isClosedByBrowser]);

  // The browser may start at the text, which scrolls.
  useEffect(() => {
    if (!isClosedByBrowser) keepRef.current?.focus();
  }, [isClosedByBrowser]);

  // The question may be higher than the screen. A failure is the last thing in it, but the new text of
  // a changed memory must be in sight before Delete can be pressed again.
  useLayoutEffect(() => {
    const dialog = failureRef.current?.closest('dialog');
    if (!problem || !dialog) return;
    dialog.scrollTop = problem.kind === 'changed' ? 0 : dialog.scrollHeight;
  }, [problem]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each new text is shown from its start
  useLayoutEffect(() => {
    if (wordsRef.current) wordsRef.current.scrollTop = 0;
  }, [changed]);

  // Chrome closes a dialog after repeated Escapes, whatever the page says.
  function handleClose() {
    if (isDeleting) setIsClosedByBrowser(true);
    else onKeep();
  }

  async function confirm() {
    setProblem(undefined);
    setIsDeleting(true);
    const newProblem = await onDelete(memory);
    if (!newProblem) return;
    if (newProblem.kind === 'changed') setChanged(newProblem.current);
    setProblem(newProblem);
    setIsDeleting(false);
  }

  return (
    <ChatDialog
      open={!isClosedByBrowser}
      label="Delete this memory?"
      role="alertdialog"
      describedBy={`${descriptionId} ${warningId}`}
      canClose={!isDeleting}
      focusAfterClose={focusAfterClose}
      className="delete-question memory-delete-question"
      onClose={handleClose}
    >
      <div ref={wordsRef} className="delete-question-middle">
        <div className="delete-question-top">
          <h2 className="delete-question-heading">Delete this memory?</h2>
          {/* Live, so that a screen reader hears what a changed memory now says. */}
          <div id={descriptionId} aria-live="polite">
            <p>
              <MemoryText text={memory.text} isQuoted />
            </p>
            {memory.isPinned && <p className="memory-delete-question-pinned">It is pinned.</p>}
            <p>{historySentence(memory.olderVersions)}</p>
            <p className="delete-question-stays">
              Gengar does not learn it again from the same message.
              {memory.sources.length > 0 && ' The chat it came from stays.'}
            </p>
          </div>
        </div>
      </div>
      <div className="delete-question-bottom">
        <p id={warningId} className="delete-question-warning">
          <AlertMark />
          <span>This cannot be undone.</span>
        </p>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: it only scrolls the words above it */}
        <div
          className="delete-question-buttons"
          onKeyDown={(event) => scrollByKey(event, wordsRef.current)}
        >
          <button
            ref={keepRef}
            type="button"
            className="delete-question-button"
            data-act="keep"
            aria-disabled={isDeleting}
            {...keepHandlers}
          >
            Keep
          </button>
          {isShown && <DeleteButton isDeleting={isDeleting} onDelete={confirm} />}
        </div>
        {/* Also there when it is empty, so that a screen reader hears what comes into it. */}
        <div ref={failureRef} className="delete-question-failure" role="alert">
          {problem?.kind === 'login-ended' && <LoginEndedLine isSaidByStatusLine />}
          {problem && problem.kind !== 'login-ended' && (
            <p className="delete-question-warning">
              <AlertMark />
              <span>
                {PROBLEM_WORDS[problem.kind]}{' '}
                {problem.kind === 'changed'
                  ? 'This is how it is now.'
                  : 'Press Delete to try again.'}
              </span>
            </p>
          )}
        </div>
      </div>
    </ChatDialog>
  );
}

function historySentence(olderVersions: number): string {
  if (olderVersions === 0) return 'Its history goes with it.';
  const versions = olderVersions === 1 ? 'older version' : 'older versions';
  return `Its history goes with it: ${olderVersions.toLocaleString('en-US')} ${versions}.`;
}

type DeleteButtonProps = { isDeleting: boolean; onDelete(): void };

function DeleteButton({ isDeleting, onDelete }: DeleteButtonProps) {
  const { buttonRef, isReady, handleClick, handleKeyDown } = useCountedPress(!isDeleting, onDelete);

  // Steady presses are all meant for what the question said before, so each starts the wait anew.
  function waitAnew() {
    if (!isReady) document.dispatchEvent(new Event(UNCOVERED));
  }

  function pressKey(event: KeyboardEvent) {
    if (event.key === 'Enter' || event.key === ' ') waitAnew();
    handleKeyDown(event);
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      className="delete-question-button"
      data-act="delete"
      aria-disabled={!isReady}
      onPointerDown={waitAnew}
      onClick={handleClick}
      onKeyDown={pressKey}
    >
      {isDeleting ? 'Deleting' : 'Delete'}
    </button>
  );
}
