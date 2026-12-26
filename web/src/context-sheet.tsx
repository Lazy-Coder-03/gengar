import { memo, useEffect, useId, useRef } from 'react';
import { ChatDialog } from './chat-dialog.tsx';
import type { ContextPart } from './context-rows.ts';
import './ledge-sheet.css';
import './context-sheet.css';

type ContextSheetProps = {
  open: boolean;
  parts: ContextPart[];
  canTryAgain: boolean;
  // Whether the credit is being read.
  isAsking: boolean;
  onTryAgain(): void;
  onClose(): void;
  // Where the focus goes when what had it before is gone.
  focusAfterClose?: () => HTMLElement | null;
};

export const ContextSheet = memo(function ContextSheet(props: ContextSheetProps) {
  const { open, parts, canTryAgain, isAsking, onTryAgain, onClose } = props;
  const closeRef = useRef<HTMLButtonElement>(null);

  // Try again leaves once the credit was read, and would take the focus with it.
  useEffect(() => {
    if (open && !canTryAgain && document.activeElement === document.body) {
      closeRef.current?.focus();
    }
  }, [open, canTryAgain]);

  return (
    <ChatDialog
      open={open}
      label="Context and cost"
      className="ledge-sheet context-sheet"
      focusAfterClose={props.focusAfterClose}
      onClose={onClose}
    >
      <div className="ledge-sheet-head">
        <h2 className="ledge-sheet-heading">Context and cost</h2>
        <button ref={closeRef} type="button" className="ledge-sheet-close" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="context-sheet-parts">
        {parts.map((part) => (
          <Part key={part.heading} part={part} />
        ))}
        {canTryAgain && (
          // Not `disabled`, which would drop the focus while the credit is read.
          <button
            type="button"
            className="quiet-button context-sheet-try"
            aria-disabled={isAsking}
            onClick={() => {
              if (!isAsking) onTryAgain();
            }}
          >
            {isAsking ? 'Loading' : 'Try again'}
          </button>
        )}
      </div>
    </ChatDialog>
  );
});

function Part({ part }: { part: ContextPart }) {
  const headingId = useId();
  return (
    <div>
      <h3 id={headingId} className="context-sheet-heading">
        {part.heading}
      </h3>
      <dl className="context-sheet-rows" aria-labelledby={headingId}>
        {part.rows.map((row) => (
          <div key={row.name} className="context-sheet-row">
            <dt className="context-sheet-name">{row.name}</dt>
            <dd className="context-sheet-value">{row.value}</dd>
          </div>
        ))}
      </dl>
      {part.sentences.map((sentence) => (
        <p key={sentence} className="context-sheet-sentence">
          {sentence}
        </p>
      ))}
    </div>
  );
}
