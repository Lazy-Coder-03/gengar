import { type MouseEvent, memo } from 'react';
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

  function open(event: MouseEvent<HTMLButtonElement>) {
    // Safari gives a pressed button no focus, and the sheet gives it back to what had it.
    event.currentTarget.focus();
    onOpen();
  }

  const words = choiceWords(choice);
  return (
    <button
      type="button"
      className="ledge-controls-model"
      aria-label={`Model and effort for the next message: ${words}`}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      onClick={open}
    >
      {words}
    </button>
  );
});
