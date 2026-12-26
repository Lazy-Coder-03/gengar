import { memo, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { fileWords, nameParts } from './file-words.ts';
import { withCodes } from './shown-characters.ts';
import type { SentFile } from './types.ts';
import './sent-files.css';

type SentFilesProps = {
  files: SentFile[];
  // The page's own small drawing of a picture it has decoded. Without one the server is asked.
  drawingOf?(fileId: string): HTMLCanvasElement | undefined;
};

/** The files of a sent message: its pictures, then every other file. */
export const SentFiles = memo(function SentFiles({ files, drawingOf }: SentFilesProps) {
  const pictures = files.filter(isPicture);
  const otherFiles = files.filter((file) => !isPicture(file));
  return (
    <ul className="sent-files" aria-label="Files">
      {pictures.map((file) => (
        <li
          key={file.id}
          className="sent-files-room"
          data-alone={pictures.length === 1 || undefined}
        >
          <SentPicture file={file} drawing={drawingOf?.(file.id)} />
        </li>
      ))}
      {otherFiles.map((file) => (
        <li key={file.id} className="sent-files-row">
          <FileLink file={file} />
        </li>
      ))}
    </ul>
  );
});

function isPicture({ mediaType }: SentFile) {
  return mediaType.startsWith('image/');
}

function addressOf({ id }: SentFile) {
  return `/api/files/${id}`;
}

type SentPictureProps = { file: SentFile; drawing: HTMLCanvasElement | undefined };

function SentPicture({ file, drawing }: SentPictureProps) {
  const [cannotCopy, setCannotCopy] = useState(false);
  const label = `Picture ${withCodes(file.name)}`;
  if (drawing && !cannotCopy) {
    return <DrawingCopy drawing={drawing} label={label} onFailed={() => setCannotCopy(true)} />;
  }
  return <LoadedPicture address={addressOf(file)} label={label} />;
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

type LoadedPictureProps = { address: string; label: string };

function LoadedPicture({ address, label }: LoadedPictureProps) {
  const [state, setState] = useState<'waiting' | 'there' | 'failed'>('waiting');
  if (state === 'failed') {
    return (
      <span className="sent-files-failed" role="img" aria-label={`${label}, did not load`}>
        Did not load
      </span>
    );
  }
  return (
    <img
      className="sent-files-picture"
      data-waiting={state === 'waiting' || undefined}
      src={address}
      alt={label}
      loading="lazy"
      onLoad={() => setState('there')}
      onError={() => setState('failed')}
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
