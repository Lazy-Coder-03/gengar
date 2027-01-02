import {
  type KeyboardEvent,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { AlertMark } from './alert-mark.tsx';
import { ALWAYS_ALLOW, AlwaysAllowStep } from './always-allow-step.tsx';
import type { AlwaysAllowStepState } from './always-allow-step-state.ts';
import { CommandBox } from './command-box.tsx';
import {
  allowBlockedSentence,
  alwaysAllowRow,
  cardKind,
  hasWords,
  InLoopRun,
  longCommandSentence,
  timeLimit,
  whyItCannotRun,
  whyItWaits,
} from './command-card-state.ts';
import { DecisionButtons } from './decision-buttons.tsx';
import { Explanation } from './explanation.tsx';
import type { ExplanationState } from './explanation-state.ts';
import type { Command, Decision } from './types.ts';
import { bringIntoView } from './use-counted-press.ts';
import './command-card.css';

// Which of the waiting commands of the chat this is. The index counts from 0.
type Place = { index: number; count: number };

function placeWords({ index, count }: Place) {
  return `Waiting command ${index + 1} of ${count}`;
}

function PlaceAmongWaiting({ index, count }: Place) {
  return (
    <span className="command-card-place">
      <span aria-hidden="true">
        {index + 1} of {count}
      </span>
      <span className="visually-hidden">{placeWords({ index, count })}</span>
    </span>
  );
}

function bringWithStartIntoView(part: HTMLElement | null) {
  bringIntoView(part);
  // The start again, since a browser leaves a part alone that reaches out of the view at both ends.
  bringIntoView(part?.querySelector<HTMLElement>('[data-start]') ?? null);
}

/** For a button that can get the focus while a key is held: only a key that goes down on it counts. */
function useOwnKeysOnly() {
  const hasSpaceDown = useRef(false);

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.repeat) event.preventDefault();
    else hasSpaceDown.current = event.key === ' ';
  }

  // A Space clicks when it comes up.
  function handleKeyUp(event: KeyboardEvent) {
    if (event.key !== ' ') return;
    if (!hasSpaceDown.current) event.preventDefault();
    hasSpaceDown.current = false;
  }

  return { onKeyDown: handleKeyDown, onKeyUp: handleKeyUp };
}

/**
 * Keeps the focus on the card when the part that has it goes. It then goes to the first button of an
 * open step, which is Cancel, or to the button that opens the step.
 */
function useFocusKeptAtStep() {
  const cardRef = useRef<HTMLDivElement>(null);
  const hasLostFocus = useRef(false);

  // React runs what this returns while the part is still in the page.
  const rememberFocusOnRemoval = useCallback((part: HTMLElement | null) => {
    return () => {
      hasLostFocus.current = part?.contains(document.activeElement) === true;
    };
  }, []);

  function focusStep() {
    const card = cardRef.current;
    const button = card?.querySelector<HTMLElement>(
      '.always-allow-step button, .command-card-always',
    );
    (button ?? card)?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (hasLostFocus.current && document.activeElement === document.body) focusStep();
    hasLostFocus.current = false;
  });

  return { cardRef, rememberFocusOnRemoval, focusStep };
}

type CommandCardProps = {
  command: Command;
  place: Place;
  // A reply of the chat runs, or a message is on its way.
  isChatBusy: boolean;
  // The decision about another command of the chat is on its way to the server.
  isOtherDecisionPending: boolean;
  explanation: ExplanationState | undefined;
  onAskExplanation(): void;
  // The decision that is on its way to the server.
  pending: Decision | undefined;
  notice: string | undefined;
  isCommandWhole: boolean;
  onShowWholeCommand(): void;
  alwaysAllowStep: AlwaysAllowStepState;
  onDecide(decision: Decision): void;
};

// A command that waits for a decision, or that waits and can never be allowed.
export function CommandCard(props: CommandCardProps) {
  const { command, place, isChatBusy, pending, notice, isCommandWhole } = props;
  const { alwaysAllowStep: step } = props;
  const { cardRef, rememberFocusOnRemoval, focusStep } = useFocusKeptAtStep();
  const ownKeysOnly = useOwnKeysOnly();
  // Until the box has been measured, nobody can say that the whole command was seen.
  const [isCommandCut, setIsCommandCut] = useState(true);
  const reasonId = useId();
  const warningId = useId();
  const lengthId = useId();
  const kind = cardKind(command);
  const isOneOfSeveral = kind === 'waiting' && place.count > 1;
  const isInRun = useContext(InLoopRun);
  const asker = isInRun ? 'This loop' : 'Gengar';
  const heading = `${asker} ${kind === 'waiting' ? 'wants' : 'wanted'} to run a command`;
  const limit = timeLimit(command.timeout);
  const hasWarning = hasWords(command.warning);
  // What can never be allowed does not wait for anything.
  const reason =
    kind === 'waiting' ? whyItWaits(command.waitsBecause, hasWarning, isInRun) : undefined;
  // What was said of a press on Allow ends with that the command still waits.
  const noticeOfWaiting = command.loopClosed ? undefined : notice;
  const length = longCommandSentence(command.command);
  const explanation = hasWords(command.explanation) ? command.explanation : null;
  const blockedSentence = allowBlockedSentence({
    isChatBusy,
    isOtherDecisionPending: props.isOtherDecisionPending,
    hasExplanation: explanation !== null,
    isCommandCut,
  });

  const canAllow = blockedSentence === undefined;
  const row = alwaysAllowRow({
    isDecisionPending: pending !== undefined,
    blockedSentence,
    canAlwaysAllow: command.canAlwaysAllow,
    isAlwaysAllowed: command.isAlwaysAllowed,
    waitsBecause: command.waitsBecause,
    isInRun,
  });

  function openStep() {
    flushSync(step.open);
    bringWithStartIntoView(cardRef.current?.querySelector('.always-allow-step') ?? null);
  }

  // The safe way out, so it needs no wait.
  function closeStepOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !step.isShown || pending !== undefined) return;
    flushSync(step.close);
    focusStep();
  }

  // Ask again leaves on its press and would take the focus with it.
  function askAgain() {
    cardRef.current?.focus({ preventScroll: true });
    props.onAskExplanation();
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls
    <div
      ref={cardRef}
      className="command-card"
      role="group"
      aria-label={isOneOfSeveral ? `${heading}, ${placeWords(place)}` : heading}
      data-command-id={kind === 'waiting' ? command.id : undefined}
      tabIndex={-1}
      onKeyDown={closeStepOnEscape}
    >
      <div className="command-card-top">
        <h3 className="command-card-heading">{heading}</h3>
        {isOneOfSeveral && <PlaceAmongWaiting {...place} />}
      </div>
      <Explanation
        text={explanation}
        state={props.explanation}
        commandIs="below"
        onAskAgain={askAgain}
      />
      <CommandBox
        command={command.command}
        mostLines={12}
        isWhole={isCommandWhole}
        onShowWhole={props.onShowWholeCommand}
        onCutChange={setIsCommandCut}
      />
      {limit !== undefined && <p className="command-card-sentence">{limit}</p>}
      {reason !== undefined && (
        <p id={reasonId} className="command-card-sentence">
          {reason}
        </p>
      )}
      {hasWarning && (
        <p id={warningId} className="command-card-warning">
          <AlertMark />
          <span className="command-card-words">
            {command.warning}. It could stop or change that service, and this page may depend on it.
          </span>
        </p>
      )}
      {kind === 'waiting' && length !== undefined && (
        <p id={lengthId} className="command-card-length">
          {length}
        </p>
      )}
      {kind === 'waiting' && step.isShown && (
        <AlwaysAllowStep
          key={command.id}
          ref={rememberFocusOnRemoval}
          canAllow={canAllow}
          rowSentence={pending === undefined ? blockedSentence : undefined}
          isPending={pending !== undefined}
          onCancel={step.close}
          onAllow={() => props.onDecide('always-allow')}
        />
      )}
      {kind === 'waiting' && !step.isShown && (
        // New ones after the step, and for another command, so that none takes over a wait.
        <DecisionButtons
          key={command.id}
          canAllow={canAllow}
          // The word in the button tells of the decision that is on its way.
          rowSentence={row.sentence}
          rowButton={
            row.isOffered ? (
              <button
                ref={rememberFocusOnRemoval}
                type="button"
                className="command-card-always"
                onClick={openStep}
                {...ownKeysOnly}
              >
                {ALWAYS_ALLOW}
              </button>
            ) : undefined
          }
          pending={pending === 'always-allow' ? 'allow' : pending}
          // A browser passes over the id of a part that is not there.
          describedBy={`${reasonId} ${warningId} ${lengthId}`}
          deny={{
            words: 'Deny',
            pendingWords: 'Denying',
            onPress: () => props.onDecide('deny'),
          }}
          allow={{
            words: 'Allow',
            pendingWords: 'Allowing',
            onPress: () => props.onDecide('allow'),
          }}
        />
      )}
      {kind === 'cannot-run' && (
        // Told where it answers a press on Allow, and not where the loop ended by itself.
        <p
          className="command-card-sentence"
          role={notice !== undefined && command.loopClosed ? 'alert' : undefined}
        >
          {whyItCannotRun(command)}, so this command cannot be allowed. It has not run.
        </p>
      )}
      {noticeOfWaiting !== undefined && (
        // Another notice is a new element, so it is told, fades in and comes into view as well.
        <p
          key={noticeOfWaiting}
          ref={bringWithStartIntoView}
          className="command-card-notice"
          role="alert"
        >
          <AlertMark />
          <span className="command-card-words">
            <span data-start />
            {noticeOfWaiting}
          </span>
        </p>
      )}
    </div>
  );
}
