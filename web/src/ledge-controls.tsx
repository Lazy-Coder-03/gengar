import { type MouseEvent, memo } from 'react';
import type { ChatFigures } from './chat-figures.ts';
import { percent } from './figure-words.ts';
import { choiceWords, FIRST_CHOICE } from './model-choice.ts';
import type { Choice } from './types.ts';
import './ledge.css';

type ModelControlProps = {
  // Missing while the chat is not loaded.
  choice: Choice | undefined;
  isOpen: boolean;
  onOpen(): void;
};

/** The model and effort of the next message. A press opens the sheet that changes them. */
export const ModelControl = memo(function ModelControl(props: ModelControlProps) {
  const { choice, isOpen, onOpen } = props;
  if (!choice) {
    return (
      <span
        className="ledge-controls-model"
        data-room={choiceWords(FIRST_CHOICE)}
        aria-hidden="true"
      />
    );
  }

  const words = choiceWords(choice);
  return (
    <button
      type="button"
      className="ledge-controls-model"
      aria-label={`Model and effort for the next message: ${words}`}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      onClick={(event) => openFrom(event, onOpen)}
    >
      {words}
    </button>
  );
});

type ContextControlProps = {
  // Missing while the chat is not loaded.
  figures: ChatFigures | undefined;
  isOpen: boolean;
  onOpen(): void;
};

/** How full the context is. A press opens the sheet of context and cost. */
export const ContextControl = memo(function ContextControl(props: ContextControlProps) {
  const { figures, isOpen, onOpen } = props;
  // The stylesheet keeps its room in every state.
  if (!figures) return <span className="ledge-controls-context" aria-hidden="true" />;

  const words = fullnessWords(figures);
  return (
    <button
      type="button"
      className="ledge-controls-context"
      aria-label={`Context and cost: ${words ?? 'not known'}`}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      onClick={(event) => openFrom(event, onOpen)}
    >
      {words ?? 'Context'}
    </button>
  );
});

/** Undefined when a reply has ended since the last clear and none told the use. */
function fullnessWords({ contextUse, hasEndedReplySinceClear }: ChatFigures): string | undefined {
  if (contextUse) return `${percent(contextUse.tokens, contextUse.limitTokens)} full`;
  return hasEndedReplySinceClear ? undefined : '0% full';
}

function openFrom(event: MouseEvent<HTMLButtonElement>, onOpen: () => void) {
  // Safari gives a pressed button no focus, and the sheet gives it back to what had it.
  event.currentTarget.focus();
  onOpen();
}
