import { useId, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { CommandBox } from './command-box.tsx';
import {
  allowBlockedSentence,
  cardKind,
  hasWords,
  longCommandSentence,
  timeLimit,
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
  onDecide(decision: Decision): void;
};

// A command that waits for a decision, or that waits and can never be allowed.
export function CommandCard(props: CommandCardProps) {
  const { command, place, isChatBusy, pending, notice, isCommandWhole } = props;
  const cardRef = useRef<HTMLDivElement>(null);
  // Until the box has been measured, nobody can say that the whole command was seen.
  const [isCommandCut, setIsCommandCut] = useState(true);
  const reasonId = useId();
  const warningId = useId();
  const lengthId = useId();
  const kind = cardKind(command);
  const isOneOfSeveral = kind === 'waiting' && place.count > 1;
  const heading =
    kind === 'waiting' ? 'Gengar wants to run a command' : 'Gengar wanted to run a command';
  const limit = timeLimit(command.timeout);
  const hasWarning = hasWords(command.warning);
  // What can never be allowed does not wait for anything.
  const reason = kind === 'waiting' ? whyItWaits(command.waitsBecause, hasWarning) : undefined;
  const length = longCommandSentence(command.command);
  const explanation = hasWords(command.explanation) ? command.explanation : null;
  const blockedSentence = allowBlockedSentence({
    isChatBusy,
    isOtherDecisionPending: props.isOtherDecisionPending,
    hasExplanation: explanation !== null,
    isCommandCut,
  });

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
      {kind === 'waiting' && (
        // Another command never takes over the wait of this one's buttons.
        <DecisionButtons
          key={command.id}
          canAllow={blockedSentence === undefined}
          // The word in the button tells of the decision that is on its way.
          rowSentence={pending === undefined ? blockedSentence : undefined}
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
        <p className="command-card-sentence">
          {command.cannotRunMessage}, so this command cannot be allowed. It has not run.
        </p>
      )}
      {notice !== undefined && (
        // Another notice is a new element, so it is told, fades in and comes into view as well.
        <p key={notice} ref={bringIntoView} className="command-card-notice" role="alert">
          <AlertMark />
          <span className="command-card-words">{notice}</span>
        </p>
      )}
    </div>
  );
}
