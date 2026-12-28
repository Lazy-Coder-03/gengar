// Measures how well the made-up year is searched with the real meaning model. It chooses the five
// match limits on the questions for tuning, then asks the held-out ones once and writes the report.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool, PoolClient } from 'pg';
import { createMeaningClient, MEANING_WAIT_MILLISECONDS } from '../meaning-client.ts';
import type { Embedder } from '../memory.ts';
import type { MatchLimits } from '../memory-match-limits.ts';
import { createMemorySearch } from '../memory-search.ts';
import { contentWords } from '../memory-words.ts';
import { applyMigrations } from '../migrate.ts';
import { createTestSchema } from '../test-database.ts';
import { loadYear } from './load.ts';
import {
  HELD_OUT_NO_MEMORY_MESSAGES,
  HELD_OUT_QUESTIONS,
  type Language,
  type Message,
  type Question,
  TUNING_NO_MEMORY_MESSAGES,
  TUNING_QUESTIONS,
} from './questions.ts';
import {
  ANSWERS,
  CHANGED_ANSWERS,
  CHANGED_FACTS,
  madeUpYear,
  OLD_ANSWERS,
  SAVES,
  YEAR_END,
  YEAR_START,
} from './year.ts';

const REPO = join(import.meta.dirname, '../../..');
const LIMITS_FILE = join(REPO, 'server/src/memory-match-limits.ts');
const REPORT_FILE = join(REPO, 'docs/research/memory-lookup.md');
/** From this line on the report is written by hand, and a new run keeps it. */
export const KEPT_HEADING = '## What the vector indexes miss';

const SEED = 1;
const MOST_NOTES = 8;
const LOOKUP_TARGET_MILLISECONDS = 200;
const ANSWERS_TARGET = 45;
const STARTS = 3;
const KINDS = ['changed', 'eleven months old', 'the rest'] as const;
const LANGUAGES: Language[] = ['english', 'hindi', 'bengali'];

/** Every combination of these is scored. A list of one value holds what is set for another reason. */
export const GRID: { [Name in keyof MatchLimits]: number[] } = {
  // The year has hardly any respelled word. Two pairs decide it: "khaana" is like "khana" (0.625),
  // while "baba" is not like "babar" (0.571).
  wordLikeness: [0.6],
  meaningWithWord: [0.78, 0.79, 0.8, 0.81, 0.82, 0.83, 0.84, 0.85, 0.86, 0.87, 0.88],
  // Among fewer than ten memories there is no crowd to stand out from, and this limit alone keeps
  // away unrelated ones that share no word.
  meaningAlone: [0.87],
  meaningGap: [0, 0.01, 0.02, 0.03, 0.04],
  strengthWeight: [0, 0.01, 0.02, 0.05, 0.1],
};

export type AskedQuestion = { question: Question; answerId: string; givenIds: string[] };
export type AskedOther = { message: Message; givenIds: string[] };
export type Asked = { questions: AskedQuestion[]; others: AskedOther[] };

export type Miss = {
  question: Question;
  /** Closeness of the answer to the question in meaning. */
  meaning: number;
  /** 1 when no current memory is closer. */
  place: number;
  tenthMeaning: number;
  sharesWord: boolean;
  notes: number;
};

export type Measurement = {
  setting: string[];
  limits: MatchLimits;
  tuning: { hits: number; questions: number; quiet: number; others: number };
  held: Asked;
  misses: Miss[];
  lookupMilliseconds: number[];
  firstLookups: { milliseconds: number; byMeaning: boolean }[];
  loadLines: string[];
};

const isHit = ({ answerId, givenIds }: AskedQuestion) => givenIds.includes(answerId);
const isQuiet = ({ givenIds }: AskedOther) => givenIds.length === 0;

/** The share of questions with their answer plus the share of other messages without any note. */
export function scoreOf({ questions, others }: Asked): number {
  return (
    questions.filter(isHit).length / questions.length +
    others.filter(isQuiet).length / others.length
  );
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
 * The combination with the best score. Among equals the one whose neighbours, a step away in one
 * number, score best on average, since a small set of questions tells little about an edge. Then the
 * one that gave fewer notes to the questions, then the first.
 */
export async function chooseLimits(
  grid: typeof GRID,
  ask: (limits: MatchLimits) => Promise<Asked>,
): Promise<MatchLimits> {
  const names = Object.keys(grid) as (keyof MatchLimits)[];
  const tried = new Map<string, { limits: MatchLimits; score: number; notes: number }>();
  for (const places of placesIn(names.map((name) => grid[name].length))) {
    const entries = names.map((name, index) => [name, grid[name][places[index] as number]]);
    const limits = Object.fromEntries(entries) as MatchLimits;
    const asked = await ask(limits);
    const notes = asked.questions.reduce((sum, { givenIds }) => sum + givenIds.length, 0);
    tried.set(places.join(), { limits, score: scoreOf(asked), notes });
  }

  const bestScore = Math.max(...[...tried.values()].map(({ score }) => score));
  const best = [...tried.entries()]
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

/** Nothing else matters when a memory that no longer holds was given. */
export function refuseReplaced({ questions, others }: Asked, replacedIds: Set<string>): void {
  const wrong = [...questions, ...others].flatMap(({ givenIds }) =>
    givenIds.filter((id) => replacedIds.has(id)),
  );
  if (wrong.length > 0) throw new Error(`Replaced memories were given: ${wrong.join(', ')}`);
}

function kindOf({ key }: Question): (typeof KINDS)[number] {
  const place = ANSWERS.findIndex((answer) => answer.key === key);
  if (place < CHANGED_ANSWERS) return 'changed';
  return place < CHANGED_ANSWERS + OLD_ANSWERS ? 'eleven months old' : 'the rest';
}

export function causeOf(miss: Miss, limits: MatchLimits): string {
  const { meaning, sharesWord, tenthMeaning, notes } = miss;
  if (sharesWord && meaning < limits.meaningWithWord) {
    return 'word rule: shares a word, but its meaning is below the limit for that';
  }
  if (!sharesWord && meaning < limits.meaningAlone) {
    return 'word rule: shares no word, and its meaning is below the limit for that';
  }
  if (!sharesWord && meaning - tenthMeaning < limits.meaningGap) {
    return 'word rule: shares no word and does not stand out from the tenth closest';
  }
  if (notes < MOST_NOTES) {
    return 'token estimate, or not among the 20 nearest of a list: it passes the limits, and fewer than 8 notes were given';
  }
  return 'crowded out: it passes the limits, and 8 others came first';
}

function median(numbers: number[]): number {
  return numbers.toSorted((one, other) => one - other)[Math.floor(numbers.length / 2)] as number;
}

const whole = (milliseconds: number) => Math.round(milliseconds).toLocaleString('en');

export function reportOf(measured: Measurement, existing: string): string {
  const { held, misses, limits, tuning } = measured;
  const hits = held.questions.filter(isHit).length;
  const quiet = held.others.filter(isQuiet).length;
  const changed = held.questions.filter(({ question }) => kindOf(question) === 'changed');
  const worst = Math.max(...measured.lookupMilliseconds);
  const slowestStart = Math.max(...measured.firstLookups.map(({ milliseconds }) => milliseconds));
  const lateStarts = measured.firstLookups.filter(({ byMeaning }) => !byMeaning).length;

  const causes = new Map<string, number>();
  for (const miss of misses) {
    const cause = `${miss.question.language}, ${causeOf(miss, limits)}`;
    causes.set(cause, (causes.get(cause) ?? 0) + 1);
  }
  const causeList = [...causes].map(([cause, count]) => `  - ${count} × ${cause}`);

  const notReached: string[] = [];
  if (hits < ANSWERS_TARGET) {
    notReached.push(
      `Not reached: ${ANSWERS_TARGET} of ${held.questions.length} held-out questions get their answer. Measured: ${hits}. The causes that the misses show:`,
      ...causeList,
    );
  }
  const changedHits = changed.filter(isHit).length;
  if (changedHits < changed.length) {
    notReached.push(
      `Not reached: every question about a changed fact gets the new memory. Measured: ${changedHits} of ${changed.length}. The others got neither the new nor the replaced one, and stand as changed in the table of misses.`,
    );
  }
  if (quiet < held.others.length) {
    const noisy = held.others.filter((other) => !isQuiet(other));
    notReached.push(
      `Not reached: ${held.others.length} of ${held.others.length} other messages get no note. Measured: ${quiet}. Cause: a memory shares a word with the message, or is close to it in meaning, above the limits:`,
      ...noisy.map(({ message, givenIds }) => `  - "${message.text}" got ${givenIds.length}`),
    );
  }
  if (worst > LOOKUP_TARGET_MILLISECONDS) {
    notReached.push(
      `Not reached: every lookup within ${LOOKUP_TARGET_MILLISECONDS} ms. Measured: ${whole(worst)} ms at worst, ${whole(median(measured.lookupMilliseconds))} ms in the middle.`,
    );
  }
  if (notReached.length > 0) {
    notReached.push(
      '',
      'Options: accept it, since the agent can still search by itself; change a rule of the lookup and measure again; or try a larger meaning model. Nothing was tuned on the held-out part.',
      '',
    );
  }

  const rowOf = (name: string, asked: AskedQuestion[]) =>
    `| ${name} | ${asked.filter(isHit).length} of ${asked.length} |`;
  const notes = held.questions.map(({ givenIds }) => givenIds.length);
  const keptFrom = existing.indexOf(KEPT_HEADING);

  return `${[
    ...notReached,
    '# How well the memory lookup finds what was saved',
    '',
    ...measured.setting.map((line) => `- ${line}`),
    '',
    '## How the five numbers are chosen',
    '',
    `Only the ${tuning.questions} questions and ${tuning.others} other messages for tuning are used. Every combination of these is tried:`,
    '',
    ...Object.entries(GRID).map(([name, values]) => `- \`${name}\`: ${values.join(', ')}`),
    '',
    'The two with one value are not chosen on the tuning part. They are set for other reasons:',
    '',
    '- `wordLikeness`: at this value "khaana" is like "khana" (0.625), and "baba" is not like "babar" (0.571).',
    '- `meaningAlone`: while there are fewer than ten memories nothing stands for the crowd, so this limit alone keeps away unrelated ones that share no word.',
    '',
    'The score is the share of questions whose answer is among the notes plus the share of other messages that get no note. Among equal scores the combination wins whose neighbours, one step away in one number, score best on average, then the one that gave fewer notes to the questions, then the first.',
    '',
    `Chosen: ${Object.entries(limits)
      .map(([name, value]) => `\`${name}\` ${value}`)
      .join(
        ', ',
      )}. On the tuning part ${tuning.hits} of ${tuning.questions} questions got their answer, and ${tuning.quiet} of ${tuning.others} other messages got no note.`,
    '',
    '## The held-out part',
    '',
    '| Questions | Answer among the notes |',
    '|---|---|',
    rowOf('all', held.questions),
    ...KINDS.map((kind) =>
      rowOf(
        `kind of answer: ${kind}`,
        held.questions.filter(({ question }) => kindOf(question) === kind),
      ),
    ),
    ...LANGUAGES.map((language) =>
      rowOf(
        `language: ${language}`,
        held.questions.filter(({ question }) => question.language === language),
      ),
    ),
    '',
    `- A question got ${Math.min(...notes)} to ${Math.max(...notes)} notes, ${median(notes)} in the middle.`,
    `- Changed facts: ${changedHits} of ${changed.length} questions got the new memory. No replaced memory was given for any message, on either part.`,
    `- Other messages without a note: ${quiet} of ${held.others.length}.`,
    '',
    '| Missed question | Language | Kind | Closeness | Place by closeness | Shares a word | Notes given |',
    '|---|---|---|---|---|---|---|',
    ...misses.map(
      ({ question, meaning, place, sharesWord, notes: given }) =>
        `| ${question.text} | ${question.language} | ${kindOf(question)} | ${meaning.toFixed(3)} | ${place} | ${sharesWord ? 'yes' : 'no'} | ${given} |`,
    ),
    '',
    'The likely causes:',
    '',
    ...(causeList.length > 0 ? causeList.map((line) => line.trim()) : ['- nothing was missed']),
    '',
    '## Time and memory',
    '',
    `- A lookup with the process running, its answer included: ${whole(median(measured.lookupMilliseconds))} ms in the middle, ${whole(worst)} ms at worst, over ${measured.lookupMilliseconds.length} messages. Target: ${LOOKUP_TARGET_MILLISECONDS} ms.`,
    `- The first lookup after the process has ended: ${whole(slowestStart)} ms at worst over ${measured.firstLookups.length} starts, ${lateStarts} of them without an answer of the model. The wait is ${whole(MEANING_WAIT_MILLISECONDS)} ms.`,
    ...measured.loadLines.map((line) => `- ${line}`),
    '',
  ].join('\n')}${keptFrom === -1 ? '' : `\n${existing.slice(keptFrom)}`}`;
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

/** Repeats the answers of the database, so that a step of the grid costs no lookup of its own. */
function rememberingPool(pool: Pool): Pool {
  const answers = new Map<string, unknown>();
  async function connect() {
    const client: PoolClient = await pool.connect();
    const skipped: [string, unknown[] | undefined][] = [];
    let isAsking = false;
    const query = async (text: string, values?: unknown[]) => {
      const key = JSON.stringify([text, values]);
      const known = answers.get(key);
      if (known !== undefined && !isAsking) {
        skipped.push([text, values]);
        return known;
      }
      // A new query needs the transaction and the settings that came before it.
      if (!isAsking)
        for (const [earlier, itsValues] of skipped) await client.query(earlier, itsValues);
      isAsking = true;
      const answer = await client.query(text, values);
      answers.set(key, answer);
      return answer;
    };
    return new Proxy(client, {
      get(target, name) {
        if (name === 'query') return query;
        const member = Reflect.get(target, name);
        return typeof member === 'function' ? member.bind(target) : member;
      },
    });
  }
  return { connect } as unknown as Pool;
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

type Setup = { pool: Pool; answerIds: Map<string, string> };

async function askAll(
  { pool, answerIds }: Setup,
  embedder: Embedder,
  limits: MatchLimits,
  questions: Question[],
  others: Message[],
  onLookup: (milliseconds: number) => void = () => {},
): Promise<Asked> {
  const search = createMemorySearch(pool, embedder, limits);
  async function idsFor({ text }: Message): Promise<string[]> {
    const startedAt = performance.now();
    const given = await search.forMessage({ text, sessionId: 'measure', now: YEAR_END });
    onLookup(performance.now() - startedAt);
    return given.map(({ id }) => id);
  }

  const asked: Asked = { questions: [], others: [] };
  for (const question of questions) {
    const answerId = answerIds.get(question.key) as string;
    asked.questions.push({ question, answerId, givenIds: await idsFor(question) });
  }
  for (const message of others) {
    asked.others.push({ message, givenIds: await idsFor(message) });
  }
  return asked;
}

async function missOf(
  pool: Pool,
  embedder: Embedder,
  { question, answerId, givenIds }: AskedQuestion,
  wordLikeness: number,
): Promise<Miss> {
  const [vector] = (await embedder.embed([question.text], 'query')) ?? [];
  const { rows } = await pool.query(
    `with compared as (
       select id, text || ' ' || array_to_string(subjects, ' ') || ' ' || search_words as words,
         greatest(1 - (text_vector operator(public.<=>) $1::public.vector),
           1 - (words_vector operator(public.<=>) $1::public.vector)) as meaning
       from memories where replaced_at is null
     )
     select answer.meaning,
       (select count(*)::int + 1 from compared where meaning > answer.meaning) as place,
       (select meaning from compared order by meaning desc offset 9 limit 1) as "tenthMeaning",
       exists (select from unnest($3::text[]) as word
         where public.strict_word_similarity(word, answer.words) >= $4::real) as "sharesWord"
     from compared as answer where id = $2`,
    [JSON.stringify(vector), answerId, [...contentWords(question.text)], wordLikeness],
  );
  return { question, notes: givenIds.length, ...rows[0] };
}

async function settingLines(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query(
    `select current_setting('server_version') as postgres,
       (select extversion from pg_extension where extname = 'vector') as vector`,
  );
  const files = readFileSync(join(REPO, 'deploy/praho/meaning-model-files.txt'), 'utf8');
  const revision = /^revision (\w+)/m.exec(files)?.[1];
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return [
    `Measured on ${day} on ${cpus()[0]?.model.trim()}, ${cpus().length} cores, ${Math.round(totalmem() / 1024 ** 3)} GB of memory. Load average when the held-out part began: ${loadavg()[0]?.toFixed(1)}, this run included.`,
    `Data: the made-up year of seed ${SEED} with ${SAVES.toLocaleString('en')} saves, loaded by bulk, and the questions beside it. All of it is invented.`,
    `Model: the real one, \`Xenova/multilingual-e5-small\` quantised, revision \`${revision}\`, in its own process on Node ${process.versions.node}.`,
    `Database: Postgres ${rows[0].postgres} with pgvector ${rows[0].vector}. The server's own has pgvector 0.6.0.`,
    'Repeat: `TEST_DATABASE_URL=<development database> GENGAR_MEANING_MODEL_DIRECTORY=<files of the model> node server/src/memory-year/measure.ts`. It writes this file down to the heading "What the vector indexes miss", and `server/src/memory-match-limits.ts`.',
  ];
}

async function loadTheYear(pool: Pool, embedder: Embedder): Promise<string> {
  const startedAt = performance.now();
  await loadYear({ pool, embedder }, madeUpYear(SEED), { now: YEAR_START });
  return ((performance.now() - startedAt) / 1000).toFixed(0);
}

function clientAt(socketPath: string): Embedder {
  return createMeaningClient({ socketPath, waitMilliseconds: MEANING_WAIT_MILLISECONDS });
}

async function chooseOnTuningPart(
  setup: Setup,
  live: Embedder,
  replacedIds: Set<string>,
): Promise<Pick<Measurement, 'limits' | 'tuning'>> {
  const remembered = { ...setup, pool: rememberingPool(setup.pool) };
  const embedder = rememberingEmbedder(live);
  async function ask(limits: MatchLimits): Promise<Asked> {
    const asked = await askAll(
      remembered,
      embedder,
      limits,
      TUNING_QUESTIONS,
      TUNING_NO_MEMORY_MESSAGES,
    );
    refuseReplaced(asked, replacedIds);
    return asked;
  }

  const limits = await chooseLimits(GRID, ask);
  const { questions, others } = await ask(limits);
  const tuning = {
    hits: questions.filter(isHit).length,
    questions: questions.length,
    quiet: others.filter(isQuiet).length,
    others: others.length,
  };
  return { limits, tuning };
}

/** Each start is a new process, as after one that ended for want of requests. */
async function timeFirstLookups(
  pool: Pool,
  limits: MatchLimits,
  folder: string,
): Promise<Measurement['firstLookups']> {
  const { text } = TUNING_QUESTIONS[0] as Question;
  const firstLookups: Measurement['firstLookups'] = [];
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
    const search = createMemorySearch(pool, embedder, limits);

    const model = await openMeaningSocket(socketPath);
    try {
      const startedAt = performance.now();
      await search.forMessage({ text, sessionId: 'measure', now: YEAR_END });
      firstLookups.push({ milliseconds: performance.now() - startedAt, byMeaning });
    } finally {
      await model.end();
    }
  }
  return firstLookups;
}

async function measureIn(pool: Pool, folder: string): Promise<Measurement> {
  const socketPath = join(folder, 'meaning.socket');
  const model = await openMeaningSocket(socketPath);
  let measured: Omit<Measurement, 'firstLookups'>;
  try {
    const live = clientAt(socketPath);
    const loadSeconds = await loadTheYear(pool, live);
    const setup: Setup = { pool, answerIds: await idsOfAnswers(pool) };
    const replacedIds = await idsOfReplaced(pool);

    const { limits, tuning } = await chooseOnTuningPart(setup, live, replacedIds);

    // Asked live once more, so that the held-out part finds the caches as a running server has them.
    const heldOutEmbedder = rememberingEmbedder(live);
    await askAll(setup, heldOutEmbedder, limits, TUNING_QUESTIONS, TUNING_NO_MEMORY_MESSAGES);
    const setting = await settingLines(pool);
    const lookupMilliseconds: number[] = [];
    const held = await askAll(
      setup,
      heldOutEmbedder,
      limits,
      HELD_OUT_QUESTIONS,
      HELD_OUT_NO_MEMORY_MESSAGES,
      (milliseconds) => lookupMilliseconds.push(milliseconds),
    );
    refuseReplaced(held, replacedIds);

    const misses: Miss[] = [];
    for (const asked of held.questions) {
      if (!isHit(asked))
        misses.push(await missOf(pool, heldOutEmbedder, asked, limits.wordLikeness));
    }
    const { rows } = await pool.query(
      "select pg_size_pretty(pg_total_relation_size('memories')) as size",
    );
    measured = {
      setting,
      limits,
      tuning,
      held,
      misses,
      lookupMilliseconds,
      loadLines: [
        `Loading the year took ${loadSeconds} s. The table with its indexes takes ${rows[0].size}.`,
        `The process of the meaning model took at most ${model.mostMemoryMebibytes()} MiB of memory.`,
      ],
    };
  } finally {
    await model.end();
  }

  return { ...measured, firstLookups: await timeFirstLookups(pool, measured.limits, folder) };
}

async function idsOfAnswers(pool: Pool): Promise<Map<string, string>> {
  const { rows } = await pool.query<{ id: string; text: string }>(
    'select id, text from memories where replaced_at is null',
  );
  const idOfText = new Map(rows.map(({ id, text }) => [text, id]));
  const ids = new Map<string, string>();
  for (const { answerKey, text } of madeUpYear(SEED)) {
    const id = idOfText.get(text);
    if (answerKey !== undefined && id !== undefined) ids.set(answerKey, id);
  }
  if (ids.size !== ANSWERS.length) throw new Error(`Only ${ids.size} answers are stored.`);
  return ids;
}

async function idsOfReplaced(pool: Pool): Promise<Set<string>> {
  const { rows } = await pool.query('select id from memories where replaced_at is not null');
  if (rows.length !== CHANGED_FACTS) throw new Error(`${rows.length} memories are replaced.`);
  return new Set(rows.map(({ id }) => id));
}

async function main(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL must name the development database');
  const { pool, drop } = await createTestSchema(url);
  const folder = mkdtempSync(join(process.env.IDLEFLOW_TMP ?? tmpdir(), 'measure-'));
  // A newer pgvector could go on past what an index gives at first, which 0.6.0 on the server cannot.
  pool.options.options += ' -c hnsw.iterative_scan=off';
  await pool.query('set hnsw.iterative_scan = off');
  const { rows } = await pool.query('select current_schema() as schema');
  console.log(
    `A run that is stopped leaves the schema ${rows[0].schema} and the folder ${folder}.`,
  );
  try {
    await applyMigrations(pool);
    const measured = await measureIn(pool, folder);
    const existing = existsSync(REPORT_FILE) ? readFileSync(REPORT_FILE, 'utf8') : '';
    const report = reportOf(measured, existing);
    writeFileSync(LIMITS_FILE, withLimits(readFileSync(LIMITS_FILE, 'utf8'), measured.limits));
    writeFileSync(REPORT_FILE, report);
    console.log(report);
  } finally {
    rmSync(folder, { recursive: true });
    await drop();
  }
}

if (import.meta.main) await main();
