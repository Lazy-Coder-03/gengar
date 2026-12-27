import { useLayoutEffect, useRef } from 'react';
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

/** Told by an explanation that got higher, with the pixels as its `detail`. */
export const EXPLANATION_GREW = 'gengar-explanation-grew';

/** The text comes long after its place was drawn, and the list keeps the place of what is read. */
function useTellGrowth() {
  const explanationRef = useRef<HTMLDivElement>(null);
  const size = useRef({ width: 0, height: 0 });
  // After every render and before the browser paints. In another width the same words have another
  // height, which is no growth.
  useLayoutEffect(() => {
    const explanation = explanationRef.current;
    if (!explanation) return;
    const before = size.current;
    const { width, height } = explanation.getBoundingClientRect();
    size.current = { width, height };
    const grewBy = height - before.height;
    if (width !== before.width || grewBy <= 0) return;
    explanation.dispatchEvent(new CustomEvent(EXPLANATION_GREW, { bubbles: true, detail: grewBy }));
  });
  return explanationRef;
}

type ExplanationProps = {
  text: string | null;
  state: ExplanationState | undefined;
  commandIs: 'below' | 'above';
  onAskAgain(): void;
};

// What a small model says about a command, or why it says nothing.
export function Explanation({ text, state, commandIs, onAskAgain }: ExplanationProps) {
  const explanationRef = useTellGrowth();
  if (text !== null) {
    return (
      <div ref={explanationRef} className="explanation">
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
    <div ref={explanationRef} className="explanation">
      <p className="explanation-note">{wordsWithoutText(state)}</p>
      {canAskAgain(state) && (
        <button type="button" className="explanation-ask-again" onClick={() => onAskAgain()}>
          Ask again
        </button>
      )}
    </div>
  );
}
