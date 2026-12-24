import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ChatDialog } from './chat-dialog.tsx';
import { useCountedPress } from './use-counted-press.ts';
import './delete-question.css';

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

type DeleteQuestionProps = {
  open: boolean;
  name?: string;
  // What else goes with this chat as it stands now.
  extraSentences: string[];
  phase: 'asking' | 'deleting' | 'failed';
  failureSentence?: string;
  keepWord: 'Keep' | 'Close';
  // Where the focus goes when what had it before is gone.
  focusAfterClose?: () => HTMLElement | null;
  onDelete(): void;
  onKeep(): void;
  // Stands between the sentences and the buttons, and scrolls there.
  children?: ReactNode;
};

// Asks once before a chat is deleted for good. It stays open until it is told how the delete ended.
export function DeleteQuestion(props: DeleteQuestionProps) {
  const { open, name, phase, onKeep } = props;
  const descriptionId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  // Whether the last press on Keep went down while it could not be pressed.
  const isKeepPressSpoiled = useRef(false);
  const [isShown, setIsShown] = useState(false);
  const [isClosedByBrowser, setIsClosedByBrowser] = useState(false);
  const isDeleting = phase === 'deleting';
  const isDialogOpen = open && !isClosedByBrowser;

  // Delete remembers where it stands when it is mounted, and in a closed dialog it has no place: its
  // first press would then be taken for one on a button that moved. This runs after the dialog was
  // shown and before the browser paints.
  useLayoutEffect(() => {
    setIsShown(open);
  }, [open]);

  // The dialog shows itself only when `open` changes.
  useLayoutEffect(() => {
    if (isClosedByBrowser) setIsClosedByBrowser(false);
  }, [isClosedByBrowser]);

  // The browser starts at what comes first, which may be in the middle band.
  useEffect(() => {
    if (isDialogOpen) keepRef.current?.focus();
  }, [isDialogOpen]);

  // It is the last thing in the question, which may be higher than the screen.
  useLayoutEffect(() => {
    const dialog = failureRef.current?.closest('dialog');
    if (phase === 'failed' && dialog) dialog.scrollTop = dialog.scrollHeight;
  }, [phase]);

  function noteKeepPress() {
    isKeepPressSpoiled.current = isDeleting;
  }

  // A press that began while it deleted would close the question before its failure is read.
  function pressKeep() {
    const isSpoiled = isKeepPressSpoiled.current;
    isKeepPressSpoiled.current = false;
    if (!isDeleting && !isSpoiled) onKeep();
  }

  // Chrome closes a dialog after repeated Escapes, whatever the page says.
  function handleClose() {
    if (isDeleting) setIsClosedByBrowser(true);
    else onKeep();
  }

  return (
    <ChatDialog
      open={isDialogOpen}
      label={name === undefined ? 'Delete this chat?' : `Delete “${name}”?`}
      role="alertdialog"
      describedBy={descriptionId}
      canClose={!isDeleting}
      focusAfterClose={props.focusAfterClose}
      className="delete-question"
      onClose={handleClose}
    >
      <div className="delete-question-top">
        <h2 className="delete-question-heading">
          {name === undefined ? (
            'Delete this chat?'
          ) : (
            <>
              Delete “<bdi>{name}</bdi>”?
            </>
          )}
        </h2>
        <div id={descriptionId}>
          <p>Its messages, files, steps and commands are deleted for good.</p>
          {props.extraSentences.map((sentence) => (
            <p key={sentence}>{sentence}</p>
          ))}
          <p className="delete-question-stays">
            Lasting facts and always allowed commands stay. What the chat cost still counts in your
            credit.
          </p>
          <p className="delete-question-warning">
            <AlertMark />
            <span>This cannot be undone.</span>
          </p>
        </div>
      </div>
      <div className="delete-question-middle">{props.children}</div>
      <div className="delete-question-bottom">
        <div className="delete-question-buttons">
          <button
            ref={keepRef}
            type="button"
            className="delete-question-button"
            data-act="keep"
            aria-disabled={isDeleting}
            onPointerDown={noteKeepPress}
            onKeyDown={noteKeepPress}
            onClick={pressKeep}
          >
            {props.keepWord}
          </button>
          {isShown && <DeleteButton isDeleting={isDeleting} onDelete={props.onDelete} />}
        </div>
        {/* Also there when it is empty, so that a screen reader hears what comes into it. */}
        <div ref={failureRef} className="delete-question-failure" role="alert">
          {phase === 'failed' && (
            <p className="delete-question-warning">
              <AlertMark />
              <span>{props.failureSentence}</span>
            </p>
          )}
        </div>
      </div>
    </ChatDialog>
  );
}
