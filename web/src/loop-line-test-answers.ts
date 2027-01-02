import type { ToolCall } from './types.ts';

// The server writes every line of these, and the page makes none.
export const madeAnswer = {
  kind: 'made',
  id: '7',
  name: 'Free disk space',
  whenLine: 'Every 3 hours',
  firstRunLine: 'First run Fri 1 Jan 2027, 10:20',
  limitsLine: 'Haiku, at most $5.00 a month, last day Sun 31 Jan 2027',
  task: 'Look how full the disk is.',
  paused: false,
  wordsNotShown: false,
};
export const changedAnswer = {
  kind: 'changed',
  id: '3',
  name: 'Free disk space',
  whenLine: 'Every Monday at 09:00',
  nextRunLine: 'Next run Mon 4 Jan 2027, 09:00',
  limitsLine: 'Haiku, at most $5.00 a month, last day Sun 31 Jan 2027',
  task: 'Name the largest folder.',
  before: { name: 'Disk', whenLine: 'Every 3 hours', task: 'Look how full the disk is.' },
  paused: false,
  wordsNotShown: false,
};
export const deletedAnswer = {
  kind: 'deleted',
  id: '5',
  name: 'Free disk space',
  whenLine: 'Every 3 hours',
  goneLine: 'Its runs go with it on Fri 8 Jan 2027, 10:20.',
  paused: false,
  wordsNotShown: false,
};

/** A finished step of a loop tool, whose result is the JSON text of this answer. */
export function loopStep(
  tool: 'make' | 'change' | 'delete',
  answer: object,
  changes: Partial<ToolCall> = {},
): ToolCall {
  return {
    id: '5',
    parentToolCallId: null,
    name: `mcp__loops__${tool}`,
    status: 'done',
    textPosition: 1,
    inputText: '{}',
    isInputCut: false,
    result: JSON.stringify(answer),
    isResultCut: false,
    ...changes,
  };
}
