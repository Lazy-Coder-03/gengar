import { useId } from 'react';
import { useCountedPress } from './use-counted-press.ts';
import './decision-buttons.css';

type DecisionButtonsProps = {
  canAllow: boolean;
  // Why Allow cannot be pressed.
  rowSentence: string | undefined;
  // The decision that is on its way to the server.
  pending: 'allow' | 'deny' | undefined;
  describedBy: string;
  onDecide(decision: 'allow' | 'deny'): void;
};

// Deny and Allow for one command. Another command needs buttons of its own, by a `key`, or the wait
// would not start again for it.
export function DecisionButtons(props: DecisionButtonsProps) {
  const { canAllow, rowSentence, pending, onDecide } = props;
  const rowId = useId();
  const isPending = pending !== undefined;
  const deny = useCountedPress(!isPending, () => onDecide('deny'));
  const allow = useCountedPress(canAllow && !isPending, () => onDecide('allow'));
  const describedBy = `${props.describedBy} ${rowId}`;

  return (
    <div className="decision-buttons">
      <div className="decision-buttons-row">
        <button
          ref={deny.buttonRef}
          type="button"
          className="decision-buttons-button"
          data-decision="deny"
          aria-disabled={!deny.isReady}
          aria-describedby={describedBy}
          onClick={deny.handleClick}
          onKeyDown={deny.handleKeyDown}
        >
          {pending === 'deny' ? 'Denying' : 'Deny'}
        </button>
        <button
          ref={allow.buttonRef}
          type="button"
          className="decision-buttons-button"
          data-decision="allow"
          aria-disabled={!allow.isReady}
          aria-describedby={describedBy}
          onClick={allow.handleClick}
          onKeyDown={allow.handleKeyDown}
        >
          {pending === 'allow' ? 'Allowing' : 'Allow'}
        </button>
      </div>
      {/* Also there when it is empty, so that nothing moves when a sentence comes or goes. */}
      <p id={rowId} className="decision-buttons-sentence">
        {rowSentence}
      </p>
    </div>
  );
}
