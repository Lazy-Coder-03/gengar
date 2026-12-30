import { hasWords } from './command-card-state.ts';
import { type ExplanationState, stateAfter } from './explanation-state.ts';
import type { Answer, Api } from './types.ts';

/** The text that came, or how the last try stands. */
export type StepExplanation = { text: string | null; state: ExplanationState | undefined };

type AnswerListener = (stepId: string, answer: Answer<string>) => void;
type StepInLine = { chatId: string | undefined; stepId: string; isAskedAgain: boolean };

export type StepExplanations = ReturnType<typeof createStepExplanations>;

const ON_ITS_WAY: StepExplanation = { text: null, state: { kind: 'on-its-way' } };

/**
 * Asks for the explanations of the steps the owner opens, one at a time. Each first request for a
 * text is paid, so a step is asked for once until the page is reloaded, whatever became of that
 * request, and after that only when the owner asks again.
 */
export function createStepExplanations(explainToolCall: Api['explainToolCall']) {
  // In the order they were opened. The request of each is still to go out.
  let line: StepInLine[] = [];
  let isRequestOut = false;
  // By step id. What became of each step whose request went out.
  const asked = new Map<string, { chatId: string | undefined; explanation: StepExplanation }>();
  let explanations: Record<string, StepExplanation> = {};
  let showChange = () => {};
  let tellAnswer: AnswerListener = () => {};

  function subscribe(listener: () => void) {
    showChange = listener;
    return () => {
      showChange = () => {};
    };
  }

  /** An answer is told to whoever shows a chat now, also when the chat it was asked for was left. */
  function follow(listener: AnswerListener) {
    tellAnswer = listener;
    return () => {
      tellAnswer = () => {};
    };
  }

  function open(chatId: string | undefined, stepId: string) {
    if (asked.has(stepId)) return;
    putInLine({ chatId, stepId, isAskedAgain: false });
  }

  function askAgain(chatId: string | undefined, stepId: string) {
    const state = asked.get(stepId)?.explanation.state;
    if (state === undefined || state.kind === 'on-its-way') return;
    putInLine({ chatId, stepId, isAskedAgain: true });
  }

  function putInLine(step: StepInLine) {
    if (line.some(({ stepId }) => stepId === step.stepId)) return;
    line.push(step);
    askNext();
  }

  /** Nobody looks at the steps still in line any more. Each is as it was before it was put there. */
  function leave() {
    line = [];
    showExplanations();
  }

  /** What came for a chat that is gone is forgotten, and an answer still to come is dropped. */
  function dropChat(goneChatId: string) {
    line = line.filter(({ chatId }) => chatId !== goneChatId);
    for (const [stepId, { chatId }] of asked) {
      if (chatId === goneChatId) asked.delete(stepId);
    }
    showExplanations();
  }

  async function askNext() {
    const next = isRequestOut ? undefined : line.shift();
    if (!next) {
      showExplanations();
      return;
    }
    const { chatId, stepId, isAskedAgain } = next;
    isRequestOut = true;
    asked.set(stepId, { chatId, explanation: ON_ITS_WAY });
    showExplanations();
    const answer = await explainToolCall(stepId, isAskedAgain);
    isRequestOut = false;
    if (asked.has(stepId)) {
      asked.set(stepId, { chatId, explanation: explanationFrom(answer) });
      tellAnswer(stepId, answer);
    }
    askNext();
  }

  function showExplanations() {
    explanations = {};
    for (const [stepId, { explanation }] of asked) explanations[stepId] = explanation;
    for (const { stepId } of line) explanations[stepId] = ON_ITS_WAY;
    showChange();
  }

  return { subscribe, read: () => explanations, follow, open, askAgain, leave, dropChat };
}

function explanationFrom(answer: Answer<string>): StepExplanation {
  if (!answer.ok) return { text: null, state: stateAfter(answer.failure) };
  if (!hasWords(answer.value)) return { text: null, state: { kind: 'none' } };
  return { text: answer.value, state: undefined };
}
