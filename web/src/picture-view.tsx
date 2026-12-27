import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ChatDialog } from './chat-dialog.tsx';
import { nameParts } from './file-words.ts';
import { withCodes } from './shown-characters.ts';
import type { SentFile } from './types.ts';
import './picture-view.css';

// A picture that comes sooner than this shows no word on the way.
const LOADING_AFTER_MILLISECONDS = 300;

/** Where the page reads a file of a sent message. */
export function addressOf({ id }: SentFile) {
  return `/api/files/${id}`;
}

type PictureViewProps = {
  file: SentFile;
  open: boolean;
  // Where the focus goes when what had it before is gone.
  focusAfterClose(): HTMLElement | null;
  onLoaded(): void;
  onClose(): void;
};

/** One sent picture over the whole page, as large as the page allows. */
export function PictureView(props: PictureViewProps) {
  const { file, open, focusAfterClose, onLoaded, onClose } = props;
  const closeRef = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  const name = withCodes(file.name);
  const label = `Picture ${name}`;
  const { start, end } = nameParts(name);

  // The dialog has opened by now, with its focus on Save, which stands first.
  useLayoutEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);

  function tryAgain() {
    // Try again leaves the page, and would take the focus with it.
    closeRef.current?.focus();
    setAttempt(attempt + 1);
  }

  return (
    <ChatDialog
      open={open}
      label={label}
      className="picture-view"
      focusAfterClose={focusAfterClose}
      onClose={onClose}
    >
      <ViewedPicture
        key={attempt}
        address={addressOf(file)}
        label={label}
        onLoaded={onLoaded}
        onTryAgain={tryAgain}
      />
      <p className="picture-view-name" dir="ltr" translate="no">
        {/* Whole for a screen reader, which would read the drawn parts as two names. */}
        <span className="visually-hidden">{name}</span>
        <span className="picture-view-name-start" aria-hidden="true">
          {start}
        </span>
        <span className="picture-view-name-end" aria-hidden="true">
          {end}
        </span>
      </p>
      <div className="picture-view-row">
        <a className="picture-view-save" href={addressOf(file)} download={file.name}>
          Save
        </a>
        <button
          ref={closeRef}
          type="button"
          className="quiet-button picture-view-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </ChatDialog>
  );
}

type ViewedPictureProps = {
  address: string;
  label: string;
  onLoaded(): void;
  onTryAgain(): void;
};

/** One request for the picture, and what has come of it. */
function ViewedPicture({ address, label, onLoaded, onTryAgain }: ViewedPictureProps) {
  const [load, setLoad] = useState<'waiting' | 'there' | 'failed'>('waiting');
  const [isSlow, setIsSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), LOADING_AFTER_MILLISECONDS);
    return () => clearTimeout(timer);
  }, []);

  if (load === 'failed') {
    return (
      <div className="picture-view-area">
        <div className="picture-view-state">
          <p className="picture-view-failure" role="alert">
            <AlertMark />
            <span>This picture did not load.</span>
          </p>
          <button type="button" className="quiet-button" onClick={onTryAgain}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="picture-view-area">
      {load === 'waiting' && isSlow && <p className="picture-view-state">Loading</p>}
      <img
        className="picture-view-picture"
        data-waiting={load === 'waiting' || undefined}
        src={address}
        alt={label}
        onLoad={() => {
          setLoad('there');
          onLoaded();
        }}
        onError={() => setLoad('failed')}
      />
    </div>
  );
}
