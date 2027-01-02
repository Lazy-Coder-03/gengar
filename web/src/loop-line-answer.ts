import type { Unchecked } from './api.ts';
import { isChatId } from './chat-address.ts';
import { readInput } from './step-words.ts';
import type { ToolCall } from './types.ts';

type Kind = 'made' | 'changed' | 'deleted';

/** What a loop was before a change, and only what the change gave anew. */
export type LoopBefore = { name?: string; whenLine?: string; task?: string };

/** The server writes every line. */
export type StoredLoop = {
  kind: Kind;
  id: string;
  name?: string; // without it the words are not shown
  whenLine: string;
  runLine?: string; // of the first or the next run. One that is paused has none
  isPaused?: boolean; // of one that was made or changed
  limitsLine?: string; // of one that was made
  task?: string; // the same, and of one that got another task
  before?: LoopBefore; // of one that was changed
  goneLine?: string; // of one that was deleted
};

/** Of an answer that cannot be read nobody knows what the step did. */
export type LoopOfStep = StoredLoop | 'cut off';

/** As a loop tool stores it. */
type LoopAnswer = {
  kind: Kind;
  id: string;
  name: string;
  whenLine: string;
  firstRunLine: string;
  nextRunLine: string;
  limitsLine: string;
  task: string;
  before: LoopBefore;
  paused: boolean;
  wordsNotShown: boolean;
  goneLine: string;
};

const KINDS = new Map<string, Kind>([
  ['mcp__loops__make', 'made'],
  ['mcp__loops__change', 'changed'],
  ['mcp__loops__delete', 'deleted'],
]);

// The line shows these as words of the page, so no other text may stand in them.
const DAY =
  '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \\d{4,6}';
const TIME = `${DAY}, \\d\\d:\\d\\d`;
const NO_MORE_RUNS = `No more runs\\. Its last day is ${DAY}\\.`;
const WHEN =
  /^(?:Gengar decides|Every hour|Every \d{1,2} (?:minutes|hours)|(?:Every [A-Za-z0-9, ]{1,100}|Monday to Friday) at \d\d:\d\d)$/;
const FIRST_RUN = new RegExp(`^(?:First run ${TIME}|${NO_MORE_RUNS})$`);
const NEXT_RUN = new RegExp(`^(?:Next run ${TIME}|${NO_MORE_RUNS})$`);
const LIMITS = new RegExp(
  `^(?:Haiku|Sonnet|Opus|Fable), at most \\$[\\d,]{1,9}\\.\\d\\d a month, last day ${DAY}$`,
);
const GONE = new RegExp(`^Its runs go with it on ${TIME}\\.$`);

// As the server counts them.
const MOST_CHARACTERS_OF_NAME = 80;
const MOST_CHARACTERS_OF_TASK = 2_000;

/** What the line of a step says. Nothing for a step that has the line of any step. */
export function loopOfStep({ name, status, result }: ToolCall): LoopOfStep | undefined {
  const kind = KINDS.get(name);
  if (!kind) return undefined;
  if (status === 'interrupted') return 'cut off';
  // One can be taken back after it has done its act.
  if (status !== 'done' && status !== 'taken_back') return undefined;
  return readAnswer(kind, readInput(result ?? '')) ?? 'cut off';
}

/** Nothing when a member that the line needs is missing or has another form. */
function readAnswer(kind: Kind, value: unknown): StoredLoop | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const answer: Unchecked<LoopAnswer> = value;
  const { id, whenLine, wordsNotShown } = answer;
  if (answer.kind !== kind || !isChatId(id) || !matches(WHEN, whenLine)) return undefined;
  if (typeof wordsNotShown !== 'boolean') return undefined;

  // An answer can hold words that are not to be shown. They stay behind here.
  const words = wordsNotShown ? {} : wordsOf(kind, answer);
  const lines = linesOf(kind, answer);
  if (!words || !lines) return undefined;
  return { kind, id, whenLine, ...words, ...lines };
}

function wordsOf(
  kind: Kind,
  { name, task, before }: Unchecked<LoopAnswer>,
): Pick<StoredLoop, 'name' | 'task' | 'before'> | undefined {
  if (!isText(name, MOST_CHARACTERS_OF_NAME)) return undefined;
  if (kind === 'deleted') return { name };
  if (kind === 'made') {
    return isText(task, MOST_CHARACTERS_OF_TASK) ? { name, task } : undefined;
  }
  const knownBefore = readBefore(before);
  if (!knownBefore) return undefined;
  if (knownBefore.task === undefined) return { name, before: knownBefore };
  if (!isText(task, MOST_CHARACTERS_OF_TASK)) return undefined;
  return { name, task, before: knownBefore };
}

function readBefore(value: unknown): LoopBefore | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { name, whenLine, task }: Unchecked<LoopBefore> = value;
  if (name !== undefined && !isText(name, MOST_CHARACTERS_OF_NAME)) return undefined;
  if (whenLine !== undefined && !matches(WHEN, whenLine)) return undefined;
  if (task !== undefined && !isText(task, MOST_CHARACTERS_OF_TASK)) return undefined;
  return { name, whenLine, task };
}

function linesOf(
  kind: Kind,
  answer: Unchecked<LoopAnswer>,
): Pick<StoredLoop, 'isPaused' | 'runLine' | 'limitsLine' | 'goneLine'> | undefined {
  const { paused, limitsLine, goneLine } = answer;
  if (kind === 'deleted') return matches(GONE, goneLine) ? { goneLine } : undefined;

  if (typeof paused !== 'boolean') return undefined;
  const runLine = kind === 'made' ? answer.firstRunLine : answer.nextRunLine;
  const form = kind === 'made' ? FIRST_RUN : NEXT_RUN;
  let shownRunLine: string | undefined;
  if (!paused) {
    if (!matches(form, runLine)) return undefined;
    shownRunLine = runLine;
  }
  const pauseAndRunLine = { isPaused: paused, runLine: shownRunLine };
  if (kind === 'changed') return pauseAndRunLine;
  return matches(LIMITS, limitsLine) ? { ...pauseAndRunLine, limitsLine } : undefined;
}

function isText(value: unknown, mostCharacters: number): value is string {
  return typeof value === 'string' && value !== '' && [...value].length <= mostCharacters;
}

function matches(pattern: RegExp, value: unknown): value is string {
  return typeof value === 'string' && pattern.test(value);
}
