import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { fileWords, nameParts } from './file-words.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import { withCodes } from './shown-characters.ts';
import type { ChosenFile } from './types.ts';
import './chosen-files.css';

// As long as the motion token `feedback`.
const ROW_CLOSES_MILLISECONDS = 180;

type ChosenFilesProps = {
  files: ChosenFile[];
  onRemove(key: string): void;
  onTryAgain(key: string): void;
  onLastRemoved(): void;
};

// A row that is no longer among the files stays until it has closed.
type ShownRow = { file: ChosenFile; isLeaving: boolean };

/**
 * The files of the message box, a row for each. Keep it in the page also without files, or the last
 * row cannot close and the first one added does not grow.
 */
export function ChosenFiles({ files, onRemove, onTryAgain, onLastRemoved }: ChosenFilesProps) {
  const listRef = useRef<HTMLUListElement>(null);
  // Rows that were there from the start do not grow.
  const [keysAtStart] = useState(() => new Set(files.map(({ key }) => key)));
  const [seen, setSeen] = useState(() => ({ files, rows: shownRows([], files) }));
  if (seen.files !== files) setSeen({ files, rows: shownRows(seen.rows, files) });
  const { rows } = seen;
  const rowsMovedAt = useRef(Number.NEGATIVE_INFINITY);

  const leavingKeys = rows.filter((row) => row.isLeaving).map((row) => row.file.key);
  const leaving = leavingKeys.join(' ');

  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when a row begins to leave
  useLayoutEffect(() => {
    if (leaving === '') return;
    rowsMovedAt.current = performance.now();
    if (listRef.current) moveFocusOn(listRef.current, onLastRemoved);
  }, [leaving]);

  const close = useCallback((key: string) => {
    // The rows below have just stopped moving.
    rowsMovedAt.current = performance.now();
    setSeen((before) => ({
      files: before.files,
      rows: before.rows.filter((row) => !row.isLeaving || row.file.key !== key),
    }));
  }, []);

  // For the pause after a control has taken another's place.
  const holdBackPresses = useCallback(() => {
    rowsMovedAt.current = performance.now();
  }, []);

  function press(act: (key: string) => void, key: string) {
    if (!isPressTooSoonAfter(rowsMovedAt.current)) act(key);
  }

  if (rows.length === 0) return null;

  const stayingKeys = rows.filter((row) => !row.isLeaving).map((row) => row.file.key);
  const firstStaying = rows.findIndex((row) => !row.isLeaving);
  return (
    <ul ref={listRef} className="chosen-files" aria-label="Files of this message">
      {rows.map(({ file, isLeaving }, place) => (
        <Row
          key={file.key}
          file={file}
          number={stayingKeys.indexOf(file.key) + 1}
          isAdded={!keysAtStart.has(file.key)}
          isFirst={firstStaying === -1 || place <= firstStaying}
          isLeaving={isLeaving}
          onRemove={() => press(onRemove, file.key)}
          onTryAgain={() => press(onTryAgain, file.key)}
          onClosed={close}
          onFocusMoved={holdBackPresses}
        />
      ))}
    </ul>
  );
}

/**
 * A row that is shown keeps its place, whatever the order of the files is by now. A move would put
 * it, and its alert, in the page again, and slide another Remove under the finger.
 */
function shownRows(before: ShownRow[], files: ChosenFile[]): ShownRow[] {
  const rows = before.map(({ file }) => {
    const now = files.find(({ key }) => key === file.key);
    return now ? { file: now, isLeaving: false } : { file, isLeaving: true };
  });
  const added = files.filter(({ key }) => !before.some(({ file }) => file.key === key));
  return [...rows, ...added.map((file) => ({ file, isLeaving: false }))];
}

/** A focused Remove whose row goes hands the focus to the next one, else to the one before. */
function moveFocusOn(list: HTMLElement, onLastRemoved: () => void) {
  const focused = document.activeElement;
  if (!focused?.matches('.chosen-files-remove')) return;
  const items = Array.from(list.children);
  const at = items.findIndex((item) => item.contains(focused));
  if (!items[at]?.hasAttribute('data-leaving')) return;

  const after = items.slice(at + 1);
  const before = items.slice(0, at).reverse();
  const next = [...after, ...before].find((item) => !item.hasAttribute('data-leaving'));
  const button = next?.querySelector<HTMLElement>('.chosen-files-remove');
  if (button) button.focus({ focusVisible: focused.matches(':focus-visible') });
  else onLastRemoved();
}

type RowProps = {
  file: ChosenFile;
  number: number;
  isAdded: boolean;
  // No gap above: nothing that stays stands over it.
  isFirst: boolean;
  isLeaving: boolean;
  onRemove(): void;
  onTryAgain(): void;
  onClosed(key: string): void;
  onFocusMoved(): void;
};

function Row(props: RowProps) {
  const { file, number, isAdded, isFirst, isLeaving } = props;
  const { onRemove, onTryAgain, onClosed, onFocusMoved } = props;
  const { key, canTryAgain } = file;
  const { removeRef, rememberFocus } = useFocusAfterTryAgain(onFocusMoved);
  const name = withCodes(file.name);
  const { start, end } = nameParts(name);
  // What the server found the file to be counts from then on.
  const isPicture = file.file
    ? file.file.mediaType.startsWith('image/')
    : file.isPicture || file.drawing !== undefined;

  useEffect(() => {
    if (!isLeaving) return;
    const timer = setTimeout(() => onClosed(key), ROW_CLOSES_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [isLeaving, key, onClosed]);

  return (
    <li
      className="chosen-files-item"
      data-added={isAdded || undefined}
      data-first={isFirst || undefined}
      data-leaving={isLeaving || undefined}
      inert={isLeaving}
    >
      <div className="chosen-files-clip">
        <div className="chosen-files-row">
          <div className="chosen-files-words">
            {/* Read as one name, which the two parts that are drawn are not. */}
            <span className="chosen-files-name" dir="ltr" translate="no">
              <span className="visually-hidden">{name}</span>
              <span className="chosen-files-name-start" aria-hidden="true">
                {start}
              </span>
              <span className="chosen-files-name-end" aria-hidden="true">
                {end}
              </span>
            </span>
            <HowItStands file={file} name={name} />
          </div>
          {isPicture && <Picture drawing={file.drawing} fileId={file.file?.id} />}
          <div className="chosen-files-buttons">
            {canTryAgain && (
              <button
                ref={rememberFocus}
                type="button"
                className="quiet-button"
                aria-label={`Try file ${number} again, ${name}`}
                onClick={onTryAgain}
                onKeyDown={ignoreHeldEnter}
              >
                Try again
              </button>
            )}
            <button
              ref={removeRef}
              type="button"
              className="chosen-files-remove"
              aria-label={`Remove file ${number}, ${name}`}
              onClick={onRemove}
              onKeyDown={ignoreHeldEnter}
            >
              Remove
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

/** A focused Try again that goes hands the focus to Remove of its row. */
function useFocusAfterTryAgain(onFocusMoved: () => void) {
  const removeRef = useRef<HTMLButtonElement>(null);
  const lostRef = useRef<{ showedRing: boolean }>(null);

  // React runs what this returns while the button is still in the page.
  const rememberFocus = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement !== button) return;
      lostRef.current = { showedRing: button.matches(':focus-visible') };
    };
  }, []);

  useLayoutEffect(() => {
    const lost = lostRef.current;
    lostRef.current = null;
    if (!lost || document.activeElement !== document.body) return;
    removeRef.current?.focus({ focusVisible: lost.showedRing });
    // The second Enter of two would remove the file.
    onFocusMoved();
  });

  return { removeRef, rememberFocus };
}

// A failure has an element of its own, which is new when it comes, so an alert is said once.
function HowItStands({ file, name }: { file: ChosenFile; name: string }) {
  if (file.state === 'failed') {
    return (
      <span key="failure" className="chosen-files-failure" role={file.isNews ? 'alert' : undefined}>
        <AlertMark />
        {/* An alert is heard away from its row. */}
        {file.isNews && (
          <span className="visually-hidden" translate="no">
            {name}:{' '}
          </span>
        )}
        <span>{file.sentence}</span>
      </span>
    );
  }
  return (
    <span key="state" className="chosen-files-state">
      {stateWords(file)}
    </span>
  );
}

function stateWords({ state, percent, file }: ChosenFile) {
  if (state === 'getting-ready') return 'Getting ready';
  if (state === 'being-checked') return 'Being checked';
  if (state === 'on-its-way') {
    return percent === undefined ? 'On its way' : `On its way, ${percent}%`;
  }
  if (!file) return undefined;
  const [kind, size] = fileWords(file.mediaType, file.sizeBytes).split(', ');
  return (
    <>
      {kind}, <span className="chosen-files-size">{size}</span>
    </>
  );
}

type PictureProps = { drawing?: HTMLCanvasElement; fileId?: string };

/** The square of a picture: the page's drawing of it, else the picture from the server. */
function Picture({ drawing, fileId }: PictureProps) {
  return (
    <span className="chosen-files-picture">
      {drawing ? <Copy drawing={drawing} /> : fileId && <FromServer key={fileId} fileId={fileId} />}
    </span>
  );
}

// A canvas of its own, because an element stands in one place only.
function Copy({ drawing }: { drawing: HTMLCanvasElement }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = drawing.width;
    canvas.height = drawing.height;
    canvas.getContext('2d')?.drawImage(drawing, 0, 0);
  }, [drawing]);

  return <canvas ref={canvasRef} />;
}

function FromServer({ fileId }: { fileId: string }) {
  const [outcome, setOutcome] = useState<'loaded' | 'failed'>();

  if (outcome === 'failed') return null;
  return (
    <img
      src={`/api/files/${fileId}`}
      alt=""
      data-loaded={outcome === 'loaded' || undefined}
      onLoad={() => setOutcome('loaded')}
      onError={() => setOutcome('failed')}
    />
  );
}
