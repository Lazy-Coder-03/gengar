import { type Ref, useId } from 'react';
import { DecisionButtons } from './decision-buttons.tsx';
import './always-allow-step.css';

/** In the step, and over the list of what was allowed. */
export const WHERE_ALWAYS_ALLOWED = 'in every chat and every run of a loop that has read no code';
export const ALWAYS_ALLOW = 'Always allow this command';

type AlwaysAllowStepProps = {
  ref: Ref<HTMLDivElement>;
  canAllow: boolean;
  // Why Always allow cannot be pressed.
  rowSentence: string | undefined;
  // The decision for always is on its way to the server.
  isPending: boolean;
  onCancel(): void;
  onAllow(): void;
};

/** The second step of Always allow: what it means, and only below that the button that does it. */
export function AlwaysAllowStep(props: AlwaysAllowStepProps) {
  const consequenceId = useId();
  const undoId = useId();

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls
    <div ref={props.ref} className="always-allow-step" role="group" aria-label={ALWAYS_ALLOW}>
      <div className="always-allow-step-texts">
        <p id={consequenceId}>
          <span data-start />
          It runs now, and from then on without asking, {WHERE_ALWAYS_ALLOWED}. This covers exactly
          this text. If it starts a script, the script also runs after it was changed.
        </p>
        <p id={undoId} className="always-allow-step-undo">
          To be asked again, remove it under “Always allowed commands”, below the chat list.
        </p>
      </div>
      <DecisionButtons
        canAllow={props.canAllow}
        allowNeedsPause
        rowSentence={props.rowSentence}
        pending={props.isPending ? 'allow' : undefined}
        describedBy={`${consequenceId} ${undoId}`}
        deny={{ words: 'Cancel', onPress: props.onCancel }}
        allow={{ words: 'Always allow', pendingWords: 'Allowing', onPress: props.onAllow }}
      />
    </div>
  );
}
