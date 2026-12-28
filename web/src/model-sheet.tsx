import { type KeyboardEvent, memo, useEffect, useId, useRef, useState } from 'react';
import { ChatDialog } from './chat-dialog.tsx';
import type { Choice, Effort, Model } from './types.ts';
import './ledge-sheet.css';
import './model-sheet.css';

type Option<Value> = { value: Value; name: string };

const MODEL_OPTIONS: Option<Model>[] = [
  { value: 'sonnet', name: 'Sonnet' },
  { value: 'opus', name: 'Opus' },
  { value: 'haiku', name: 'Haiku' },
  { value: 'fable', name: 'Fable' },
];

const EFFORT_OPTIONS: Option<Effort>[] = [
  { value: 'low', name: 'low' },
  { value: 'medium', name: 'medium' },
  { value: 'high', name: 'high' },
  { value: 'xhigh', name: 'xhigh' },
  { value: 'max', name: 'max' },
];

type ModelSheetProps = {
  open: boolean;
  choice: Choice;
  // The group whose chosen option has the focus when the sheet opens.
  startAt: 'model' | 'effort';
  onChoose(choice: Choice): void;
  onClose(): void;
  // Where the focus goes when what had it before is gone.
  focusAfterClose?: () => HTMLElement | null;
};

export const ModelSheet = memo(function ModelSheet(props: ModelSheetProps) {
  const { open, choice, startAt, onChoose, onClose } = props;
  const groupsRef = useRef<HTMLDivElement>(null);

  // The browser starts at Close. This runs after the dialog was shown.
  useEffect(() => {
    if (!open) return;
    const chosen = `[data-group="${startAt}"] [aria-checked="true"]`;
    groupsRef.current?.querySelector<HTMLElement>(chosen)?.focus();
  }, [open, startAt]);

  function chooseModel(model: Model) {
    if (model !== choice.model) onChoose({ ...choice, model });
    onClose();
  }

  function chooseEffort(effort: Effort) {
    if (effort !== choice.effort) onChoose({ ...choice, effort });
    onClose();
  }

  return (
    <ChatDialog
      open={open}
      label="Model and effort"
      className="ledge-sheet model-sheet"
      focusAfterClose={props.focusAfterClose}
      onClose={onClose}
    >
      <div className="ledge-sheet-head">
        <h2 className="ledge-sheet-heading">Model and effort</h2>
        <button type="button" className="ledge-sheet-close" onClick={onClose}>
          Close
        </button>
      </div>
      <div ref={groupsRef}>
        <OptionGroup
          group="model"
          label="Model"
          options={MODEL_OPTIONS}
          chosen={choice.model}
          onPress={chooseModel}
        />
        <OptionGroup
          group="effort"
          label="Effort"
          options={EFFORT_OPTIONS}
          chosen={choice.effort}
          onPress={chooseEffort}
        />
      </div>
    </ChatDialog>
  );
});

// Where a key moves the focus, as a position in the group, and nothing for any other key.
function positionAfterKey(key: string, position: number, count: number): number | undefined {
  if (key === 'ArrowRight' || key === 'ArrowDown') return (position + 1) % count;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (position - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return undefined;
}

type OptionGroupProps<Value> = {
  group: 'model' | 'effort';
  label: string;
  options: Option<Value>[];
  chosen: Value;
  onPress(value: Value): void;
};

function OptionGroup<Value extends string>(props: OptionGroupProps<Value>) {
  const { group, label, options, chosen, onPress } = props;
  const labelId = useId();
  const [focused, setFocused] = useState<Value>();
  // Tab leaves the group from wherever the arrows went, and comes back to the chosen option.
  const tabStop = focused ?? chosen;

  // The arrows only move the focus: a choice closes the sheet.
  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const radios = [...event.currentTarget.querySelectorAll('button')];
    const position = radios.indexOf(event.target as HTMLButtonElement);
    const next = positionAfterKey(event.key, position, radios.length);
    if (next === undefined) return;
    event.preventDefault();
    radios[next]?.focus();
  }

  return (
    <>
      <p id={labelId} className="model-sheet-label">
        {label}
      </p>
      <div
        className="model-sheet-options"
        role="radiogroup"
        aria-labelledby={labelId}
        data-group={group}
        onKeyDown={moveFocus}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
        }}
      >
        {options.map((option) => (
          // A button, not an input: Enter and Space press it, and the arrows choose nothing.
          // biome-ignore lint/a11y/useSemanticElements: see above
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={option.value === chosen}
            tabIndex={option.value === tabStop ? 0 : -1}
            className="model-sheet-option"
            onFocus={() => setFocused(option.value)}
            onClick={() => onPress(option.value)}
          >
            {option.name}
          </button>
        ))}
      </div>
    </>
  );
}
