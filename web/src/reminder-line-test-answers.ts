import type { ToolCall } from './types.ts';

const TIME = 'Mon 4 Jan 2027, 09:00';
const NOW = 'Thu 31 Dec 2026, 18:04';
export const NOT_SHOWN = "words not shown: set beside text that is not the owner's";

export const setAnswer = {
  act: 'set',
  id: '7',
  words: 'Call the electrician',
  time: 'Fri 1 Jan 2027, 09:00',
  repeat: null,
  besideOtherText: false,
  devicesOn: 1,
  now: NOW,
};
export const changedAnswer = {
  act: 'changed',
  id: '3',
  words: 'Water the plants',
  time: 'Mon 4 Jan 2027, 10:00',
  repeat: 'Every Monday at 10:00',
  isPaused: false,
  before: { words: 'Water the plants', time: TIME, repeat: 'Every Monday at 09:00' },
  now: NOW,
};
export const deletedAnswer = {
  act: 'deleted',
  id: '5',
  words: 'Post the letter',
  time: TIME,
  repeat: 'Every Monday at 09:00',
  now: NOW,
};

/** A finished step of a reminder tool, whose result is the JSON text of this answer. */
export function reminderStep(
  tool: 'set' | 'change' | 'delete',
  answer: object,
  changes: Partial<ToolCall> = {},
): ToolCall {
  return {
    id: '5',
    parentToolCallId: null,
    name: `mcp__reminders__${tool}`,
    status: 'done',
    textPosition: 1,
    inputText: '{}',
    isInputCut: false,
    result: JSON.stringify(answer),
    isResultCut: false,
    ...changes,
  };
}
