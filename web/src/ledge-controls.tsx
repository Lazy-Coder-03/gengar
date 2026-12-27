import { type ChangeEvent, type MouseEvent, memo, useRef } from 'react';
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

type FilesControlProps = {
  // False while the chat loads and when it did not load.
  isLoaded: boolean;
  // Asked before the chooser opens.
  mayAdd(): boolean;
  onChosen(files: File[]): void;
};

/** A press opens the browser's own chooser. It names no types, or a phone would grey out text files. */
export function FilesControl({ isLoaded, mayAdd, onChosen }: FilesControlProps) {
  const chooser = useRef<HTMLInputElement>(null);
  if (!isLoaded) return <span className="ledge-files" data-room="Files" aria-hidden="true" />;

  function openChooser() {
    if (mayAdd()) chooser.current?.click();
  }

  function takeChosen({ currentTarget: input }: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(input.files ?? []);
    // Else the same file, chosen once more after it was removed, would be no change.
    input.value = '';
    if (files.length > 0) onChosen(files);
  }

  return (
    <>
      <button
        type="button"
        className="ledge-files"
        aria-label="Add files"
        onClick={(event) => openFrom(event, openChooser)}
      >
        Files
      </button>
      <input ref={chooser} type="file" multiple hidden onChange={takeChosen} />
    </>
  );
}

/** Undefined when a reply has ended since the last clear and none told the use. */
function fullnessWords({ contextUse, hasEndedReplySinceClear }: ChatFigures): string | undefined {
  if (contextUse) return `${percent(contextUse.tokens, contextUse.limitTokens)} full`;
  return hasEndedReplySinceClear ? undefined : '0% full';
}

function openFrom(event: MouseEvent<HTMLButtonElement>, onOpen: () => void) {
  // Safari gives a pressed button no focus, and what opens gives it back to what had it.
  event.currentTarget.focus();
  onOpen();
}
