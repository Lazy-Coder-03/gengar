import { type ReactNode, useState } from 'react';
import { detailSentence, readInput, shownInput } from './step-words.ts';
import { TextBlock } from './text-block.tsx';
import type { Failure, ToolCall, WholeToolCall } from './types.ts';
import type { useChat } from './use-chat.ts';
import './step-details.css';

/** What was read of the step from the server. `whole` stays while it is read once more. */
type StepRead = { isLoading: boolean; whole?: WholeToolCall; notice?: string };

type StepDetailsProps = {
  step: ToolCall;
  isAlwaysAllowed: boolean;
  readStep: ReturnType<typeof useChat>['readStep'];
};

/** What one step was given and gave. */
export function StepDetails({ step, isAlwaysAllowed, readStep }: StepDetailsProps) {
  const [read, setRead] = useState<StepRead>({ isLoading: false });
  const [isInputOpen, setIsInputOpen] = useState(false);
  const [isResultOpen, setIsResultOpen] = useState(false);

  const sentence = detailSentence(step, isAlwaysAllowed);
  // The input of a step never changes. Its result does with its status, so one read before is old.
  const wholeStep = read.whole;
  const wholeResult = wholeStep?.status === step.status ? wholeStep.result : null;
  const input = inputOf(step, wholeStep);
  const result = wholeResult ?? step.result;

  async function load() {
    setRead({ isLoading: true, whole: wholeStep });
    const answer = await readStep(step.id);
    if (answer.ok) setRead({ isLoading: false, whole: answer.value });
    else setRead({ isLoading: false, whole: wholeStep, notice: notLoaded(answer.failure) });
  }

  function showAll(isMissing: boolean) {
    // One read brings the input and the result.
    if (isMissing && !read.isLoading) load();
  }

  const isInputMissing = step.isInputCut && wholeStep === undefined;
  const isResultMissing = step.isResultCut && wholeResult === null;

  return (
    <div className="step-details">
      {sentence !== undefined && <p className="step-details-sentence">{sentence}</p>}
      <Part label={input.label}>
        {input.notStored !== undefined ? (
          <p className="step-details-sentence">{input.notStored}</p>
        ) : (
          <TextBlock
            text={input.text}
            isCut={step.isInputCut}
            {...blockState(isInputOpen, isInputMissing, read)}
            onShowAll={() => {
              setIsInputOpen(true);
              showAll(isInputMissing);
            }}
            onShowLess={() => setIsInputOpen(false)}
          />
        )}
      </Part>
      {result === null && step.status === 'running' && (
        <Part label="Result">
          <p className="step-details-sentence">No result yet.</p>
        </Part>
      )}
      {result === '' && (
        <Part label="Result">
          <p className="step-details-sentence">No output.</p>
        </Part>
      )}
      {hasText(result) && (
        <Part label="Result">
          <TextBlock
            text={result}
            isCut={step.isResultCut}
            {...blockState(isResultOpen, isResultMissing, read)}
            onShowAll={() => {
              setIsResultOpen(true);
              showAll(isResultMissing);
            }}
            onShowLess={() => setIsResultOpen(false)}
          />
        </Part>
      )}
    </div>
  );
}

function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="step-details-label">{label}</p>
      {children}
    </div>
  );
}

function hasText(result: string | null): result is string {
  return result !== null && result !== '';
}

function inputOf(step: ToolCall, wholeStep: WholeToolCall | undefined) {
  if (wholeStep) return shownInput(step.name, wholeStep.input);
  const input = readInput(step.inputText);
  // A cut one is no whole JSON.
  if (input === undefined) return { label: 'Input', text: step.inputText, notStored: undefined };
  return shownInput(step.name, input);
}

/** How a block stands that the owner opened or not, and of which a part may still be missing. */
function blockState(isOpen: boolean, isMissing: boolean, read: StepRead) {
  const waits = isOpen && isMissing;
  return {
    isWhole: isOpen && !isMissing,
    isLoading: waits && read.isLoading,
    notice: waits ? read.notice : undefined,
  };
}

// The server's sentences come without a full stop.
function notLoaded(failure: Failure): string {
  if (failure.kind === 'refused') return `Not loaded. ${failure.sentence}.`;
  return 'Not loaded: no connection to the server. Press Show all to try again.';
}
