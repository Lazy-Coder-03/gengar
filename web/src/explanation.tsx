import type { ExplanationState } from './explanation-state.ts';
import './explanation.css';

function wordsWithoutText(state: ExplanationState | undefined) {
  if (state === undefined || state.kind === 'on-its-way') return 'The explanation is on its way.';
  if (state.kind === 'none') return 'There is no explanation. Read the command itself.';
  if (state.kind === 'no-answer') {
    return 'There is no explanation: the server did not answer. Read the command itself.';
  }
  return `There is no explanation. ${state.sentence}. Read the command itself.`;
}

function canAskAgain(state: ExplanationState | undefined) {
  if (state === undefined || state.kind === 'on-its-way') return false;
  return state.kind !== 'refused' || state.canAskAgain;
}

type ExplanationProps = {
  text: string | null;
  state: ExplanationState | undefined;
  commandIs: 'below' | 'above';
  onAskAgain(): void;
};

// What a small model says about a command, or why it says nothing.
export function Explanation({ text, state, commandIs, onAskAgain }: ExplanationProps) {
  if (text !== null) {
    return (
      <div className="explanation">
        <p className="explanation-text" dir="auto">
          {text}
        </p>
        <p className="explanation-note">
          Written by a small model. It can be wrong: what counts is the command {commandIs}.
        </p>
      </div>
    );
  }

  return (
    <div className="explanation">
      <p className="explanation-note">{wordsWithoutText(state)}</p>
      {canAskAgain(state) && (
        <button type="button" className="explanation-ask-again" onClick={() => onAskAgain()}>
          Ask again
        </button>
      )}
    </div>
  );
}
