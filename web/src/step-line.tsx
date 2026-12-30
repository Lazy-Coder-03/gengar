import type { ReactNode } from 'react';
import { type Explanations, focusNearby, passFocusToOpener, StepDetails } from './step-details.tsx';
import type { StepLine as Line } from './step-lines.ts';
import {
  failedStepsWord,
  type LineWords,
  lineWords,
  stateWord,
  stepSubject,
} from './step-words.ts';
import type { ToolCall } from './types.ts';
import type { useChat } from './use-chat.ts';
import './step-line.css';

type StepLineProps = {
  line: Line;
  // The steps directly under each subagent that have a line, by the id of its step.
  stepsUnder: ReadonlyMap<string, ToolCall[]>;
  allowedStepIds: ReadonlySet<string>; // of the commands the owner allowed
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
  const under = line.steps.flatMap((step) => stepsUnder.get(step.id) ?? []);
  const words = lineWords(line.steps, line.as, under);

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
            <div key={step.id} ref={passFocusToLine}>
              <LineButton isOpen={openRowIds.has(step.id)} onPress={() => onPressRow(step)}>
                {line.as === 'run' ? (
                  <RunRowWords
                    step={step}
                    isAllowed={props.allowedStepIds.has(step.id)}
                    stepsUnder={stepsUnder.get(step.id) ?? []}
                  />
                ) : (
                  <RowWords step={step} stepsUnder={stepsUnder.get(step.id) ?? []} />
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

/** A line that folds or becomes a card gives its focus to another one. */
function passFocusOn(button: HTMLButtonElement) {
  // React runs what this returns while the line that goes is still in the page.
  return () => {
    if (document.activeElement === button) focusNearby(button);
  };
}

/** A row that goes alone gives a focus inside it to the line above the rows. */
function passFocusToLine(row: HTMLDivElement) {
  // React runs this before the same of what the row holds.
  return () => {
    const line = row.parentElement?.previousElementSibling as HTMLElement | null | undefined;
    if (row.contains(document.activeElement)) line?.focus({ preventScroll: true });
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
function RunRowWords(props: { step: ToolCall; isAllowed: boolean; stepsUnder: ToolCall[] }) {
  const { step, isAllowed, stepsUnder } = props;
  const words = lineWords([step], isAllowed ? 'allowed' : 'kind', stepsUnder);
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

function RowWords({ step, stepsUnder }: { step: ToolCall; stepsUnder: ToolCall[] }) {
  const { text, isFromAgent } = stepSubject(step);
  const state = step.status === 'done' ? failedStepsWord(stepsUnder) : stateWord(step.status);
  return (
    <>
      {isFromAgent ? <Subject text={text} /> : text}
      {state !== undefined && <span className="step-line-state">{state}</span>}
    </>
  );
}
