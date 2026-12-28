import { memo, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { focusTargetWithoutButton } from './chat-menu.tsx';
import { fileWords, nameParts } from './file-words.ts';
import { addressOf, PictureView } from './picture-view.tsx';
import { withCodes } from './shown-characters.ts';
import type { SentFile } from './types.ts';
import './sent-files.css';

type SentFilesProps = {
  files: SentFile[];
  // The page's own small drawing of a picture it has decoded. Without one the server is asked.
  drawingOf?(fileId: string): HTMLCanvasElement | undefined;
};

// The last picture pressed. Its view stays in the page once closed, or it could not fade out.
type LastOpened = {
  file: SentFile;
  opening: number;
  isOpen: boolean;
};

/** The files of a sent message: its pictures, then every other file. */
export const SentFiles = memo(function SentFiles({ files, drawingOf }: SentFilesProps) {
  const pictures = files.filter(isPicture);
  const otherFiles = files.filter((file) => !isPicture(file));
  const [lastOpened, setLastOpened] = useState<LastOpened>();
  // The last picture that loaded in its view, so its message can ask for it again.
  const [loadedId, setLoadedId] = useState<string>();

  function openPicture(file: SentFile, button: HTMLButtonElement) {
    // The view gives the focus back to what had it, and Safari gives a pressed button none. A
    // scroll would move the chat from where the owner was.
    button.focus({ preventScroll: true });
    setLastOpened({ file, opening: (lastOpened?.opening ?? 0) + 1, isOpen: true });
  }

  return (
    <>
      <ul className="sent-files" aria-label="Files">
        {pictures.map((file) => (
          <li
            key={file.id}
            className="sent-files-room"
            data-alone={pictures.length === 1 || undefined}
          >
            <SentPicture
              file={file}
              drawing={drawingOf?.(file.id)}
              hasLoadedInView={loadedId === file.id}
              onOpen={openPicture}
            />
          </li>
        ))}
        {otherFiles.map((file) => (
          <li key={file.id} className="sent-files-row">
            <FileLink file={file} />
          </li>
        ))}
      </ul>
      {/* Outside the chat's list, which would take a key or a wheel in the view as its own and stop
          following the reply. */}
      {lastOpened &&
        createPortal(
          <PictureView
            key={lastOpened.opening}
            file={lastOpened.file}
            open={lastOpened.isOpen}
            // Asked only when the picture is gone, as after Back with the view open.
            focusAfterClose={focusTargetWithoutButton}
            onLoaded={() => setLoadedId(lastOpened.file.id)}
            onClose={() => setLastOpened({ ...lastOpened, isOpen: false })}
          />,
          document.body,
        )}
    </>
  );
});

function isPicture({ mediaType }: SentFile) {
  return mediaType.startsWith('image/');
}

type SentPictureProps = {
  file: SentFile;
  drawing: HTMLCanvasElement | undefined;
  hasLoadedInView: boolean;
  onOpen(file: SentFile, button: HTMLButtonElement): void;
};

type LoadState = 'waiting' | 'there' | 'failed';

/** A picture of a message, which a press opens. */
function SentPicture({ file, drawing, hasLoadedInView, onOpen }: SentPictureProps) {
  const [cannotCopy, setCannotCopy] = useState(false);
  const [load, setLoad] = useState<LoadState>('waiting');
  const [hasAskedAgain, setHasAskedAgain] = useState(false);
  // Once, or a picture that fails here and loads in the view would be asked for without end.
  if (hasLoadedInView && load === 'failed' && !hasAskedAgain) {
    setHasAskedAgain(true);
    setLoad('waiting');
  }
  const name = withCodes(file.name);
  const label = `Picture ${name}`;
  const hasCopy = drawing !== undefined && !cannotCopy;
  const failure = load === 'failed' ? ', did not load' : '';
  return (
    <button
      type="button"
      className="sent-files-open"
      aria-label={`Open picture ${name}${failure}`}
      onClick={(event) => onOpen(file, event.currentTarget)}
    >
      {hasCopy ? (
        <DrawingCopy drawing={drawing} label={label} onFailed={() => setCannotCopy(true)} />
      ) : (
        <LoadedPicture address={addressOf(file)} label={label} load={load} onLoadEnd={setLoad} />
      )}
    </button>
  );
}

type DrawingCopyProps = { drawing: HTMLCanvasElement; label: string; onFailed(): void };

/** A copy, because one canvas cannot stand in the message box and in the message. */
function DrawingCopy({ drawing, label, onFailed }: DrawingCopyProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tellFailed = useEffectEvent(onFailed);

  // Before the browser paints, so that the message rises with its picture.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // A new size also empties the canvas, or a clear picture would be drawn over itself.
    canvas.width = drawing.width;
    canvas.height = drawing.height;
    // A browser short of memory gives none.
    const context = canvas.getContext('2d');
    if (context) context.drawImage(drawing, 0, 0);
    else tellFailed();
  }, [drawing]);

  return <canvas ref={canvasRef} className="sent-files-picture" role="img" aria-label={label} />;
}

type LoadedPictureProps = {
  address: string;
  label: string;
  load: LoadState;
  onLoadEnd(load: LoadState): void;
};

function LoadedPicture({ address, label, load, onLoadEnd }: LoadedPictureProps) {
  if (load === 'failed') {
    return (
      <span className="sent-files-failed" role="img" aria-label={`${label}, did not load`}>
        Did not load
      </span>
    );
  }
  return (
    <img
      className="sent-files-picture"
      data-waiting={load === 'waiting' || undefined}
      src={address}
      alt={label}
      loading="lazy"
      onLoad={() => onLoadEnd('there')}
      onError={() => onLoadEnd('failed')}
    />
  );
}

function FileLink({ file }: { file: SentFile }) {
  const name = withCodes(file.name);
  const { start, end } = nameParts(name);
  const words = fileWords(file.mediaType, file.sizeBytes);
  // The last blank stands between a figure and its unit, and no line ends there.
  const unbrokenWords = words.replace(/ (?=\S+$)/, '\u00a0');
  return (
    <a
      className="sent-files-link"
      href={addressOf(file)}
      download={file.name}
      aria-label={`Save ${name}, ${words}`}
    >
      <span className="sent-files-words">
        <span className="sent-files-name" dir="ltr" translate="no">
          {/* Whole for a screen reader, which would read the drawn parts as two names. */}
          <span className="visually-hidden">{name}</span>
          <span className="sent-files-name-start" aria-hidden="true">
            {start}
          </span>
          <span className="sent-files-name-end" aria-hidden="true">
            {end}
          </span>
        </span>
        <span className="sent-files-size">{unbrokenWords}</span>
      </span>
      <span className="sent-files-save">Save</span>
    </a>
  );
}
