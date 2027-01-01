import { isBoolean, type Unchecked } from './api.ts';
import { isChatId } from './chat-address.ts';
import { readInput } from './step-words.ts';
import type { ToolCall } from './types.ts';

/** The sign of a tool for words that are not the owner's, in a chat without such text. */
const WORDS_NOT_SHOWN = "words not shown: set beside text that is not the owner's";

type Act = 'set' | 'changed' | 'deleted';

/** The server puts the time and the repeat in words. Without `words` those are not shown. */
export type Said = { words?: string; time: string; repeat: string | null };

export type StoredReminder = Said & {
  act: Act;
  id: string;
  before?: Said; // of one that was changed
  isPaused?: boolean; // the same. It then comes at no time until the owner resumes it
  besideOtherText?: boolean; // of one that was set
};

/** Of a step that was cut off nobody knows whether it did its act. */
export type ReminderOfStep = StoredReminder | 'cut off';

type SaidByTool = Said & { wordsNotShown?: string };
type ToolAnswer = Omit<StoredReminder, 'before'> &
  SaidByTool & { before?: SaidByTool; devicesOn?: number; now: string };

const ACTS = new Map<string, Act>([
  ['mcp__reminders__set', 'set'],
  ['mcp__reminders__change', 'changed'],
  ['mcp__reminders__delete', 'deleted'],
]);

// Each answer has all of these.
const MEMBERS: Record<Act, string[]> = {
  set: ['act', 'id', 'time', 'repeat', 'besideOtherText', 'devicesOn', 'now'],
  changed: ['act', 'id', 'time', 'repeat', 'isPaused', 'before', 'now'],
  deleted: ['act', 'id', 'time', 'now'],
};
const MEMBERS_OF_BEFORE = ['time', 'repeat'];
// The words, or what stands in their place, and the repeat, without which a deleted one can come.
const MEMBERS_NOT_IN_EACH = ['words', 'wordsNotShown', 'repeat'];

// The line shows these two as words of the page, so no other text may stand in them.
const TIME =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4,6}, \d\d:\d\d$/;
const REPEAT = /^(?:Every [A-Za-z0-9, ]{1,100}|Monday to Friday) at \d\d:\d\d$/;
const MOST_CHARACTERS = 200; // of the words, as the server counts them

/** What the line of a step says. Nothing for a step that has the line of any step. */
export function reminderOfStep({ name, status, result }: ToolCall): ReminderOfStep | undefined {
  const act = ACTS.get(name);
  if (!act) return undefined;
  if (status === 'interrupted' || (status === 'taken_back' && !result)) return 'cut off';
  // One can be taken back after it has done its act.
  if ((status !== 'done' && status !== 'taken_back') || !result) return undefined;

  const answer = knownMembers(act, readInput(result));
  if (!isAnswerOf(act, answer)) return undefined;
  const { id, isPaused, before, besideOtherText } = answer;
  const saidBefore = before && said(before);
  return { act, id, ...said(answer), isPaused, before: saidBefore, besideOtherText };
}

function said({ words, time, repeat = null }: SaidByTool): Said {
  return { words, time, repeat };
}

/** Answers are stored, so an open page can get one of a newer tool, with members it does not know. */
function knownMembers(act: Act, value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const known = [...MEMBERS[act], ...MEMBERS_NOT_IN_EACH];
  return Object.fromEntries(Object.entries(value).filter(([member]) => known.includes(member)));
}

/** With a member missing, or one of another form, a text is no answer of the tool. */
function isAnswerOf(act: Act, answer: unknown): answer is ToolAnswer {
  if (!isSaidWith<ToolAnswer>(MEMBERS[act], answer)) return false;
  if (answer.act !== act || !isChatId(answer.id) || !matches(TIME, answer.now)) return false;
  if (act === 'changed') {
    return isBoolean(answer.isPaused) && isSaidWith<SaidByTool>(MEMBERS_OF_BEFORE, answer.before);
  }
  if (act === 'deleted') return true;
  const { words, besideOtherText, devicesOn } = answer;
  // The words that a tool sets come from its own chat.
  return words !== undefined && isBoolean(besideOtherText) && isCount(devicesOn);
}

/** Whether it has these members and the words, and says the words, the time and the repeat well. */
function isSaidWith<Answer extends SaidByTool>(
  members: string[],
  value: unknown,
): value is Unchecked<Answer> {
  if (typeof value !== 'object' || value === null) return false;
  if (!members.every((member) => Object.hasOwn(value, member))) return false;
  const { words, wordsNotShown, time, repeat = null }: Unchecked<SaidByTool> = value;
  const areNotShown = words === undefined && wordsNotShown === WORDS_NOT_SHOWN;
  const areShown = isWords(words) && wordsNotShown === undefined;
  if (!areShown && !areNotShown) return false;
  return matches(TIME, time) && (repeat === null || matches(REPEAT, repeat));
}

function isWords(value: unknown): boolean {
  return typeof value === 'string' && value !== '' && [...value].length <= MOST_CHARACTERS;
}

function matches(pattern: RegExp, value: unknown): boolean {
  return typeof value === 'string' && pattern.test(value);
}

function isCount(value: unknown): boolean {
  return Number.isInteger(value) && Number(value) >= 0;
}
