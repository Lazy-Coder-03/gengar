import type { StepLine as Line } from './step-lines.ts';
import { lineWords } from './step-words.ts';
import './step-line.css';

type StepLineProps = {
  line: Line;
  // How many steps are directly under each subagent, by the id of its step.
  stepsUnder: ReadonlyMap<string, number>;
};

/** Says in one line what neighbouring steps did. */
export function StepLine({ line, stepsUnder }: StepLineProps) {
  const [first] = line.steps;
  const words = lineWords(line.steps, line.as, stepsUnder.get(first?.id ?? '') ?? 0);
  return (
    <p className="step-line">
      {words.before}
      {words.tool !== undefined && (
        <span className="step-line-tool" translate="no">
          {words.tool}
        </span>
      )}
      {words.after}
    </p>
  );
}
