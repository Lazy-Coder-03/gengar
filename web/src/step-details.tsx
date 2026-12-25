import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { detailSentence, readInput, shownInput } from './step-words.ts';
import { TextBlock } from './text-block.tsx';
import type { Answer, ToolCall, WholeToolCall } from './types.ts';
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
  const { name, inputText } = step;
  const input = useMemo(() => inputOf(name, inputText, wholeStep), [name, inputText, wholeStep]);
  const result = wholeResult ?? step.result;

  // How things stand when an answer comes, which can be long after the press.
  const now = useRef({ step, wantsResult: false });
  useEffect(() => {
    now.current = { step, wantsResult: isResultOpen && step.isResultCut };
  });

  async function load() {
    setRead({ isLoading: true, whole: wholeStep });
    let answer = await readStep(step.id);
    let known = wholeStep;
    if (isOfStep(answer, now.current.step)) {
      // Its input stays when a second read fails.
      known = answer.value;
      const isOld = known.status !== now.current.step.status;
      if (isOld && now.current.wantsResult) answer = await readStep(step.id);
    }
    if (isOfStep(answer, now.current.step)) setRead({ isLoading: false, whole: answer.value });
    else setRead({ isLoading: false, whole: known, notice: notLoaded(answer) });
  }

  // One read brings the input and the result.
  function readIfMissing(isMissing: boolean) {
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
              readIfMissing(isInputMissing);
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
              readIfMissing(isResultMissing);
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

function inputOf(name: string, inputText: string, wholeStep: WholeToolCall | undefined) {
  if (wholeStep) return shownInput(name, wholeStep.input);
  const input = readInput(inputText);
  // A cut one is no whole JSON.
  if (input === undefined) return { label: 'Input', text: inputText, notStored: undefined };
  return shownInput(name, input);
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

type GoodAnswer = Extract<Answer<WholeToolCall>, { ok: true }>;

function isOfStep(answer: Answer<WholeToolCall>, step: ToolCall): answer is GoodAnswer {
  if (!answer.ok || answer.value.id !== step.id) return false;
  const { input, status, result } = answer.value;
  if (input === undefined || typeof status !== 'string') return false;
  // Where a part of the result came with the chat, there is a whole one.
  if (result === null) return !(step.isResultCut && status === step.status);
  return typeof result === 'string';
}

// The server's sentences come without a full stop.
function notLoaded(answer: Answer<WholeToolCall>): string {
  if (answer.ok) return 'Not loaded. Press Show all to try again.';
  const { failure } = answer;
  if (failure.kind === 'refused') return `Not loaded. ${failure.sentence}.`;
  return 'Not loaded: no connection to the server. Press Show all to try again.';
}
