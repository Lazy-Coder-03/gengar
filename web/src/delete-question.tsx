import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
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

/** Every sentence since the question opened, so that Delete stands still when one is over. */
function useSentencesSinceOpening(open: boolean, sentences: string[]) {
  const [since, setSince] = useState({ open, sentences });
  // While drawing, so that no frame shows the sentences of the question before.
  if (since.open !== open) setSince({ open, sentences: open ? sentences : since.sentences });
  const added = sentences.filter((sentence) => !since.sentences.includes(sentence));
  if (open && since.open && added.length > 0) {
    setSince({ open, sentences: [...since.sentences, ...added] });
  }
  return since.sentences;
}

function useOpeningCount(open: boolean) {
  const [last, setLast] = useState({ open, count: 0 });
  if (last.open !== open) setLast({ open, count: open ? last.count + 1 : last.count });
  return last.count;
}

// As far as a browser scrolls for one press of an arrow.
const ARROW_PIXELS = 40;

/** Where a scroll key leads in a part that scrolls, or nothing for any other key. */
function placeAfterKey(key: string, part: HTMLElement): number | undefined {
  const { scrollTop, scrollHeight, clientHeight } = part;
  // What is sticky covers this much of the view, so a page is less by it.
  const coveredHeight = Number.parseFloat(getComputedStyle(part).scrollPaddingTop) || 0;
  const pageHeight = clientHeight - coveredHeight;
  if (key === 'Home') return 0;
  if (key === 'End') return scrollHeight;
  if (key === 'PageUp') return scrollTop - pageHeight;
  if (key === 'PageDown') return scrollTop + pageHeight;
  if (key === 'ArrowUp') return scrollTop - ARROW_PIXELS;
  if (key === 'ArrowDown') return scrollTop + ARROW_PIXELS;
  return undefined;
}

type DeleteQuestionProps = {
  open: boolean;
  name?: string;
  // Stands in for a name the chat does not have. The page made it, so it takes no quotation marks.
  madeName?: string;
  // Tells this chat from another one of its name, so it stands with the name.
  startSentence?: string;
  // What else goes with this chat as it stands now. One that is no longer so keeps its room.
  extraSentences: string[];
  phase: 'asking' | 'deleting' | 'failed';
  failureSentence?: string;
  // Keep chat where the children have a Keep of their own.
  keepWord: 'Keep' | 'Keep chat' | 'Close';
  // Where the focus goes when what had it before is gone.
  focusAfterClose?: () => HTMLElement | null;
  onDelete(): void;
  onKeep(): void;
  // Stands under the sentences and scrolls with them, over the buttons.
  children?: ReactNode;
};

// Asks once before a chat is deleted for good. While the delete runs, nothing closes it.
export function DeleteQuestion(props: DeleteQuestionProps) {
  const { open, name, madeName, startSentence, phase, onKeep } = props;
  const unquotedQuestion = madeName === undefined ? 'Delete this chat?' : `Delete ${madeName}?`;
  const startId = useId();
  const descriptionId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);
  const middleRef = useRef<HTMLDivElement>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  const openingCount = useOpeningCount(open);
  const sentencesSinceOpening = useSentencesSinceOpening(open, props.extraSentences);
  // What went down on Keep while it could not be pressed, and whose click is still to come.
  const spoiledKeepPress = useRef<'pointer' | 'key'>(undefined);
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

  // A press marked in one question must not count against the next.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each opening and closing ends the mark
  useLayoutEffect(() => {
    spoiledKeepPress.current = undefined;
  }, [open]);

  // A question the browser closed while it deleted comes back: `ChatDialog` shows itself only when
  // `open` changes, so `open` goes false above and true again here.
  useLayoutEffect(() => {
    if (isClosedByBrowser) setIsClosedByBrowser(false);
  }, [isClosedByBrowser]);

  // The browser starts at what comes first, which may be among the children.
  useEffect(() => {
    if (isDialogOpen) keepRef.current?.focus();
  }, [isDialogOpen]);

  // The question may be higher than the screen. The failure is the last thing in it, so the browser
  // stops at the end, or at the start of a sentence that is higher than the question itself.
  useLayoutEffect(() => {
    const failure = failureRef.current;
    const dialog = failure?.closest('dialog');
    if (phase !== 'failed' || !failure || !dialog) return;
    dialog.scrollTop += failure.getBoundingClientRect().top - dialog.getBoundingClientRect().top;
  }, [phase]);

  function noteKeepPointer() {
    spoiledKeepPress.current = isDeleting ? 'pointer' : undefined;
  }

  function noteKeepKey(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    spoiledKeepPress.current = isDeleting ? 'key' : undefined;
  }

  // A press that began while it deleted would close the question before its failure is read.
  function pressKeep(event: MouseEvent) {
    // Detail 0 is the click of a key or of a screen reader. A screen reader's marks nothing, so only
    // a mark left by a pointer or a key can spoil a click of that kind.
    const clickKind = event.detail > 0 ? 'pointer' : 'key';
    const isSpoiled = spoiledKeepPress.current === clickKind;
    spoiledKeepPress.current = undefined;
    if (!isDeleting && !isSpoiled) onKeep();
  }

  // The focus starts on a button, outside the part that scrolls, so the browser would scroll nothing.
  function scrollByKey(event: KeyboardEvent) {
    const middle = middleRef.current;
    if (!middle || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const place = placeAfterKey(event.key, middle);
    if (place === undefined) return;
    const placeBefore = middle.scrollTop;
    middle.scrollTop = place;
    // Where it cannot scroll, the key is left to the question, which may scroll itself.
    if (middle.scrollTop !== placeBefore) event.preventDefault();
  }

  // Chrome closes a dialog after repeated Escapes, whatever the page says.
  function handleClose() {
    if (isDeleting) setIsClosedByBrowser(true);
    else onKeep();
  }

  return (
    <ChatDialog
      open={isDialogOpen}
      label={name === undefined ? unquotedQuestion : `Delete “${name}”?`}
      role="alertdialog"
      describedBy={startSentence ? `${startId} ${descriptionId}` : descriptionId}
      canClose={!isDeleting}
      focusAfterClose={props.focusAfterClose}
      className="delete-question"
      onClose={handleClose}
    >
      {/* Another one for each opening: the browser would give this one its old place back, also when
          the list comes late, and hide the name of the chat. */}
      <div key={openingCount} ref={middleRef} className="delete-question-middle">
        <div className="delete-question-top">
          <div className="delete-question-head">
            <h2 className="delete-question-heading">
              {name === undefined ? (
                unquotedQuestion
              ) : (
                <>
                  Delete “<bdi>{name}</bdi>”?
                </>
              )}
            </h2>
            {startSentence && <p id={startId}>{startSentence}</p>}
          </div>
          <div id={descriptionId}>
            <p>Its messages, files, steps and commands are deleted for good.</p>
            {sentencesSinceOpening.map((sentence) => (
              <p
                key={sentence}
                className="delete-question-extra"
                data-over={!props.extraSentences.includes(sentence)}
              >
                {sentence}
              </p>
            ))}
            <p className="delete-question-stays">
              Always allowed commands stay. What the chat cost still counts in your credit.
            </p>
            <p className="delete-question-warning">
              <AlertMark />
              <span>This cannot be undone.</span>
            </p>
          </div>
        </div>
        {props.children}
      </div>
      <div className="delete-question-bottom">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: it only scrolls the list above it */}
        <div className="delete-question-buttons" onKeyDown={scrollByKey}>
          <button
            ref={keepRef}
            type="button"
            className="delete-question-button"
            data-act="keep"
            aria-disabled={isDeleting}
            onPointerDown={noteKeepPointer}
            onKeyDown={noteKeepKey}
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
