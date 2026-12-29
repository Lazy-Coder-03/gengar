import {
  type KeyboardEvent,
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
import { useWholePress } from './use-whole-press.ts';
import './delete-question.css';

const LOOKING = 'Looking for the memories of this chat';
const NOT_LOADED = 'The memories of this chat did not load, so it cannot be deleted yet.';

// A quick answer passes without a flash of words and grey blocks.
const LOOKING_AFTER_MILLISECONDS = 300;

type DeleteButtonProps = { canDelete: boolean; isDeleting: boolean; onDelete(): void };

function DeleteButton({ canDelete, isDeleting, onDelete }: DeleteButtonProps) {
  const canPress = canDelete && !isDeleting;
  const { buttonRef, isReady, handleClick, handleKeyDown } = useCountedPress(canPress, onDelete);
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

/** Whether something that is under way has been so for a moment. */
function useIsSlow(isUnderWay: boolean) {
  const [isSlow, setIsSlow] = useState(false);

  useEffect(() => {
    if (!isUnderWay) return;
    const timer = setTimeout(() => setIsSlow(true), LOOKING_AFTER_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      setIsSlow(false);
    };
  }, [isUnderWay]);

  return isUnderWay && isSlow;
}

// As far as a browser scrolls for one press of an arrow.
const ARROW_PIXELS = 40;

/** What is sticky covers this much of the view. */
function coveredHeightOf(part: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(part).scrollPaddingTop) || 0;
}

/** Where a scroll key leads in a part that scrolls, or nothing for any other key. */
function placeAfterKey(key: string, part: HTMLElement): number | undefined {
  const { scrollTop, scrollHeight, clientHeight } = part;
  const pageHeight = clientHeight - coveredHeightOf(part);
  if (key === 'Home') return 0;
  if (key === 'End') return scrollHeight;
  if (key === 'PageUp') return scrollTop - pageHeight;
  if (key === 'PageDown') return scrollTop + pageHeight;
  if (key === 'ArrowUp') return scrollTop - ARROW_PIXELS;
  if (key === 'ArrowDown') return scrollTop + ARROW_PIXELS;
  return undefined;
}

/** Focuses the Keep of the first row that is whole in sight, or else goes to the next one below. */
function focusKeepInSight(part: HTMLElement) {
  const view = part.getBoundingClientRect();
  const top = view.top + coveredHeightOf(part);
  const keeps = [...part.querySelectorAll<HTMLElement>('.chat-memories-keep')];
  const keepOfWholeRow = keeps.find((keep) => {
    const row = (keep.closest('li') ?? keep).getBoundingClientRect();
    return row.top >= top && row.bottom <= view.bottom;
  });
  const next = keeps.find((keep) => keep.getBoundingClientRect().top >= top);
  (keepOfWholeRow ?? next)?.focus({ preventScroll: true });
  // The focus scrolls nothing where it already was.
  if (!keepOfWholeRow) next?.scrollIntoView({ block: 'nearest' });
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
  // Told to a screen reader after the failure.
  failureNumber?: string;
  // Delete can be pressed only once they are read. Until then nobody has seen what goes.
  memories: 'reading' | 'not-loaded' | 'read';
  // The chat turned out to be deleted already, so only closing is left.
  isGone?: boolean;
  // Told to a screen reader when the list stands.
  listWords?: string;
  // The list has just changed under the finger, so no press counts yet.
  isPaused?: boolean;
  // False once closing would lose a choice, so that a slip beside the question does not.
  closesBeside?: boolean;
  // Keep chat where the children have a Keep of their own.
  keepWord: 'Keep' | 'Keep chat' | 'Close';
  // Where the focus goes when what had it before is gone.
  focusAfterClose?: () => HTMLElement | null;
  onDelete(): void;
  onKeep(): void;
  onReadAgain(): void;
  // Stands under the sentences and scrolls with them, over the buttons.
  children?: ReactNode;
};

// Asks once before a chat is deleted for good. While the delete runs, nothing closes it.
export function DeleteQuestion(props: DeleteQuestionProps) {
  const { open, name, madeName, startSentence, phase, memories, onKeep } = props;
  const unquotedQuestion = madeName === undefined ? 'Delete this chat?' : `Delete ${madeName}?`;
  const startId = useId();
  const descriptionId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);
  const middleRef = useRef<HTMLDivElement>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  const memoriesRef = useRef<HTMLDivElement>(null);
  const openingCount = useOpeningCount(open);
  const sentencesSinceOpening = useSentencesSinceOpening(open, props.extraSentences);
  const [isShown, setIsShown] = useState(false);
  const [isClosedByBrowser, setIsClosedByBrowser] = useState(false);
  const isDeleting = phase === 'deleting';
  const canPress = !isDeleting && !props.isPaused;
  const isDialogOpen = open && !isClosedByBrowser;
  const isLooking = useIsSlow(open && memories === 'reading');
  const { handlers: keepHandlers, forgetSpoiledPress } = useWholePress(canPress, onKeep);

  // Delete remembers where it stands when it is mounted, and in a closed dialog it has no place: its
  // first press would then be taken for one on a button that moved. This runs after the dialog was
  // shown and before the browser paints.
  useLayoutEffect(() => {
    setIsShown(open);
  }, [open]);

  // A press marked in one question must not count against the next.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each opening and closing ends the mark
  useLayoutEffect(() => {
    forgetSpoiledPress();
  }, [open]);

  // A question the browser closed while no press counts comes back: `ChatDialog` shows itself only when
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

  // What stands in place of the list explains why Delete cannot be pressed. When it goes, the question
  // may be higher than the screen again, with both buttons out of sight.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each of them brings or takes a part
  useLayoutEffect(() => {
    if (!open) return;
    // By its end, where Try again is, when it is higher than its view.
    memoriesRef.current?.scrollIntoView({ block: 'end' });
    if (memoriesRef.current) return;
    // The first list starts at the name of the chat again.
    if (memories === 'read' && middleRef.current) middleRef.current.scrollTop = 0;
    keepRef.current?.parentElement?.scrollIntoView({ block: 'nearest' });
  }, [isLooking, memories]);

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

  // The focus goes along, or the next Tab would lead back to where the list was before.
  function scrollFromRow(event: KeyboardEvent) {
    if (!['PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) return;
    scrollByKey(event);
    const middle = middleRef.current;
    if (event.isDefaultPrevented() && middle) focusKeepInSight(middle);
  }

  // Chrome closes a dialog after repeated Escapes, whatever the page says.
  function handleClose() {
    if (canPress) onKeep();
    else setIsClosedByBrowser(true);
  }

  // Its button goes, so the focus would be lost.
  function readAgain() {
    keepRef.current?.focus();
    props.onReadAgain();
  }

  return (
    <ChatDialog
      open={isDialogOpen}
      label={name === undefined ? unquotedQuestion : `Delete “${name}”?`}
      role="alertdialog"
      describedBy={startSentence ? `${startId} ${descriptionId}` : descriptionId}
      canClose={canPress}
      closesBeside={props.closesBeside}
      focusAfterClose={props.focusAfterClose}
      className="delete-question"
      onClose={handleClose}
    >
      {/* Another one for each opening: the browser would give this one its old place back, also when
          the list comes late, and hide the name of the chat. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it only scrolls for the rows in it */}
      <div
        key={openingCount}
        ref={middleRef}
        className="delete-question-middle"
        onKeyDown={scrollFromRow}
      >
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
            <p>Its messages, files, steps and commands are deleted.</p>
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
              Always allowed commands stay. What the chat cost still counts in your credit. Older
              backups keep what is deleted for 14 nights or more.
            </p>
            <p className="delete-question-warning">
              <AlertMark />
              <span>This cannot be undone.</span>
            </p>
          </div>
        </div>
        {/* A screen reader hears the words of both from the status and the alert below. */}
        {isLooking && (
          <div ref={memoriesRef} className="delete-question-memories" aria-hidden="true">
            <p className="delete-question-looking">{LOOKING}</p>
            <div className="skeleton delete-question-skeleton" />
            <div className="skeleton delete-question-skeleton" />
          </div>
        )}
        {memories === 'not-loaded' && (
          <div ref={memoriesRef} className="delete-question-memories">
            <p className="delete-question-warning" aria-hidden="true">
              <AlertMark />
              <span>{NOT_LOADED}</span>
            </p>
            <button type="button" className="quiet-button" onClick={readAgain}>
              Try again
            </button>
          </div>
        )}
        {props.children}
      </div>
      <div className="delete-question-bottom">
        {/* The page's own status line is not heard behind the question. */}
        <p className="visually-hidden" role="status">
          {isLooking ? LOOKING : props.listWords}
        </p>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: it only scrolls the list above it */}
        <div className="delete-question-buttons" data-memories={memories} onKeyDown={scrollByKey}>
          <button
            ref={keepRef}
            type="button"
            className="delete-question-button"
            data-act="keep"
            aria-disabled={!canPress}
            {...keepHandlers}
          >
            {props.keepWord}
          </button>
          {isShown && (
            <DeleteButton
              canDelete={memories === 'read' && !props.isGone}
              isDeleting={isDeleting}
              onDelete={props.onDelete}
            />
          )}
        </div>
        {/* Also there when it is empty, so that a screen reader hears what comes into it. */}
        <div ref={failureRef} className="delete-question-failure" role="alert">
          {phase === 'failed' && (
            <p className="delete-question-warning">
              <AlertMark />
              <span>{props.failureSentence}</span>
            </p>
          )}
          {phase === 'failed' && props.failureNumber && (
            <p className="visually-hidden">{props.failureNumber}</p>
          )}
          {memories === 'not-loaded' && <p className="visually-hidden">{NOT_LOADED}</p>}
        </div>
      </div>
    </ChatDialog>
  );
}
