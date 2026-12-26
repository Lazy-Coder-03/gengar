import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { ChatDialog } from './chat-dialog.tsx';
import './question.css';

type QuestionProps = {
  open: boolean;
  heading: string;
  sentences: string[];
  // What stays as it is, said more quietly.
  aside?: string;
  keepLabel: string;
  actLabel: string;
  onKeep(): void;
  onAct(): void;
  // Where the focus goes when what had it before is gone.
  focusAfterClose?: () => HTMLElement | null;
};

// Asks once before an act that costs money or cannot be taken back, and deletes nothing.
export function Question(props: QuestionProps) {
  const { open, heading, aside } = props;
  const descriptionId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);
  const hasActed = useRef(false);

  useLayoutEffect(() => {
    if (open) hasActed.current = false;
  }, [open]);

  // So that a second Enter changes nothing.
  useEffect(() => {
    if (open) keepRef.current?.focus();
  }, [open]);

  // The act costs money, so a second press that comes before the question has closed counts nowhere.
  function pressAct() {
    if (hasActed.current) return;
    hasActed.current = true;
    props.onAct();
  }

  return (
    <ChatDialog
      open={open}
      label={heading}
      role="alertdialog"
      describedBy={descriptionId}
      focusAfterClose={props.focusAfterClose}
      className="question"
      onClose={props.onKeep}
    >
      <h2 className="question-heading">{heading}</h2>
      <div id={descriptionId}>
        {props.sentences.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
        {aside && <p className="question-aside">{aside}</p>}
      </div>
      <div className="question-buttons">
        <button
          ref={keepRef}
          type="button"
          className="question-button"
          data-act="keep"
          onClick={props.onKeep}
        >
          {props.keepLabel}
        </button>
        <button type="button" className="question-button" data-act="act" onClick={pressAct}>
          {props.actLabel}
        </button>
      </div>
    </ChatDialog>
  );
}
