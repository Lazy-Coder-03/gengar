// Measures how well the made-up year and the added facts are searched with the real meaning model,
// and by words alone. It chooses the match limits on the tuning part and writes them with the report.
// `--in-use` asks the tuning part with the limits in use and writes the measured part of the report.
// `--held-out` asks the held-out part, once, and adds its result to the report. `--vectors <file>` keeps
// the vectors of the stored texts from one run to the next.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cpus, loadavg, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type { Pool } from 'pg';
import { createMeaningClient, MEANING_WAIT_MILLISECONDS } from '../meaning-client.ts';
import type { Embedder, Memory } from '../memory.ts';
import { MATCH_LIMITS, type MatchLimits } from '../memory-match-limits.ts';
import {
  type Candidate,
  candidatesForMessage,
  createMemorySearch,
  matching,
  notesFrom,
} from '../memory-search.ts';
import { contentWords } from '../memory-words.ts';
import { applyMigrations } from '../migrate.ts';
import { createTestSchema } from '../test-database.ts';
import { ADDED_FACTS } from './added-facts.ts';
import { loadYear } from './load.ts';
import {
  HELD_OUT_LONG_MESSAGES,
  HELD_OUT_LONG_QUESTIONS,
  TUNING_LONG_MESSAGES,
  TUNING_LONG_QUESTIONS,
} from './long-messages.ts';
import {
  HELD_OUT_NO_MEMORY_MESSAGES,
  HELD_OUT_QUESTIONS,
  type Language,
  type Message,
  type Question,
  TUNING_NO_MEMORY_MESSAGES,
  TUNING_QUESTIONS,
} from './questions.ts';
import { TUNING_NAME_MESSAGES, TUNING_SUBJECT_WORD_MESSAGES } from './subject-words.ts';
import { HELD_OUT_SUBJECT_WORD_MESSAGES } from './subject-words-held-out.ts';
import {
  ANSWERS,
  CHANGED_ANSWERS,
  CHANGED_FACTS,
  madeUpYear,
  OLD_ANSWERS,
  SAVES,
  TOPICS,
  YEAR_END,
  YEAR_START,
} from './year.ts';

const REPO = join(import.meta.dirname, '../../..');
const LIMITS_FILE = join(REPO, 'server/src/memory-match-limits.ts');
const REPORT_FILE = join(REPO, 'docs/research/memory-lookup.md');
const TITLE = '# How well the memory lookup finds what was saved';
/**
 * What stands between the title and this line is written by hand, and a new run keeps it. A held-out
 * asking replaces all from the first line there that starts with "Not reached:".
 */
export const MEASURED_HEADING = '## The measurement';
export const HELD_OUT_HEADING = '## The held-out part';
/** From this line on the report is written by hand, and a new run keeps it. */
export const KEPT_HEADING = '## The rule of the lookup';

const SEED = 1;
const SESSION = 'measure';
const MOST_NOTES = 8;
const LOOKUP_TARGET_MILLISECONDS = 200;
const ANSWERS_TARGET = 45;
/** Tuning questions that the rules before rare words were asked, and how many they answered without the model. */
const BASE_LINE_QUESTIONS = new Set(TUNING_QUESTIONS.slice(0, 110));
const BASE_LINE_ANSWERS_BY_WORDS = 50;
const STARTS = 3;
const START_WAIT_MILLISECONDS = 60_000;
// The short ones hold at most 8 content words, and the long ones 12 to 24.
const FEWEST_WORDS_OF_LONG = 12;
const SAMPLE_SIZES = [5, 9, 12, 20, 50];
/** Beside the year itself, for the words and names that are subjects. */
const COLLECTION_SIZES = [50, 200, 1_000, 2_000];
/** Each of them is the subject of at least two memories of a collection. The names stand first, since a
 * memory about one also has a word among its subjects. */
const ASKED_SUBJECTS = [
  ...TUNING_NAME_MESSAGES.map(({ subject }) => subject),
  ...new Set(TOPICS.map(({ area }) => area)),
];
export const FIRST_RULE_MESSAGES = 51;
/** How many of the messages for tuning got no note and got their name, by the rule of commit 3fd253b.
 * It was asked the first 51 messages with a subject word, so shares are compared and not counts. */
export const FIRST_RULE: SubjectCounts[] = [
  { among: '50', quiet: 47, found: 15 },
  { among: '200', quiet: 46, found: 15 },
  { among: '1,000', quiet: 44, found: 17 },
  { among: '2,000', quiet: 44, found: 17 },
  { among: 'the year', quiet: 39, found: 18 },
];
const ALL_TUNING = {
  questions: [...TUNING_QUESTIONS, ...TUNING_LONG_QUESTIONS],
  others: [...TUNING_NO_MEMORY_MESSAGES, ...TUNING_LONG_MESSAGES],
};
const ALL_HELD_OUT = {
  questions: [...HELD_OUT_QUESTIONS, ...HELD_OUT_LONG_QUESTIONS],
  others: [...HELD_OUT_NO_MEMORY_MESSAGES, ...HELD_OUT_LONG_MESSAGES],
  subjectWords: HELD_OUT_SUBJECT_WORD_MESSAGES,
};
const KINDS = [
  'a name, changed fact of the year',
  'a name, eleven months old fact of the year',
  'a name, the rest of the year',
  'a name, added fact',
  'everyday, added fact',
] as const;
const FORMS: Question['form'][] = ['as written', 'respelled', 'no shared word'];
const LANGUAGES: Language[] = ['english', 'hindi', 'bengali'];

/** Every combination of these is scored. A list of one value holds what is set for another reason. */
export const GRID: { [Name in keyof MatchLimits]: number[] } = {
  // The year has hardly any respelled word. Two pairs decide it: "khaana" is like "khana" (0.625),
  // while "baba" is not like "babar" (0.571).
  wordLikeness: [0.6],
  rareWordWeight: [0.05, 0.1, 0.15],
  matchScore: [0.65, 0.7, 0.75, 0.8],
  weightForEachWord: [0.35, 0.4, 0.45],
  // These two are set by hand, for the reasons in "The rule of the lookup" of the report.
  enoughWordWeight: [1.7],
  subjectMatchScore: [0.45, 0.5, 0.55, 0.6],
  subjectRarity: [0.3],
  meaningAlone: [0.45, 0.5, 0.55, 0.6],
  meaningGap: [0.05, 0.08, 0.11],
  // Without any, equal matches come in the order they were saved, which flatters the year.
  strengthWeight: [0.01, 0.03, 0.1],
};

export type AskedQuestion = { question: Question; answerId: string; givenIds: string[] };
export type AskedOther = { message: Message; givenIds: string[] };
export type Asked = { questions: AskedQuestion[]; others: AskedOther[] };
/** The same questions and messages, once with the model and once as while it is down. */
export type BothWays = { withModel: Asked; wordsAlone: Asked };
/** Of the messages for tuning with a word that is a subject: those without a note, and the names found. */
export type SubjectCounts = { among: string; quiet: number; found: number };
/** What one step of the grid gives: all memories, the samples around an answer, and the subjects. */
export type Step = { all: Asked; samples: Asked[]; subjects: SubjectCounts[] };
export type TuningPart = { withModel: Step; wordsAlone: Step };

export type Miss = {
  question: Question;
  /** Closeness of the answer to the question in meaning. */
  meaning: number;
  /** 1 when no current memory is closer. */
  place: number;
  /** What the lookup compared. Undefined when the answer was not among the candidates. */
  compared: Pick<Candidate, 'sharedWords'> | undefined;
  isMatch: boolean;
  notes: number;
  isFoundByWords: boolean;
};

export type HeldOutPart = BothWays & {
  limits: MatchLimits;
  setting: string;
  /** The messages with a word that is also a subject. None of them needs a memory. */
  subjectWords: { withModel: AskedOther[]; wordsAlone: AskedOther[] };
  misses: Miss[];
  lookupMilliseconds: number[];
  firstLookups: { milliseconds: number; byMeaning: boolean }[];
  loadLines: string[];
};

const isHit = ({ answerId, givenIds }: AskedQuestion) => givenIds.includes(answerId);
const isQuiet = ({ givenIds }: AskedOther) => givenIds.length === 0;

const shareOf = <Item>(items: Item[], isGood: (item: Item) => boolean) =>
  items.filter(isGood).length / items.length;

const isLong = ({ text }: Message) => contentWords(text).size >= FEWEST_WORDS_OF_LONG;

function ofLength({ questions, others }: Asked, wantsLong: boolean): Asked {
  return {
    questions: questions.filter(({ question }) => isLong(question) === wantsLong),
    others: others.filter(({ message }) => isLong(message) === wantsLong),
  };
}

/**
 * The mean of ten shares. Eight are questions with their answer and other messages without a note, each
 * for short and for long ones, among all memories and among the samples. Two are the messages with a word
 * that is also a subject and no note, and the names found, over the year and the collections of it.
 */
export function scoreOf({ all, samples, subjects }: Step): number {
  const ofSamples = {
    questions: samples.flatMap(({ questions }) => questions),
    others: samples.flatMap(({ others }) => others),
  };
  const parts = [false, true].flatMap((wantsLong) => [
    ofLength(all, wantsLong),
    ofLength(ofSamples, wantsLong),
  ]);
  const shares = parts.flatMap(({ questions, others }) => [
    shareOf(questions, isHit),
    shareOf(others, isQuiet),
  ]);
  const mostQuiet = subjects.length * TUNING_SUBJECT_WORD_MESSAGES.length;
  const mostFound = subjects.length * TUNING_NAME_MESSAGES.length;
  shares.push(subjects.reduce((sum, { quiet }) => sum + quiet, 0) / mostQuiet);
  shares.push(subjects.reduce((sum, { found }) => sum + found, 0) / mostFound);
  return shares.reduce((sum, share) => sum + share, 0) / shares.length;
}

/** Where the rule loses a name that the first one found, or many of the messages it kept quiet. */
export function lossesAgainstFirst(subjects: SubjectCounts[]): string[] {
  const losses: string[] = [];
  for (const first of FIRST_RULE) {
    const counts = subjects.find(({ among }) => among === first.among);
    if (!counts) throw new Error(`Nothing was asked among ${first.among}`);
    const { among, found, quiet } = counts;
    if (found < first.found)
      losses.push(`${found} names among ${among}, and ${first.found} before`);
    const share = quiet / TUNING_SUBJECT_WORD_MESSAGES.length;
    if (share < (0.9 * first.quiet) / FIRST_RULE_MESSAGES) {
      losses.push(
        `${quiet} of ${TUNING_SUBJECT_WORD_MESSAGES.length} quiet messages among ${among}, and ${first.quiet} of ${FIRST_RULE_MESSAGES} before`,
      );
    }
  }
  return losses;
}

export function refuseWorseThanFirst(subjects: SubjectCounts[]): void {
  const losses = lossesAgainstFirst(subjects);
  if (losses.length > 0) throw new Error(`Worse than the first rule: ${losses.join('; ')}.`);
}

/** Each step of the grid as places in its lists. */
function* placesIn(lengths: number[]): Generator<number[]> {
  const [first, ...rest] = lengths;
  if (first === undefined) {
    yield [];
    return;
  }
  for (let place = 0; place < first; place += 1) {
    for (const others of placesIn(rest)) yield [place, ...others];
  }
}

/**
 * The combination with the best score of those that are not worse than the first rule. Among equals the one whose neighbours, a step away in one
 * number, score best on average, since a small set of questions tells little about an edge. Then the
 * one that gave fewer notes to the questions, then the first.
 */
export async function chooseLimits(
  grid: typeof GRID,
  ask: (limits: MatchLimits) => Promise<Step>,
): Promise<MatchLimits> {
  const names = Object.keys(grid) as (keyof MatchLimits)[];
  type Tried = { limits: MatchLimits; score: number; notes: number; subjects: SubjectCounts[] };
  const tried = new Map<string, Tried>();
  for (const places of placesIn(names.map((name) => grid[name].length))) {
    const entries = names.map((name, index) => [name, grid[name][places[index] as number]]);
    const limits = Object.fromEntries(entries) as MatchLimits;
    const step = await ask(limits);
    const notes = step.all.questions.reduce((sum, { givenIds }) => sum + givenIds.length, 0);
    tried.set(places.join(), { limits, score: scoreOf(step), notes, subjects: step.subjects });
  }

  const allowed = [...tried.entries()].filter(
    ([, { subjects }]) => lossesAgainstFirst(subjects).length === 0,
  );
  if (allowed.length === 0) throw new Error('Every combination is worse than the first rule.');
  const bestScore = Math.max(...allowed.map(([, { score }]) => score));
  const best = allowed
    .filter(([, { score }]) => score === bestScore)
    .map(([key, one]) => ({ ...one, around: averageAround(key.split(',').map(Number)) }));
  best.sort((one, other) => other.around - one.around || one.notes - other.notes);
  return (best[0] as (typeof best)[number]).limits;

  function averageAround(places: number[]): number {
    const scores: number[] = [];
    for (const [index, place] of places.entries()) {
      for (const step of [-1, 1]) {
        const neighbour = tried.get(places.with(index, place + step).join());
        if (neighbour) scores.push(neighbour.score);
      }
    }
    return scores.reduce((sum, score) => sum + score, 0) / scores.length;
  }
}

/** A better number may lie beyond the end of a list, so the report says where one was chosen. */
export function choicesAtAnEdge(grid: typeof GRID, limits: MatchLimits): string[] {
  const names = Object.keys(grid) as (keyof MatchLimits)[];
  return names
    .filter((name) => grid[name].length > 1)
    .filter((name) => limits[name] === grid[name][0] || limits[name] === grid[name].at(-1))
    .map((name) => `\`${name}\` ${limits[name]}`);
}

/** Nothing else matters when a memory that no longer holds was given. */
export function refuseReplaced({ questions, others }: Asked, replacedIds: Set<string>): void {
  const wrong = [...questions, ...others].flatMap(({ givenIds }) =>
    givenIds.filter((id) => replacedIds.has(id)),
  );
  if (wrong.length > 0) throw new Error(`Replaced memories were given: ${wrong.join(', ')}`);
}

export function kindOf({ key }: Question): (typeof KINDS)[number] {
  const fact = ADDED_FACTS.find((added) => added.key === key);
  if (fact) return fact.about === 'name' ? 'a name, added fact' : 'everyday, added fact';
  const place = ANSWERS.findIndex((answer) => answer.key === key);
  if (place === -1) throw new Error(`No fact has the key ${key}`);
  if (place < CHANGED_ANSWERS) return 'a name, changed fact of the year';
  if (place < CHANGED_ANSWERS + OLD_ANSWERS) return 'a name, eleven months old fact of the year';
  return 'a name, the rest of the year';
}

export function causeOf({ compared, isMatch, notes, place }: Miss): string {
  if (compared === undefined && place === 1) {
    return 'index: the nearest of all, but the vector index did not return it, nor is it among the best by words';
  }
  if (compared === undefined) {
    return 'no candidate: not among the 20 nearest by either vector, nor among the best by words';
  }
  if (!isMatch && compared.sharedWords === 0) {
    return 'meaning alone: shares no word, and is not close enough or does not stand out';
  }
  if (!isMatch) return 'word rule: the shared words, with its meaning, are not enough';
  if (notes < MOST_NOTES) return 'token estimate: it matches, and fewer than 8 notes were given';
  return 'crowded out: it matches, and 8 others came first';
}

function median(numbers: number[]): number {
  return numbers.toSorted((one, other) => one - other)[Math.floor(numbers.length / 2)] as number;
}

const whole = (milliseconds: number) => Math.round(milliseconds).toLocaleString('en');

const hitsOf = ({ questions }: Asked) => questions.filter(isHit).length;
const quietOf = ({ others }: Asked) => others.filter(isQuiet).length;
const countOf = <Item>(items: Item[], isGood: (item: Item) => boolean) =>
  `${items.filter(isGood).length} of ${items.length}`;

type Group = { name: string; isIn: (question: Question) => boolean };

/** The groups that hold one of the questions. */
function groupsOf(questions: Question[]): Group[] {
  const groups: Group[] = [{ name: 'all', isIn: () => true }];
  for (const kind of KINDS) {
    groups.push({ name: `about: ${kind}`, isIn: (question) => kindOf(question) === kind });
  }
  for (const form of FORMS) {
    groups.push({ name: `form: ${form}`, isIn: (question) => question.form === form });
  }
  for (const language of LANGUAGES) {
    groups.push({
      name: `language: ${language}`,
      isIn: (question) => question.language === language,
    });
  }
  return groups.filter(({ isIn }) => questions.some(isIn));
}

/** The tables of the short and of the long messages. */
export function resultLines({ withModel, wordsAlone }: BothWays): string[] {
  return [false, true].flatMap((wantsLong) => [
    `Messages of ${wantsLong ? '12 to 24' : 'up to 8'} content words, over the year with the added facts:`,
    '',
    ...tableLines(ofLength(withModel, wantsLong), ofLength(wordsAlone, wantsLong)),
    '',
  ]);
}

/** Answers among the notes and quiet messages, each with the model and by words alone. */
function tableLines(withModel: Asked, wordsAlone: Asked): string[] {
  const groups = groupsOf(withModel.questions.map(({ question }) => question));
  const row = ({ name, isIn }: Group) => {
    const ofModel = withModel.questions.filter(({ question }) => isIn(question));
    const ofWords = wordsAlone.questions.filter(({ question }) => isIn(question));
    return `| ${name} | ${countOf(ofModel, isHit)} | ${countOf(ofWords, isHit)} |`;
  };
  const notes = withModel.questions.map(({ givenIds }) => givenIds.length);
  const lost = withModel.questions.filter(
    (asked, place) => !isHit(asked) && isHit(wordsAlone.questions[place] as AskedQuestion),
  );
  return [
    '| Questions with their answer among the notes | With the model | By words alone |',
    '|---|---|---|',
    ...groups.map(row),
    `| other messages without a note | ${countOf(withModel.others, isQuiet)} | ${countOf(wordsAlone.others, isQuiet)} |`,
    '',
    `- With the model a question got ${Math.min(...notes)} to ${Math.max(...notes)} notes, ${median(notes)} in the middle.`,
    `- Answers that words alone give and the lookup with the model does not: ${lost.length}.`,
  ];
}

function tuningLines(tuning: TuningPart): string[] {
  const rows = [false, true].flatMap((wantsLong) =>
    SAMPLE_SIZES.map((size, place) => {
      const model = ofLength(tuning.withModel.samples[place] as Asked, wantsLong);
      const words = ofLength(tuning.wordsAlone.samples[place] as Asked, wantsLong);
      return `| ${size} | ${wantsLong ? 'long' : 'short'} | ${countOf(model.questions, isHit)} | ${countOf(words.questions, isHit)} | ${countOf(model.others, isQuiet)} | ${countOf(words.others, isQuiet)} |`;
    }),
  );
  const { withModel, wordsAlone } = tuning;
  return [
    ...resultLines({ withModel: withModel.all, wordsAlone: wordsAlone.all }),
    'Among small collections, each drawn by seed around the answer of its question:',
    '',
    '| Memories | Messages | Answers, with the model | Answers, by words alone | Quiet messages, with the model | Quiet messages, by words alone |',
    '|---|---|---|---|---|---|',
    ...rows,
    '',
    ...subjectLines(tuning),
    '',
    `The score, with the model: ${scoreOf(withModel).toFixed(4)}.`,
  ];
}

function subjectLines({ withModel, wordsAlone }: TuningPart): string[] {
  const rows = FIRST_RULE.map((first, place) => {
    const model = withModel.subjects[place] as SubjectCounts;
    const words = wordsAlone.subjects[place] as SubjectCounts;
    return `| ${first.among} | ${model.quiet} | ${first.quiet} | ${words.quiet} | ${model.found} | ${first.found} | ${words.found} |`;
  });
  return [
    `The ${TUNING_SUBJECT_WORD_MESSAGES.length} messages that hold an ordinary word which is also a subject, such as "time", and need no memory, and the ${TUNING_NAME_MESSAGES.length} that name a person or a place. A name is found when a memory with it as a subject is among the notes. The first rule is the one of commit 3fd253b, before rare words counted. Its two columns were counted once, on 2026-12-29, and a run does not count them again:`,
    '',
    '| Memories | Quiet, with the model | Quiet, the first rule with the model | Quiet, by words alone | Names found, with the model | Names found, the first rule with the model | Names found, by words alone |',
    '|---|---|---|---|---|---|---|',
    ...rows,
  ];
}

const listOf = (limits: MatchLimits) =>
  Object.entries(limits)
    .map(([name, value]) => `\`${name}\` ${value}`)
    .join(', ');

/** The whole report as a run that chooses the limits writes it. */
export function tuningReport(
  setting: string[],
  limits: MatchLimits,
  tuning: TuningPart,
  existing: string,
): string {
  const { all } = tuning.withModel;
  const atAnEdge = choicesAtAnEdge(GRID, limits);
  const changed = all.questions.filter(
    ({ question }) => kindOf(question) === 'a name, changed fact of the year',
  );
  const changedHits = changed.filter(isHit).length;
  const notReached = `Not reached: every question about a changed fact gets the new memory. Measured on the tuning part, since no held-out question asks about one: ${changedHits} of ${changed.length}. The others got neither the new nor the replaced memory.`;
  const keptFrom = existing.indexOf(KEPT_HEADING);
  const measuredFrom = existing.indexOf(MEASURED_HEADING);
  const top = measuredFrom === -1 ? `${TITLE}\n\n` : existing.slice(0, measuredFrom);

  return `${top}${[
    MEASURED_HEADING,
    '',
    ...(changedHits === changed.length ? [] : [notReached, '']),
    ...setting.map((line) => `- ${line}`),
    '',
    '## How the numbers are chosen',
    '',
    `Only the ${all.questions.length} questions, the ${all.others.length} other messages and the ${TUNING_SUBJECT_WORD_MESSAGES.length + TUNING_NAME_MESSAGES.length} messages about subjects for tuning are used. Every combination of these is tried:`,
    '',
    ...Object.entries(GRID).map(([name, values]) => `- \`${name}\`: ${values.join(', ')}`),
    '',
    '`wordLikeness` is not chosen on the tuning part, which has too few respelled words for that. At 0.6 "khaana" is like "khana" (0.625), and "baba" is not like "babar" (0.571). A `strengthWeight` of 0 is not tried: equal matches would then come in the order they were saved, which flatters the year. `enoughWordWeight` and `subjectRarity` are set by hand, for the reasons in "The rule of the lookup".',
    '',
    `The score is the mean of ten shares: questions whose answer is among the notes and other messages that get no note, each for short and for long ones, all four again over collections of ${SAMPLE_SIZES.join(', ')} memories, and, over the year and collections of ${COLLECTION_SIZES.map((size) => size.toLocaleString('en')).join(', ')} memories, the messages with an ordinary word that is a subject and no note, and the names found. In each of these collections every such word and name is a subject of at least two memories. A combination is left out when at one of the five sizes it finds fewer names than the first rule, or keeps fewer than 9 in 10 of the messages quiet that the first rule kept quiet. Among equal scores the combination wins whose neighbours, one step away in one number, score best on average, then the one that gave fewer notes to the questions, then the first.`,
    '',
    `Chosen: ${listOf(limits)}.`,
    '',
    atAnEdge.length === 0
      ? 'No chosen limit stands at an end of its list.'
      : `At an end of its list, so a better number may lie beyond it: ${atAnEdge.join(', ')}.`,
    '',
    '## The tuning part',
    '',
    ...tuningLines(tuning),
    '',
  ].join('\n')}${keptFrom === -1 ? '' : `\n${existing.slice(keptFrom)}`}`;
}

/** The line that says for which limits the held-out part was asked. Kept with each result. */
export const askedLine = (limits: MatchLimits) => `Held-out part asked with ${listOf(limits)}.`;

/** Whether the report is ready for the one time that the held-out part is asked with these limits. */
export function refuseHeldOut(existing: string, limits: MatchLimits): void {
  if (existing.includes(askedLine(limits))) {
    throw new Error(
      'The held-out part was already asked with the limits in use, and is asked once.',
    );
  }
  refuseAfterHeldOut(existing);
  if (!existing.includes(`Chosen: ${listOf(limits)}.`)) {
    throw new Error('The report does not hold the limits in use: choose and commit them first.');
  }
}

/** A result is kept by hand before the next rule is chosen, since a run would write over it. */
export function refuseAfterHeldOut(existing: string): void {
  if (!existing.includes(HELD_OUT_HEADING)) return;
  throw new Error(
    `The report holds a held-out result above "${KEPT_HEADING}": move it below first.`,
  );
}

/** The report with the held-out part before what is written by hand, and what it did not reach. */
export function withHeldOut(existing: string, held: HeldOutPart): string {
  const { withModel, misses } = held;
  const short = ofLength(withModel, false);
  const hits = hitsOf(short);
  const quiet = quietOf(withModel);
  const { subjectWords } = held;
  const noisySubjects = subjectWords.withModel.filter((other) => !isQuiet(other));
  const worst = Math.max(...held.lookupMilliseconds);
  const middle = median(held.lookupMilliseconds);
  const slowestStart = Math.max(...held.firstLookups.map(({ milliseconds }) => milliseconds));
  const lateStarts = held.firstLookups.filter(({ byMeaning }) => !byMeaning).length;

  const causes = new Map<string, number>();
  const causeNames = new Map<string, number>();
  for (const miss of misses) {
    const cause = causeOf(miss);
    const missesLike = `${miss.question.language}, ${miss.question.form}, ${cause}`;
    causes.set(missesLike, (causes.get(missesLike) ?? 0) + 1);
    const name = cause.slice(0, cause.indexOf(':'));
    causeNames.set(name, (causeNames.get(name) ?? 0) + 1);
  }
  const nameList = [...causeNames].map(([name, count]) => `${name} (${count})`).join(', ');
  const causeList = [...causes].map(([cause, count]) => `- ${count} × ${cause}`);

  const notReached: string[] = [];
  if (hits < ANSWERS_TARGET) {
    notReached.push(
      `Not reached: ${ANSWERS_TARGET} of ${short.questions.length} short held-out questions get their answer. Measured: ${hits}. The causes of all misses, long ones included, are ${nameList}; the list under "The likely causes" says what each one means.`,
      '',
    );
  }
  if (quiet < withModel.others.length) {
    const noisy = withModel.others.filter((other) => !isQuiet(other));
    notReached.push(
      `Not reached: ${withModel.others.length} of ${withModel.others.length} other messages, short and long, get no note. Measured: ${quiet}. Cause: a memory shares words with the message, or is close to it in meaning, above the limits:`,
      '',
      ...noisy.map(({ message, givenIds }) => `- "${message.text}" got ${givenIds.length}`),
      '',
    );
  }
  if (hits < ANSWERS_TARGET || quiet < withModel.others.length) {
    notReached.push(
      'Options for the answers and the notes: accept it, since the agent can still search by itself; change a rule of the lookup and measure again with new held-out questions; or try a larger meaning model. Nothing was tuned on the held-out part.',
      '',
    );
  }
  if (worst > LOOKUP_TARGET_MILLISECONDS) {
    notReached.push(
      `Not reached: every lookup within ${LOOKUP_TARGET_MILLISECONDS} ms. Measured: ${whole(worst)} ms at worst, ${whole(middle)} ms in the middle. Cause: the model reads the message first, then the query compares its words with those of all memories, and other work on the machine slows both.`,
      '',
      'Options for the time: accept it, since the notes wait up to 5 seconds for a lookup; compare fewer words of a long message; or use a faster machine.',
      '',
    );
  }
  if (slowestStart > MEANING_WAIT_MILLISECONDS) {
    notReached.push(
      `Not reached: the first lookup after the process has ended within ${whole(MEANING_WAIT_MILLISECONDS)} ms. Measured: ${whole(slowestStart)} ms at worst.`,
      '',
    );
  }

  const keptFrom = existing.indexOf(KEPT_HEADING);
  const before = keptFrom === -1 ? `${existing}\n` : existing.slice(0, keptFrom);
  const lines = [
    HELD_OUT_HEADING,
    '',
    held.setting,
    '',
    askedLine(held.limits),
    '',
    ...resultLines(held),
    `Messages that hold an ordinary word which is also a subject, and need no memory: ${countOf(subjectWords.withModel, isQuiet)} get no note with the model, and ${countOf(subjectWords.wordsAlone, isQuiet)} by words alone.${noisySubjects.length > 0 ? ' With the model these got notes:' : ''}`,
    '',
    ...noisySubjects.map(({ message, givenIds }) => `- "${message.text}" got ${givenIds.length}`),
    ...(noisySubjects.length > 0 ? [''] : []),
    '- No replaced memory was given for any message.',
    '',
    '| Missed question | Language | About | Form | Closeness | Place by closeness | Shared words | Notes given | Found by words alone |',
    '|---|---|---|---|---|---|---|---|---|',
    ...misses.map(
      ({ question, meaning, place, compared, notes, isFoundByWords }) =>
        `| ${question.text} | ${question.language} | ${kindOf(question)} | ${question.form} | ${meaning.toFixed(3)} | ${place} | ${compared?.sharedWords ?? 'not compared'} | ${notes} | ${isFoundByWords ? 'yes' : 'no'} |`,
    ),
    '',
    'The likely causes:',
    '',
    ...(causeList.length > 0 ? causeList : ['- nothing was missed']),
    '',
    '## Time and memory',
    '',
    `- A lookup with the process running, its answer included: ${whole(middle)} ms in the middle, ${whole(worst)} ms at worst, over ${held.lookupMilliseconds.length} messages. Target: ${LOOKUP_TARGET_MILLISECONDS} ms.`,
    `- The first lookup after the process has ended: ${whole(slowestStart)} ms at worst over ${held.firstLookups.length} starts, ${lateStarts} of them without an answer of the model. The wait is ${whole(MEANING_WAIT_MILLISECONDS)} ms.`,
    ...held.loadLines.map((line) => `- ${line}`),
    '',
    '',
  ];
  // The lines of an earlier asking hold for other limits.
  const measuredFrom = before.indexOf(MEASURED_HEADING);
  const linesFrom = before.slice(0, measuredFrom).search(/^Not reached:/m);
  const top = before.slice(0, linesFrom === -1 ? measuredFrom : linesFrom);
  return `${top}${[...notReached, before.slice(measuredFrom)].join('\n')}${lines.join('\n')}${keptFrom === -1 ? '' : existing.slice(keptFrom)}`;
}

export function withLimits(source: string, limits: MatchLimits): string {
  let changed = source;
  for (const [name, value] of Object.entries(limits)) {
    const line = new RegExp(`^  ${name}: [\\d.]+,$`, 'm');
    if (!line.test(changed)) throw new Error(`${name} has no line of its own to write to`);
    changed = changed.replace(line, `  ${name}: ${value},`);
  }
  return changed;
}

/** Repeats the vectors of a text, and fails where the lookup would go on by words alone. */
function rememberingEmbedder(embedder: Embedder): Embedder {
  const known = new Map<string, number[][]>();
  return {
    async embed(texts, as) {
      const key = JSON.stringify([texts, as]);
      const vectors = known.get(key) ?? (await embedder.embed(texts, as));
      if (vectors === undefined) throw new Error('The meaning model gave no answer.');
      known.set(key, vectors);
      return vectors;
    },
  };
}

/** Keeps each vector in a file, since the model takes minutes for all texts of the year. */
function keepingEmbedder(embedder: Embedder, file: string): Embedder {
  const kept = new Map<string, number[]>();
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [];
  for (const line of lines.filter((one) => one !== '')) {
    const { key, vector } = JSON.parse(line);
    kept.set(key, vector);
  }
  return {
    async embed(texts, as) {
      const keys = texts.map((text) => `${as}: ${text}`);
      if (!keys.every((key) => kept.has(key))) {
        const vectors = await embedder.embed(texts, as);
        if (vectors === undefined) return undefined;
        for (const [index, key] of keys.entries()) {
          const vector = vectors[index] as number[];
          kept.set(key, vector);
          appendFileSync(file, `${JSON.stringify({ key, vector })}\n`);
        }
      }
      return keys.map((key) => kept.get(key) as number[]);
    },
  };
}

/** As systemd does on the server: the first connection to the socket starts the process. */
async function openMeaningSocket(socketPath: string) {
  const program = join(REPO, 'meaning/src/main.ts');
  const listener = spawn(
    'systemd-socket-activate',
    [`--listen=${socketPath}`, '-E', 'GENGAR_MEANING_MODEL_DIRECTORY', process.execPath, program],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const ended = once(listener, 'exit');
  while (!existsSync(socketPath)) {
    if (listener.exitCode !== null)
      throw new Error('The socket of the meaning model did not open.');
    await sleep(20);
  }
  return {
    mostMemoryMebibytes(): number {
      const status = readFileSync(`/proc/${listener.pid}/status`, 'utf8');
      return Math.round(Number(/VmHWM:\s*(\d+)/.exec(status)?.[1]) / 1024);
    },
    async end() {
      listener.kill('SIGTERM');
      await ended;
    },
  };
}

const NO_ANSWER: Embedder = { embed: async () => undefined };

type Setup = { pool: Pool; answerIds: Map<string, string> };

type NotesFor = (message: Message) => Promise<Memory[]>;

function lookupIn(pool: Pool, embedder: Embedder, limits: MatchLimits): NotesFor {
  const search = createMemorySearch(pool, embedder, limits);
  return ({ text }) => search.forMessage({ text, sessionId: SESSION, now: YEAR_END });
}

/** Repeats the candidates of a message, so that a step of the grid costs no lookup of its own. */
function rememberingLookupIn(pool: Pool, embedder: Embedder): (limits: MatchLimits) => NotesFor {
  const known = new Map<string, Candidate[]>();
  return (limits) =>
    async ({ text }) => {
      // Of the limits only the likeness of words decides what is compared.
      const key = `${limits.wordLikeness} ${text}`;
      const candidates =
        known.get(key) ??
        (await candidatesForMessage(pool, embedder, limits, { text, sessionId: SESSION }));
      known.set(key, candidates);
      return notesFrom(candidates, limits, YEAR_END);
    };
}

async function askOthers(notesFor: NotesFor, messages: Message[]): Promise<AskedOther[]> {
  const asked: AskedOther[] = [];
  for (const message of messages) {
    asked.push({ message, givenIds: (await notesFor(message)).map(({ id }) => id) });
  }
  return asked;
}

async function askAll(
  notesFor: NotesFor,
  answerIds: Map<string, string>,
  questions: Question[],
  others: Message[],
): Promise<Asked> {
  const asked = await askOthers(notesFor, questions);
  return {
    questions: questions.map((question, place) => ({
      question,
      answerId: answerIds.get(question.key) as string,
      givenIds: asked[place]?.givenIds as string[],
    })),
    others: await askOthers(notesFor, others),
  };
}

type Sample = { size: number; question: Question; message: Message; pool: Pool };

type Current = { id: string; text: string; subjects: string[] };

/** The ids that `size` memories drawn by the name have. The ones that must be among them come first. */
export function drawnIds(
  memories: Current[],
  name: string,
  size: number,
  { answerId, subjects = [] }: { answerId?: string; subjects?: string[] },
): string[] {
  const place = ({ text }: Current) => createHash('md5').update(`${text}${name}`).digest('hex');
  const placed = memories.map((memory) => ({ ...memory, place: place(memory) }));
  placed.sort((one, other) => (one.place < other.place ? -1 : 1));
  const drawn = placed.filter(({ id }) => id === answerId);
  for (const subject of subjects) {
    const about = placed.filter((memory) => memory.subjects.includes(subject));
    const missing = 2 - drawn.filter((memory) => memory.subjects.includes(subject)).length;
    const next = about.filter((memory) => !drawn.includes(memory));
    drawn.push(...next.slice(0, Math.max(0, missing)));
  }
  return [...new Set([...drawn, ...placed].map(({ id }) => id))].slice(0, size);
}

type Draw = (name: string, size: number, needs: Parameters<typeof drawnIds>[3]) => Pool;

/** Gives collections of the year. The one schema holds them in turn, so one is put in when it is asked. */
async function drawInto(schemaPool: Pool, setup: Setup): Promise<Draw> {
  const { rows } = await setup.pool.query('select current_schema() as schema');
  const heldOutTexts = ADDED_FACTS.filter(({ part }) => part === 'held-out').map(
    ({ text }) => text,
  );
  const current = await setup.pool.query<Current>(
    `select id, text, subjects from memories where replaced_at is null and text <> all($1::text[])`,
    [heldOutTexts],
  );
  const columns = `id, text, kind, subjects, search_words, ends_on, is_pinned, use_count,
    last_used_at, created_at, text_vector, words_vector`;
  let putIn = '';

  return (name, size, needs) => {
    const connect = async () => {
      if (putIn !== name) {
        // An index would still hold deleted rows, and could give them in place of others.
        await schemaPool.query('truncate memories cascade');
        await schemaPool.query(
          `insert into memories (${columns}) overriding system value
           select ${columns} from ${rows[0].schema}.memories where id = any($1::bigint[])`,
          [drawnIds(current.rows, name, size, needs)],
        );
        // The first lookups after so many new rows can take longer than a lookup may.
        await schemaPool.query('vacuum analyze memories');
        putIn = name;
      }
      return schemaPool.connect();
    };
    return { connect } as unknown as Pool;
  };
}

/** For each question for tuning a small collection of each size, which holds its answer. */
function samplesFrom(setup: Setup, draw: Draw): Sample[] {
  const samples: Sample[] = [];
  for (const size of SAMPLE_SIZES) {
    for (const [place, question] of ALL_TUNING.questions.entries()) {
      const answerId = setup.answerIds.get(question.key) as string;
      const others = isLong(question) ? TUNING_LONG_MESSAGES : TUNING_NO_MEMORY_MESSAGES;
      const message = others[place % others.length] as Message;
      const pool = draw(`${SEED} ${size} ${question.key}`, size, { answerId });
      samples.push({ size, question, message, pool });
    }
  }
  return samples;
}

type Collection = { among: string; pool: Pool };

function collectionsFrom(draw: Draw): Collection[] {
  return COLLECTION_SIZES.map((size) => ({
    among: size.toLocaleString('en'),
    pool: draw(`${SEED} ${size} subjects`, size, { subjects: ASKED_SUBJECTS }),
  }));
}

async function missOf(
  pool: Pool,
  embedder: Embedder,
  limits: MatchLimits,
  { question, answerId, givenIds }: AskedQuestion,
  isFoundByWords: boolean,
): Promise<Miss> {
  const { text } = question;
  const message = { text, sessionId: SESSION };
  const candidates = await candidatesForMessage(pool, embedder, limits, message);
  const isAnswer = ({ memory }: Candidate) => memory.id === answerId;
  const [vector] = (await embedder.embed([text], 'query')) ?? [];
  const { rows } = await pool.query(
    `with compared as (
       select id, greatest(1 - (text_vector operator(public.<=>) $1::public.vector),
         1 - (words_vector operator(public.<=>) $1::public.vector)) as meaning
       from memories where replaced_at is null
     )
     select meaning,
       (select count(*)::int + 1 from compared where meaning > answer.meaning) as place
     from compared as answer where id = $2`,
    [JSON.stringify(vector), answerId],
  );
  return {
    question,
    ...rows[0],
    compared: candidates.find(isAnswer),
    isMatch: matching(candidates, limits).some(isAnswer),
    notes: givenIds.length,
    isFoundByWords,
  };
}

async function settingLines(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query(
    `select current_setting('server_version') as postgres,
       (select extversion from pg_extension where extname = 'vector') as vector`,
  );
  const files = readFileSync(join(REPO, 'deploy/praho/meaning-model-files.txt'), 'utf8');
  const revision = /^revision (\w+)/m.exec(files)?.[1];
  return [
    `Measured on ${today()} on ${cpus()[0]?.model.trim()}, ${cpus().length} cores, ${Math.round(totalmem() / 1024 ** 3)} GB of memory.`,
    `Data: the made-up year of seed ${SEED} with ${SAVES.toLocaleString('en')} saves and ${ADDED_FACTS.length} added facts, loaded by bulk, and the questions beside them. All of it is invented.`,
    `Model: the real one, \`cidcodes/indic-e5-small\` quantised, revision \`${revision}\`, in its own process on Node ${process.versions.node}. "By words alone" is the same lookup while the model gives no answer.`,
    `Database: Postgres ${rows[0].postgres} with pgvector ${rows[0].vector}. The server's own has pgvector 0.6.0.`,
    'Repeat: `TEST_DATABASE_URL=<development database> GENGAR_MEANING_MODEL_DIRECTORY=<files of the model> node server/src/memory-year/measure.ts --in-use` asks the tuning part with the limits in use, and writes this file from "The measurement" down to "The rule of the lookup". Without `--in-use` it chooses the limits first, and writes `server/src/memory-match-limits.ts` as well. It refuses both while a held-out result stands between those two headings. `--held-out` asks the held-out part, once for the limits in use.',
  ];
}

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

async function loadTheYear(pool: Pool, live: Embedder, vectorsFile?: string): Promise<string> {
  const startedAt = performance.now();
  const embedder = vectorsFile === undefined ? live : keepingEmbedder(live, vectorsFile);
  await loadYear({ pool, embedder }, madeUpYear(SEED), { now: YEAR_START }, ADDED_FACTS);
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(0);
  const how = vectorsFile === undefined ? '' : ', with a file that keeps vectors between runs';
  return `Loading the year took ${seconds} s${how}.`;
}

function clientAt(socketPath: string, waitMilliseconds = MEANING_WAIT_MILLISECONDS): Embedder {
  return createMeaningClient({ socketPath, waitMilliseconds });
}

type Tuning = {
  askWithModel: (limits: MatchLimits) => Promise<Step>;
  askBothWays: (limits: MatchLimits) => Promise<TuningPart>;
};

/** Asks the tuning part, and refuses the limits when a memory that was replaced is given. */
function tuningOf(
  { pool, answerIds }: Setup,
  { samples, collections }: { samples: Sample[]; collections: Collection[] },
  model: Embedder,
  replacedIds: Set<string>,
): Tuning {
  function askerBy(embedder: Embedder): (limits: MatchLimits) => Promise<Step> {
    const ofYear = rememberingLookupIn(pool, embedder);
    const ofSamples = samples.map((sample) => ({
      ...sample,
      lookupBy: rememberingLookupIn(sample.pool, embedder),
    }));
    const ofCollections = [
      ...collections.map((one) => ({
        among: one.among,
        lookupBy: rememberingLookupIn(one.pool, embedder),
      })),
      { among: 'the year', lookupBy: ofYear },
    ];

    return async (limits) => {
      const all = await askAll(ofYear(limits), answerIds, ALL_TUNING.questions, ALL_TUNING.others);
      refuseReplaced(all, replacedIds);

      const bySize = new Map<number, Asked>();
      for (const size of SAMPLE_SIZES) bySize.set(size, { questions: [], others: [] });
      for (const { size, question, message, lookupBy } of ofSamples) {
        const one = await askAll(lookupBy(limits), answerIds, [question], [message]);
        bySize.get(size)?.questions.push(...one.questions);
        bySize.get(size)?.others.push(...one.others);
      }

      const subjects: SubjectCounts[] = [];
      for (const { among, lookupBy } of ofCollections) {
        const others = await askOthers(lookupBy(limits), TUNING_SUBJECT_WORD_MESSAGES);
        refuseReplaced({ questions: [], others }, replacedIds);
        let found = 0;
        for (const message of TUNING_NAME_MESSAGES) {
          const notes = await lookupBy(limits)(message);
          if (notes.some((note) => note.subjects.includes(message.subject))) found += 1;
        }
        subjects.push({ among, quiet: others.filter(isQuiet).length, found });
      }
      return { all, samples: [...bySize.values()], subjects };
    };
  }

  const askWithModel = askerBy(rememberingEmbedder(model));
  const askByWords = askerBy(NO_ANSWER);
  const askBothWays = async (limits: MatchLimits) => ({
    withModel: await askWithModel(limits),
    wordsAlone: await askByWords(limits),
  });
  return { askWithModel, askBothWays };
}

/** Each start is a new process, as after one that ended for want of requests. */
async function timeFirstLookups(
  pool: Pool,
  limits: MatchLimits,
  folder: string,
): Promise<HeldOutPart['firstLookups']> {
  const firstLookups: HeldOutPart['firstLookups'] = [];
  for (let start = 0; start < STARTS; start += 1) {
    const socketPath = join(folder, `${start}.socket`);
    const client = clientAt(socketPath);
    let byMeaning = false;
    const embedder: Embedder = {
      async embed(texts, as) {
        const vectors = await client.embed(texts, as);
        byMeaning = vectors !== undefined;
        return vectors;
      },
    };
    const notesFor = lookupIn(pool, embedder, limits);

    const model = await openMeaningSocket(socketPath);
    try {
      const startedAt = performance.now();
      await notesFor(TUNING_QUESTIONS[0] as Question);
      firstLookups.push({ milliseconds: performance.now() - startedAt, byMeaning });
    } finally {
      await model.end();
    }
  }
  return firstLookups;
}

/** Asks each question and message, live and timed, then once more by words alone. */
async function askHeldOut(
  setup: Setup,
  model: Embedder,
  limits: MatchLimits,
  replacedIds: Set<string>,
  {
    questions,
    others,
    subjectWords,
  }: { questions: Question[]; others: Message[]; subjectWords: Message[] },
): Promise<Omit<HeldOutPart, 'firstLookups' | 'loadLines'>> {
  const embedder = rememberingEmbedder(model);
  const byModel = lookupIn(setup.pool, embedder, limits);
  const byWords = lookupIn(setup.pool, NO_ANSWER, limits);
  // Asked first, so that the held-out part finds the caches as a running server has them.
  await askOthers(byModel, [...ALL_TUNING.questions, ...ALL_TUNING.others]);
  const setting = `Asked on ${today()} with the limits above, already committed. Load average when it began: ${loadavg()[0]?.toFixed(1)}, this run included.`;
  const lookupMilliseconds: number[] = [];
  const timed: NotesFor = async (message) => {
    const startedAt = performance.now();
    const notes = await byModel(message);
    lookupMilliseconds.push(performance.now() - startedAt);
    return notes;
  };
  const withModel = await askAll(timed, setup.answerIds, questions, others);
  const wordsAlone = await askAll(byWords, setup.answerIds, questions, others);
  const askedSubjectWords = {
    withModel: await askOthers(timed, subjectWords),
    wordsAlone: await askOthers(byWords, subjectWords),
  };
  // Printed at once: a failure further down must not cost the result, which is asked for once.
  console.log(resultLines({ withModel, wordsAlone }).join('\n'));
  console.log(
    `Subject words, quiet: ${countOf(askedSubjectWords.withModel, isQuiet)} with the model, ${countOf(askedSubjectWords.wordsAlone, isQuiet)} by words alone.`,
  );
  for (const asked of [withModel, wordsAlone]) refuseReplaced(asked, replacedIds);
  for (const asked of Object.values(askedSubjectWords)) {
    refuseReplaced({ questions: [], others: asked }, replacedIds);
  }

  const misses: Miss[] = [];
  for (const [place, asked] of withModel.questions.entries()) {
    if (isHit(asked)) continue;
    const isFoundByWords = isHit(wordsAlone.questions[place] as AskedQuestion);
    misses.push(await missOf(setup.pool, embedder, limits, asked, isFoundByWords));
  }
  return {
    limits,
    setting,
    withModel,
    wordsAlone,
    subjectWords: askedSubjectWords,
    misses,
    lookupMilliseconds,
  };
}

/** A better answer of the model must not cost what the lookup finds while the model is down. */
export function refuseBelowBaseLine(wordsAlone: Asked): void {
  const hits = wordsAlone.questions.filter(
    (asked) => BASE_LINE_QUESTIONS.has(asked.question) && isHit(asked),
  ).length;
  if (hits >= BASE_LINE_ANSWERS_BY_WORDS) return;
  throw new Error(`Words alone find ${hits} answers, and ${BASE_LINE_ANSWERS_BY_WORDS} before.`);
}

type Stored = { id: string; text: string };

/** The id of the answer of every question. Fails when one is not stored. */
export function idsOfAnswers(stored: Stored[]): Map<string, string> {
  const idOfText = new Map(stored.map(({ id, text }) => [text, id]));
  const answers = madeUpYear(SEED)
    .filter(({ answerKey }) => answerKey !== undefined)
    .map(({ answerKey, text }) => ({ key: answerKey as string, text }));
  const ids = new Map<string, string>();
  for (const { key, text } of [...answers, ...ADDED_FACTS]) {
    const id = idOfText.get(text);
    if (id !== undefined) ids.set(key, id);
  }
  const asked = [...ALL_TUNING.questions, ...ALL_HELD_OUT.questions];
  const without = asked.filter(({ key }) => !ids.has(key));
  if (without.length > 0) {
    throw new Error(`No answer is stored for: ${without.map(({ key }) => key).join(', ')}`);
  }
  return ids;
}

async function setupOf(pool: Pool): Promise<Setup> {
  const { rows } = await pool.query<Stored>(
    'select id, text from memories where replaced_at is null',
  );
  return { pool, answerIds: idsOfAnswers(rows) };
}

async function idsOfReplaced(pool: Pool): Promise<Set<string>> {
  const { rows } = await pool.query('select id from memories where replaced_at is not null');
  if (rows.length !== CHANGED_FACTS) throw new Error(`${rows.length} memories are replaced.`);
  return new Set(rows.map(({ id }) => id));
}

/** The first connection of a pool is open before its options can change. */
async function searchTheIndexOnce(pool: Pool): Promise<void> {
  // A newer pgvector could go on past what an index gives at first, which 0.6.0 on the server cannot.
  pool.options.options += ' -c hnsw.iterative_scan=off';
  await pool.query('set hnsw.iterative_scan = off');
}

async function measureTuning(
  { pool, live }: { pool: Pool; live: Embedder },
  url: string,
  isChoosing: boolean,
): Promise<void> {
  const { pool: samplesPool, drop } = await createTestSchema(url);
  try {
    await searchTheIndexOnce(samplesPool);
    await applyMigrations(samplesPool);
    const setup = await setupOf(pool);
    const draw = await drawInto(samplesPool, setup);
    const small = { samples: samplesFrom(setup, draw), collections: collectionsFrom(draw) };
    const tuning = tuningOf(setup, small, live, await idsOfReplaced(pool));
    const limits = isChoosing ? await chooseLimits(GRID, tuning.askWithModel) : MATCH_LIMITS;
    const scored = await tuning.askBothWays(limits);
    refuseWorseThanFirst(scored.withModel.subjects);
    refuseBelowBaseLine(scored.wordsAlone.all);
    const report = tuningReport(await settingLines(pool), limits, scored, reportAsWritten());
    writeFileSync(LIMITS_FILE, withLimits(readFileSync(LIMITS_FILE, 'utf8'), limits));
    writeFileSync(REPORT_FILE, report);
    console.log(report);
  } finally {
    await drop();
  }
}

const reportAsWritten = () => (existsSync(REPORT_FILE) ? readFileSync(REPORT_FILE, 'utf8') : '');

async function main(): Promise<void> {
  const { values: asked } = parseArgs({
    options: {
      'held-out': { type: 'boolean', default: false },
      'in-use': { type: 'boolean', default: false },
      vectors: { type: 'string' },
    },
  });
  if (asked['held-out'] && asked['in-use']) throw new Error('Give --held-out or --in-use.');
  if (asked['held-out']) refuseHeldOut(reportAsWritten(), MATCH_LIMITS);
  else refuseAfterHeldOut(reportAsWritten());

  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL must name the development database');
  const { pool, drop } = await createTestSchema(url);
  const folder = mkdtempSync(join(process.env.IDLEFLOW_TMP ?? tmpdir(), 'measure-'));
  await searchTheIndexOnce(pool);
  const { rows } = await pool.query('select current_schema() as schema');
  console.log(
    `A run that is stopped leaves the schema ${rows[0].schema}, a second one and the folder ${folder}.`,
  );
  const socketPath = join(folder, 'meaning.socket');
  let isModelRunning = true;
  const model = await openMeaningSocket(socketPath);
  try {
    await applyMigrations(pool);
    const live = clientAt(socketPath);
    const loadLine = await loadTheYear(pool, live, asked.vectors);
    console.log(loadLine);
    // With kept vectors nothing has started the process yet, which can take longer than a lookup waits.
    await clientAt(socketPath, START_WAIT_MILLISECONDS).embed(['a first text'], 'query');
    if (!asked['held-out']) {
      await measureTuning({ pool, live }, url, !asked['in-use']);
      return;
    }

    const setup = await setupOf(pool);
    const held = await askHeldOut(
      setup,
      live,
      MATCH_LIMITS,
      await idsOfReplaced(pool),
      ALL_HELD_OUT,
    );
    const size = await pool.query(
      "select pg_size_pretty(pg_total_relation_size('memories')) as size",
    );
    const loadLines = [
      `${loadLine} The table with its indexes takes ${size.rows[0].size}.`,
      `The process of the meaning model took at most ${model.mostMemoryMebibytes()} MiB of memory.`,
    ];
    // Two processes of the model at once would take each other's time.
    await model.end();
    isModelRunning = false;
    const firstLookups = await timeFirstLookups(pool, MATCH_LIMITS, folder);
    const report = withHeldOut(reportAsWritten(), { ...held, loadLines, firstLookups });
    writeFileSync(REPORT_FILE, report);
    console.log(report);
  } finally {
    if (isModelRunning) await model.end();
    rmSync(folder, { recursive: true });
    await drop();
  }
}

if (import.meta.main) await main();
