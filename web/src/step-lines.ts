import { stepKind } from './step-words.ts';
import type { ToolCall } from './types.ts';

export type StepLine = {
  key: string; // line-<id of its first step>
  as: 'kind' | 'run' | 'allowed';
  steps: ToolCall[];
};

// A run of more lines than this becomes one line, so that many steps never fill the screen.
const MOST_LINES = 3;

/**
 * The lines of one run of steps. The command you allowed is never joined with another step, except
 * where the whole run becomes one line.
 */
export function stepLines(run: ToolCall[], allowedStepIds: ReadonlySet<string>): StepLine[] {
  const lines: StepLine[] = [];
  for (const step of run) {
    const as = allowedStepIds.has(step.id) ? 'allowed' : 'kind';
    const last = lines.at(-1);
    const neighbour = last?.steps.at(-1);
    const joins = as === 'kind' && last?.as === 'kind' && neighbour !== undefined;
    if (joins && stepKind(neighbour.name) === stepKind(step.name)) last.steps.push(step);
    else lines.push({ key: `line-${step.id}`, as, steps: [step] });
  }

  const [first] = lines;
  if (!first || lines.length <= MOST_LINES) return lines;
  return [{ key: first.key, as: 'run', steps: run }];
}
