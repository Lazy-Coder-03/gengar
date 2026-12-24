import { useId, useState } from 'react';
import { CommandBox } from './command-box.tsx';
import { decidedLine, hasWords, timeLimit } from './command-card-state.ts';
import { Explanation } from './explanation.tsx';
import type { Command, ToolCall } from './types.ts';
import { bringIntoView } from './use-counted-press.ts';
import './decided-command.css';

// Closed at first: the decision is made, and the command itself stays in view.
function StoredExplanation({ text }: { text: string }) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <div className="decided-command-explanation">
      <button
        type="button"
        className="decided-command-explanation-line"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        Explanation
        {/* A screen reader is told the state instead. */}
        <span className="decided-command-show" aria-hidden="true">
          {isOpen ? 'Hide' : 'Show'}
        </span>
      </button>
      {isOpen && (
        // With a text there is no Ask again.
        <Explanation text={text} state={undefined} commandIs="above" onAskAgain={() => {}} />
      )}
    </div>
  );
}

type DecidedCommandProps = {
  command: Command;
  // The step that ran the command, not the one that asked.
  usedBy: ToolCall | undefined;
  isReplyRunning: boolean;
  notice: string | undefined;
  isCommandWhole: boolean;
  onShowWholeCommand(): void;
};

// A command that no longer waits: what was decided, and what is known to have come of it.
export function DecidedCommand(props: DecidedCommandProps) {
  const { command, usedBy, isReplyRunning, notice, isCommandWhole, onShowWholeCommand } = props;
  const headingId = useId();
  const line = decidedLine(command, usedBy, { isReplyRunning, now: new Date() });
  const limit = timeLimit(command.timeout);

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls
    <div className="decided-command" role="group" aria-labelledby={headingId} tabIndex={-1}>
      <h3 id={headingId} className="decided-command-heading">
        <span className="decided-command-decision">{line.decision}</span> {line.outcome}
      </h3>
      {notice !== undefined && (
        <p key={notice} ref={bringIntoView} className="decided-command-notice" role="alert">
          {notice}
        </p>
      )}
      <CommandBox
        command={command.command}
        mostLines={3}
        isWhole={isCommandWhole}
        onShowWhole={onShowWholeCommand}
        onCutChange={() => {}}
      />
      {limit !== undefined && <p className="decided-command-sentence">{limit}</p>}
      {/* The server's sentence comes without a full stop. */}
      {hasWords(command.warning) && <p className="decided-command-warning">{command.warning}.</p>}
      {hasWords(command.explanation) && <StoredExplanation text={command.explanation} />}
    </div>
  );
}
