import type { ReactNode } from 'react';
import { type Explanations, passFocusToOpener, StepDetails } from './step-details.tsx';
import type { StepLine as Line } from './step-lines.ts';
import { type LineWords, lineWords, stateWord, stepSubject } from './step-words.ts';
import type { ToolCall } from './types.ts';
import type { useChat } from './use-chat.ts';
import './step-line.css';

type StepLineProps = {
  line: Line;
  // How many of the steps directly under each subagent have a line, by the id of its step.
  stepsUnder: ReadonlyMap<string, number>;
  alwaysAllowedStepIds: ReadonlySet<string>;
  isOpen: boolean;
  // The steps whose details are open, in a line of several.
  openRowIds: ReadonlySet<string>;
  onPress(): void;
  onPressRow(step: ToolCall): void;
  readStep: ReturnType<typeof useChat>['readStep'];
  explanations?: Explanations;
  // Draws the lines under a step whose details are open. Nothing for a step with none under it.
  drawStepsUnder?(step: ToolCall): ReactNode;
};

/** Says in one line what neighbouring steps did. A press shows the steps themselves. */
export function StepLine(props: StepLineProps) {
  const { line, stepsUnder, isOpen, openRowIds, onPress, onPressRow } = props;
  const [first] = line.steps;
  const words = lineWords(line.steps, line.as, stepsUnder.get(first?.id ?? '') ?? 0);

  function details(step: ToolCall) {
    const isAlwaysAllowed = props.alwaysAllowedStepIds.has(step.id);
    return (
      <StepDetails
        key={step.id}
        step={step}
        isAlwaysAllowed={isAlwaysAllowed}
        readStep={props.readStep}
        explanations={props.explanations}
      >
        {props.drawStepsUnder?.(step)}
      </StepDetails>
    );
  }

  return (
    <>
      <LineButton isOpen={isOpen} onPress={onPress}>
        <Words words={words} />
      </LineButton>
      {isOpen && line.steps.length === 1 && line.steps.map(details)}
      {isOpen && line.steps.length > 1 && (
        <div ref={passFocusToOpener} className="step-line-rows">
          {line.steps.map((step) => (
            <div key={step.id}>
              <LineButton isOpen={openRowIds.has(step.id)} onPress={() => onPressRow(step)}>
                {line.as === 'run' ? (
                  <RunRowWords step={step} stepsUnder={stepsUnder.get(step.id) ?? 0} />
                ) : (
                  <RowWords step={step} />
                )}
              </LineButton>
              {openRowIds.has(step.id) && details(step)}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

type LineButtonProps = { isOpen: boolean; onPress(): void; children: ReactNode };

/**
 * A row that goes alone gives its focus to the line it was opened from. A line that folds gives it to
 * the first of its run, which stays and speaks for all.
 */
function passFocusOn(button: HTMLButtonElement) {
  // React runs what this returns while the line that goes is still in the page.
  return () => {
    if (document.activeElement !== button) return;
    const place = button.closest('.step-line-rows, .step-details-steps, .reply-steps');
    const isRow = place?.matches('.step-line-rows');
    const next = isRow ? place?.previousElementSibling : place?.querySelector('.step-line');
    if (next !== button) (next as HTMLElement | null | undefined)?.focus({ preventScroll: true });
  };
}

function LineButton({ isOpen, onPress, children }: LineButtonProps) {
  return (
    <button
      ref={passFocusOn}
      type="button"
      className="step-line"
      aria-expanded={isOpen}
      onClick={onPress}
    >
      <span className="step-line-words">{children}</span>
      {/* A screen reader is told the state instead. */}
      <span className="step-line-show" aria-hidden="true">
        {isOpen ? 'Hide' : 'Show'}
      </span>
    </button>
  );
}

function Words({ words }: { words: LineWords }) {
  return (
    <>
      {words.before}
      {words.tool !== undefined && (
        <span className="step-line-tool" translate="no">
          {words.tool}
        </span>
      )}
      {words.after}
    </>
  );
}

function Subject({ text }: { text: string }) {
  return (
    <span className="step-line-subject" dir="ltr" translate="no">
      {text}
    </span>
  );
}

/** The line above tells of steps of many kinds, so each row says its own. */
function RunRowWords({ step, stepsUnder }: { step: ToolCall; stepsUnder: number }) {
  const words = lineWords([step], 'kind', stepsUnder);
  const { text, isFromAgent } = stepSubject(step);
  // A noun of the page, or the name of a tool, is in the words already.
  const hasSubject = isFromAgent && words.tool === undefined;
  return (
    <>
      <span className="step-line-kind">
        <Words words={words} />
      </span>
      {hasSubject && <Subject text={text} />}
    </>
  );
}

function RowWords({ step }: { step: ToolCall }) {
  const { text, isFromAgent } = stepSubject(step);
  const state = stateWord(step.status);
  return (
    <>
      {isFromAgent ? <Subject text={text} /> : text}
      {state !== undefined && <span className="step-line-state">{state}</span>}
    </>
  );
}
