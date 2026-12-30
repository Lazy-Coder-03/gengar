import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ChatDialog } from './chat-dialog.tsx';
import { LoginEndedLine } from './login-ended-line.tsx';
import type { OneMemory as Memory } from './memories-types.ts';
import { MemoryText } from './memory-text.tsx';
import { scrollByKey } from './scroll-keys.ts';
import { useCountedPress } from './use-counted-press.ts';
import { useWholePress } from './use-whole-press.ts';
import './delete-question.css';
import './memory-delete-question.css';

/** Why a memory was not deleted. */
export type DeleteProblem = 'failed' | 'login-ended';

type MemoryDeleteQuestionProps = {
  // As its page showed it when the question opened. Nothing in an open question changes with the page.
  memory: Pick<Memory, 'text' | 'isPinned' | 'olderVersions' | 'sources'>;
  /** Sends one delete. Without a problem the page is left, and the question goes with it. */
  onDelete(): Promise<DeleteProblem | undefined>;
  onKeep(): void;
  // Where the focus goes when what had it before is gone.
  focusAfterClose(): HTMLElement | null;
};

/** Asks once before a memory is deleted for good. While the delete runs, nothing closes it. */
export function MemoryDeleteQuestion(props: MemoryDeleteQuestionProps) {
  const { memory, onDelete, onKeep, focusAfterClose } = props;
  const descriptionId = useId();
  const wordsRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [problem, setProblem] = useState<DeleteProblem>();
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

  // The question may be higher than the screen, and the failure is the last thing in it.
  useLayoutEffect(() => {
    const dialog = failureRef.current?.closest('dialog');
    if (problem && dialog) dialog.scrollTop = dialog.scrollHeight;
  }, [problem]);

  // Chrome closes a dialog after repeated Escapes, whatever the page says.
  function handleClose() {
    if (isDeleting) setIsClosedByBrowser(true);
    else onKeep();
  }

  async function confirm() {
    setProblem(undefined);
    setIsDeleting(true);
    const newProblem = await onDelete();
    if (!newProblem) return;
    setProblem(newProblem);
    setIsDeleting(false);
  }

  return (
    <ChatDialog
      open={!isClosedByBrowser}
      label="Delete this memory?"
      role="alertdialog"
      describedBy={descriptionId}
      canClose={!isDeleting}
      focusAfterClose={focusAfterClose}
      className="delete-question memory-delete-question"
      onClose={handleClose}
    >
      <div ref={wordsRef} className="delete-question-middle">
        <div className="delete-question-top">
          <h2 className="delete-question-heading">Delete this memory?</h2>
          <div id={descriptionId}>
            <p>
              <MemoryText text={memory.text} isQuoted />
            </p>
            {memory.isPinned && <p className="memory-delete-question-pinned">It is pinned.</p>}
            <p>{historySentence(memory.olderVersions)}</p>
            <p className="delete-question-stays">
              Gengar does not learn it again from the same message.
              {memory.sources.length > 0 && ' The chat it came from stays.'}
            </p>
            <p className="delete-question-warning">
              <AlertMark />
              <span>This cannot be undone.</span>
            </p>
          </div>
        </div>
      </div>
      <div className="delete-question-bottom">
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
          {problem === 'login-ended' && <LoginEndedLine isSaidByStatusLine />}
          {problem === 'failed' && (
            <p className="delete-question-warning">
              <AlertMark />
              <span>Not deleted. Press Delete to try again.</span>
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
  return (
    <button
      ref={buttonRef}
      type="button"
      className="delete-question-button"
      data-act="delete"
      aria-disabled={!isReady}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {isDeleting ? 'Deleting' : 'Delete'}
    </button>
  );
}
