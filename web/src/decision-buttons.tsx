import { type ReactNode, useId, useLayoutEffect, useRef, useState } from 'react';
import { useCountedPress } from './use-counted-press.ts';
import './decision-buttons.css';

type DecisionButton = {
  words: string;
  // While its press is on its way to the server.
  pendingWords?: string;
  onPress(): void;
};

type DecisionButtonsProps = {
  // At the left end, and waits for nothing.
  deny: DecisionButton;
  // At the right end, and filled.
  allow: DecisionButton;
  canAllow: boolean;
  // A press on Allow that does not count starts its wait anew, as it begins and as it ends.
  allowNeedsPause?: boolean;
  // Such as why Allow cannot be pressed.
  rowSentence: string | undefined;
  // What else can be done, in the place of that sentence.
  rowButton?: ReactNode;
  // The decision that is on its way to the server.
  pending: 'allow' | 'deny' | undefined;
  describedBy: string;
};

function shownWords({ words, pendingWords = words }: DecisionButton, isPending: boolean) {
  return isPending ? pendingWords : words;
}

function isPressKey({ key }: { key: string }) {
  return key === 'Enter' || key === ' ';
}

// Deny and Allow for one command, in the words of the caller. Another command needs buttons of its
// own, by a `key`, or the wait would not start again for it.
export function DecisionButtons(props: DecisionButtonsProps) {
  const { canAllow, rowSentence, pending } = props;
  const rowId = useId();
  const isPending = pending !== undefined;
  const deny = useCountedPress(!isPending, props.deny.onPress);
  // Allow cannot be pressed for a moment, after which its wait begins from the start.
  const [isHeldBack, setIsHeldBack] = useState(false);
  const allow = useCountedPress(canAllow && !isPending && !isHeldBack, props.allow.onPress);
  // The press of the finger or mouse that is down.
  const beganTooEarly = useRef(false);
  useLayoutEffect(() => {
    if (isHeldBack) setIsHeldBack(false);
  }, [isHeldBack]);
  // The name of a button in the row would say nothing about these two.
  const describedBy = props.rowButton ? props.describedBy : `${props.describedBy} ${rowId}`;

  // Also after a press that counts, which starts the wait anew by itself.
  function holdBack() {
    if (props.allowNeedsPause) setIsHeldBack(true);
  }

  function holdBackIfTooEarly() {
    if (beganTooEarly.current) holdBack();
  }

  return (
    <div className="decision-buttons">
      <div className="decision-buttons-row">
        <button
          ref={deny.buttonRef}
          type="button"
          className="decision-buttons-button"
          data-decision="deny"
          data-words={props.deny.words}
          aria-disabled={!deny.isReady}
          aria-describedby={describedBy}
          onClick={deny.handleClick}
          onKeyDown={deny.handleKeyDown}
        >
          {shownWords(props.deny, pending === 'deny')}
        </button>
        <button
          ref={allow.buttonRef}
          type="button"
          className="decision-buttons-button"
          data-decision="allow"
          data-words={props.allow.words}
          aria-disabled={!allow.isReady}
          aria-describedby={describedBy}
          onPointerDown={() => {
            beganTooEarly.current = !allow.isReady;
            holdBackIfTooEarly();
          }}
          // A long press ends without a click on a phone.
          onPointerUp={holdBackIfTooEarly}
          onPointerCancel={holdBackIfTooEarly}
          onClick={(event) => {
            allow.handleClick(event);
            holdBack();
          }}
          onKeyDown={(event) => {
            allow.handleKeyDown(event);
            if (isPressKey(event)) holdBack();
          }}
          onKeyUp={(event) => isPressKey(event) && holdBack()}
        >
          {shownWords(props.allow, pending === 'allow')}
        </button>
      </div>
      {/* Also there when it is empty, so that nothing moves when its contents come or go. */}
      <p id={rowId} className="decision-buttons-sentence">
        {props.rowButton ?? rowSentence}
      </p>
    </div>
  );
}
