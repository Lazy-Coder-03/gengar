import { expect, test } from 'vitest';
import { stepLines } from './step-lines.ts';
import type { ToolCall } from './types.ts';

function steps(...names: string[]): ToolCall[] {
  return names.map((name, index) => ({
    id: String(index + 1),
    parentToolCallId: null,
    name,
    status: 'done',
    textPosition: 0,
    inputText: '{}',
    isInputCut: false,
    result: null,
    isResultCut: false,
  }));
}

/** Each line as its key, what it stands for and the ids of its steps. */
function shown(run: ToolCall[], allowedStepIds: string[] = []): string[] {
  return stepLines(run, new Set(allowedStepIds)).map(
    (line) => `${line.key} ${line.as} ${line.steps.map((step) => step.id).join(',')}`,
  );
}

test('neighbours join and a long run folds', () => {
  expect(shown([])).toEqual([]);
  expect(shown(steps('Bash', 'Bash', 'Read', 'Bash'))).toEqual([
    'line-1 kind 1,2',
    'line-3 kind 3',
    'line-4 kind 4',
  ]);
  expect(shown(steps('Write', 'Edit', 'Skill', 'Skill', 'Other'))).toEqual([
    'line-1 kind 1,2',
    'line-3 kind 3,4',
    'line-5 kind 5',
  ]);
  expect(shown(steps('Bash', 'Read', 'Bash', 'Read'))).toEqual(['line-1 run 1,2,3,4']);
});

test('the command you allowed is a line by itself', () => {
  expect(shown(steps('Bash', 'Bash', 'Bash'), ['2'])).toEqual([
    'line-1 kind 1',
    'line-2 allowed 2',
    'line-3 kind 3',
  ]);
  expect(shown(steps('Bash', 'Bash'), ['1', '2'])).toEqual([
    'line-1 allowed 1',
    'line-2 allowed 2',
  ]);
  expect(shown(steps('Bash', 'Bash', 'Bash', 'Bash'), ['2', '3'])).toEqual(['line-1 run 1,2,3,4']);
});
