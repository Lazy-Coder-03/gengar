import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Explanation } from './explanation.tsx';
import { withCodes } from './shown-characters.ts';
import { detailSentence, readInput, shownInput, stepKind } from './step-words.ts';
import { TextBlock } from './text-block.tsx';
import type { Answer, ToolCall, WholeToolCall } from './types.ts';
import type { useChat } from './use-chat.ts';
import './step-details.css';

// The server takes no longer one for a command that asks. A browser lays out one far longer slowly.
const LONGEST_NOTE = 1_000;
// As many as a text block shows, so that the result stays in sight.
const NOTE_LINES = 12;

/** What was read of the step from the server. `whole` stays while it is read once more. */
type StepRead = { isLoading: boolean; whole?: WholeToolCall; notice?: string };

/** The explanations of the chat's steps, and how the owner asks for one again. */
export type Explanations = Pick<
  ReturnType<typeof useChat>,
  'stepExplanations' | 'askStepExplanation'
>;

type StepDetailsProps = {
  step: ToolCall;
  isAlwaysAllowed: boolean;
  readStep: ReturnType<typeof useChat>['readStep'];
  // Without them a command has no explanation at all.
  explanations?: Explanations;
  // The lines of the steps under this one, if it has any.
  children?: ReactNode;
};

/** Whether there is a command that the server can explain. The first request for it can be paid. */
export function hasExplanation({ name, inputText }: ToolCall): boolean {
  return isExplained(name, inputOf(name, inputText, undefined));
}

/**
 * What one step was given and gave. It stands right after the button that opened it. It never asks
 * for the explanation by itself: only the press that opens it does.
 */
export function StepDetails(props: StepDetailsProps) {
  const { step, isAlwaysAllowed, readStep, explanations, children } = props;
  const detailsRef = useRef<HTMLDivElement>(null);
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

  useLayoutEffect(() => passFocusToOpener(detailsRef.current), []);

  // Ask again leaves on its press and would take the focus with it.
  function askAgain() {
    focusOpener(detailsRef.current);
    explanations?.askStepExplanation(step.id);
  }

  // One read brings the input and the result.
  function readIfMissing(isMissing: boolean) {
    if (isMissing && !read.isLoading) load();
  }

  const isInputMissing = step.isInputCut && wholeStep === undefined;
  const explanation = explanations?.stepExplanations[step.id];
  const isResultMissing = step.isResultCut && wholeResult === null;

  return (
    <div ref={detailsRef} className="step-details">
      {sentence !== undefined && <p className="step-details-sentence">{sentence}</p>}
      {explanations && isExplained(name, input) && (
        <Explanation
          text={explanation?.text ?? null}
          state={explanation?.state}
          commandIs="below"
          onAskAgain={askAgain}
        />
      )}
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
      {input.agentNote !== undefined && (
        <Part label="The agent’s own note">
          {/* A browser that translates the page must not touch the text. */}
          <p className="step-details-note" dir="auto" translate="no">
            {shownNote(input.agentNote)}
          </p>
        </Part>
      )}
      {children !== undefined && (
        <Part label="Its steps">
          <div ref={passFocusToStep} className="step-details-steps">
            {children}
          </div>
        </Part>
      )}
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

function focusOpener(opened: HTMLElement | null) {
  const opener = opened?.previousElementSibling;
  if (opener?.matches('.step-line')) focusStill(opener);
  // Its step became a card, and the button has gone already.
  else if (opened) focusNearby(opened);
}

function focusStill(element: Element | null | undefined) {
  (element as HTMLElement | null | undefined)?.focus({ preventScroll: true });
}

/**
 * Takes the focus from a line that goes to the first other one of its run. With none left, it goes to
 * the step they stand in, or to the list.
 */
export function focusNearby(gone: HTMLElement) {
  const run = gone.closest('.step-details-steps, .reply-steps');
  const lines = [...(run?.querySelectorAll('.step-line') ?? [])];
  const other = lines.find((line) => !gone.contains(line));
  const step = run?.closest('.step-details')?.previousElementSibling;
  focusStill(other ?? step ?? gone.closest('.message-list'));
}

/** What closes gives a focus inside it to the button it was opened with, right before it. */
export function passFocusToOpener(opened: HTMLElement | null) {
  // React runs what this returns while what closes is still in the page.
  return () => {
    if (opened?.contains(document.activeElement)) focusOpener(opened);
  };
}

/** When the last step under a subagent becomes a card, the subagent's own line is what is left. */
function passFocusToStep(steps: HTMLDivElement) {
  return () => {
    if (!steps.contains(document.activeElement)) return;
    focusStill(steps.closest('.step-details')?.previousElementSibling);
  };
}

function isExplained(name: string, input: ReturnType<typeof inputOf>): boolean {
  return stepKind(name) === 'command' && input.notStored === undefined;
}

function shownNote(note: string): string {
  const drawn = withCodes(note.trimEnd());
  const lineEnds = [...drawn.matchAll(/\r\n|[\r\n\u2028\u2029]/g)];
  const lines = drawn.slice(0, lineEnds[NOTE_LINES - 1]?.index);
  const shown = [...lines].slice(0, LONGEST_NOTE).join('');
  if (shown === drawn) return drawn;
  // Right behind a whole line it would read as a part of that line.
  return shown === lines ? `${shown}\n…` : `${shown}…`;
}

function hasText(result: string | null): result is string {
  return result !== null && result !== '';
}

function inputOf(
  name: string,
  inputText: string,
  wholeStep: WholeToolCall | undefined,
): ReturnType<typeof shownInput> {
  if (wholeStep) return shownInput(name, wholeStep.input);
  const input = readInput(inputText);
  // A cut one is no whole JSON.
  if (input === undefined) return { label: 'Input', text: inputText };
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
