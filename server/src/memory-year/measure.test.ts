import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { MATCH_LIMITS, type MatchLimits } from '../memory-match-limits.ts';
import { ADDED_FACTS } from './added-facts.ts';
import { HELD_OUT_LONG_QUESTIONS, TUNING_LONG_QUESTIONS } from './long-messages.ts';
import {
  type Asked,
  askedLine,
  causeOf,
  choicesAtAnEdge,
  chooseLimits,
  drawnIds,
  FIRST_RULE,
  FIRST_RULE_MESSAGES,
  GRID,
  HELD_OUT_HEADING,
  type HeldOutPart,
  idsOfAnswers,
  KEPT_HEADING,
  kindOf,
  lossesAgainstFirst,
  MEASURED_HEADING,
  type Miss,
  refuseAfterHeldOut,
  refuseBelowBaseLine,
  refuseHeldOut,
  refuseReplaced,
  refuseWorseThanFirst,
  resultLines,
  type Step,
  type SubjectCounts,
  scoreOf,
  type TuningPart,
  tuningReport,
  withHeldOut,
  withLimits,
} from './measure.ts';
import {
  HELD_OUT_QUESTIONS,
  type Language,
  type Message,
  type Question,
  TUNING_QUESTIONS,
} from './questions.ts';
import { TUNING_NAME_MESSAGES, TUNING_SUBJECT_WORD_MESSAGES } from './subject-words.ts';
import { ANSWERS, CHANGED_ANSWERS, madeUpYear } from './year.ts';

const LIMITS: MatchLimits = {
  wordLikeness: 0.6,
  rareWordWeight: 0.1,
  matchScore: 0.85,
  weightForEachWord: 0.3,
  enoughWordWeight: 1.5,
  subjectMatchScore: 0.88,
  subjectRarity: 0.4,
  meaningAlone: 0.9,
  meaningGap: 0.02,
  strengthWeight: 0.05,
};

// Questions of the test's own, so that a change of the real ones leaves these cases. 15 ask about a
// changed fact, the first of them first, 10 about an old one and 25 about added facts.
const ASKED_KEYS = [
  ...ANSWERS.slice(0, 15),
  ...ANSWERS.slice(CHANGED_ANSWERS, CHANGED_ANSWERS + 10),
  ...ADDED_FACTS.filter(({ about }) => about === 'name').slice(0, 5),
  ...ADDED_FACTS.filter(({ about }) => about === 'everyday').slice(0, 20),
].map(({ key }) => key);

// 10 in Bengali and the last one in Hindi.
function languageAt(place: number): Language {
  if (place < 10) return 'bengali';
  if (place === 49) return 'hindi';
  return 'english';
}

const QUESTIONS: Question[] = ASKED_KEYS.map((key, place) => ({
  key,
  language: languageAt(place),
  text: `question ${place}`,
  form: place < 40 ? 'as written' : 'respelled',
}));

const OTHER_MESSAGES: Message[] = Array.from({ length: 20 }, (_, place) => ({
  language: 'english',
  text: `message ${place}`,
}));

const TEN_WORDS = 'anna bertil cesar david erik filip gustav helge ivar kalle';
const asLong = <Item extends Message>(item: Item) => ({
  ...item,
  text: `${item.text} ${TEN_WORDS}`,
});
const LONG_QUESTIONS = QUESTIONS.slice(0, 4).map(asLong);
const LONG_MESSAGES = OTHER_MESSAGES.slice(0, 5).map(asLong);

/** All of them, where the first of each length have an answer or no note. */
function askedWith(hits: number, quiet: number, longHits = 4, longQuiet = 5): Asked {
  const answered = (questions: Question[], count: number) =>
    questions.map((question, place) => ({
      question,
      answerId: `${place}`,
      givenIds: place < count ? ['900', `${place}`] : ['900'],
    }));
  const silent = (messages: Message[], count: number) =>
    messages.map((message, place) => ({ message, givenIds: place < count ? [] : ['900'] }));
  return {
    questions: [...answered(QUESTIONS, hits), ...answered(LONG_QUESTIONS, longHits)],
    others: [...silent(OTHER_MESSAGES, quiet), ...silent(LONG_MESSAGES, longQuiet)],
  };
}

/** At each of the five sizes all of them, but for the share given. */
const subjectsWith = (quietShare = 1, foundShare = 1): SubjectCounts[] =>
  FIRST_RULE.map(({ among }) => ({
    among,
    quiet: quietShare * TUNING_SUBJECT_WORD_MESSAGES.length,
    found: foundShare * TUNING_NAME_MESSAGES.length,
  }));

const stepWith = (members: Partial<Step> = {}): Step => ({
  all: askedWith(50, 20),
  // One for each size of a sample.
  samples: Array(5).fill(askedWith(50, 20)),
  subjects: subjectsWith(),
  ...members,
});

const missOf = (members: Partial<Miss> = {}): Miss => ({
  question: QUESTIONS.at(-1) as Question,
  meaning: 0.7,
  place: 40,
  compared: { sharedWords: 1 },
  isMatch: false,
  notes: 1,
  isFoundByWords: false,
  ...members,
});

function heldOut(members: Partial<HeldOutPart> = {}): HeldOutPart {
  return {
    limits: LIMITS,
    setting: 'Asked on a day.',
    subjectWords: { withModel: askedWith(0, 20).others, wordsAlone: askedWith(0, 15).others },
    withModel: askedWith(50, 20),
    wordsAlone: askedWith(30, 20, 3),
    misses: [],
    lookupMilliseconds: [100, 120, 140],
    firstLookups: [{ milliseconds: 2_500, byMeaning: true }],
    loadLines: ['Loading took 400 s.'],
    ...members,
  };
}

const tuningPart = (withModel = stepWith()): TuningPart => ({
  withModel,
  wordsAlone: stepWith({
    all: askedWith(30, 20, 3),
    samples: Array(5).fill(askedWith(30, 20, 3)),
    subjects: subjectsWith(0),
  }),
});

const reportOfTuning = (tuning = tuningPart(), existing = '') =>
  tuningReport(['Measured on a day.'], LIMITS, tuning, existing);

test('the tuning score', () => {
  const best = askedWith(50, 20);
  expect(scoreOf(stepWith())).toBe(1);
  // One share after the other falls: answers and silence, short and long, in all and in the samples.
  for (const [asked, share] of [
    [askedWith(25, 20), 0.5],
    [askedWith(50, 5), 0.25],
    [askedWith(50, 20, 1), 0.25],
    [askedWith(50, 20, 4, 1), 0.2],
  ] as const) {
    expect(scoreOf(stepWith({ all: asked }))).toBeCloseTo((9 + share) / 10);
    expect(scoreOf(stepWith({ samples: [asked] }))).toBeCloseTo((9 + share) / 10);
    // The samples count as one, however many sizes there are.
    const twoSizes = stepWith({ samples: [asked, best] });
    expect(scoreOf(twoSizes)).toBeCloseTo((9 + (1 + share) / 2) / 10);
  }
  // Then the messages with a word that is a subject, and the names.
  expect(scoreOf(stepWith({ subjects: subjectsWith(0.4) }))).toBeCloseTo(9.4 / 10);
  expect(scoreOf(stepWith({ subjects: subjectsWith(1, 0.3) }))).toBeCloseTo(9.3 / 10);
});

test('a rule that is worse than the first one is refused', () => {
  expect(lossesAgainstFirst(subjectsWith())).toEqual([]);
  expect(() => refuseWorseThanFirst(subjectsWith())).not.toThrow();
  for (const place of FIRST_RULE.keys()) {
    const changed = (members: Partial<SubjectCounts>) =>
      subjectsWith().map((all, index) => (index === place ? { ...all, ...members } : all));
    const { among, quiet, found } = FIRST_RULE[place] as SubjectCounts;
    expect(lossesAgainstFirst(changed({ found: found - 1 }))).toEqual([
      `${found - 1} names among ${among}, and ${found} before`,
    ]);
    // 9 in 10 of its share are enough. More messages are asked now than the first rule was.
    const messages = TUNING_SUBJECT_WORD_MESSAGES.length;
    const enough = Math.ceil((0.9 * quiet * messages) / FIRST_RULE_MESSAGES);
    expect(lossesAgainstFirst(changed({ quiet: enough }))).toEqual([]);
    expect(() => refuseWorseThanFirst(changed({ quiet: enough - 1 }))).toThrow(
      `Worse than the first rule: ${enough - 1} of ${messages} quiet messages among ${among}, and ${quiet} of 51 before.`,
    );
  }
  const [first, ...others] = FIRST_RULE;
  expect(() => lossesAgainstFirst(others)).toThrow(`Nothing was asked among ${first?.among}`);
});

test('a choice at the edge of its list is named', () => {
  // Every number has one value alone, which is no edge, but for these two.
  const alone = Object.entries(LIMITS).map(([name, value]) => [name, [value]]);
  const grid: typeof GRID = {
    ...Object.fromEntries(alone),
    matchScore: [0.8, 0.85, 0.9],
    meaningGap: [0.02, 0.03],
  };
  expect(choicesAtAnEdge(grid, LIMITS)).toEqual(['`meaningGap` 0.02']);
  expect(choicesAtAnEdge(grid, { ...LIMITS, matchScore: 0.9, meaningGap: 0.025 })).toEqual([
    '`matchScore` 0.9',
  ]);
  const [least = 0] = GRID.rareWordWeight;
  const most = GRID.weightForEachWord.at(-1) as number;
  const chosen = { ...MATCH_LIMITS, rareWordWeight: least, weightForEachWord: most };
  const report = tuningReport([], chosen, tuningPart(), '');
  const edges = report.split('\n').find((line) => line.startsWith('At an end of its list'));
  expect(edges).toContain(`\`rareWordWeight\` ${least}, `);
  expect(edges).toContain(`\`weightForEachWord\` ${most}`);
});

test('a collection of the year holds the answer and two memories of each subject', () => {
  const memories = madeUpYear(1).map(({ text, subjects }, id) => ({ id: `${id}`, text, subjects }));
  const subjects = [...TUNING_NAME_MESSAGES.map(({ subject }) => subject), 'money', 'food'];
  const drawn = drawnIds(memories, 'a', 50, { subjects });
  expect(new Set(drawn).size).toBe(50);
  const about = (subject: string) =>
    memories.filter((one) => drawn.includes(one.id) && one.subjects.includes(subject));
  for (const subject of subjects) expect(about(subject).length, subject).toBeGreaterThanOrEqual(2);
  expect(drawnIds(memories, 'a', 50, { subjects })).toEqual(drawn);
  expect(drawnIds(memories, 'b', 50, { subjects })).not.toEqual(drawn);
  expect(drawnIds(memories, 'a', 5, { answerId: '77' })[0]).toBe('77');
});

test('the limits with the best score are chosen, away from an edge, then with fewer notes', async () => {
  const grid = {
    wordLikeness: [0.6],
    rareWordWeight: [0.1],
    matchScore: [1, 2, 3, 4, 5],
    weightForEachWord: [0.3],
    enoughWordWeight: [1.5],
    subjectMatchScore: [0.88],
    subjectRarity: [0.4],
    meaningAlone: [0.9],
    meaningGap: [0],
    strengthWeight: [0, 1],
  };
  const ask = vi.fn(async ({ matchScore, strengthWeight }: MatchLimits) => {
    const asked = askedWith(matchScore === 1 || matchScore === 5 ? 10 : 50, 20);
    if (strengthWeight === 0) asked.questions[0]?.givenIds.push('901');
    return stepWith({ all: asked, samples: [asked] });
  });
  expect(await chooseLimits(grid, ask)).toEqual({
    wordLikeness: 0.6,
    rareWordWeight: 0.1,
    matchScore: 3,
    weightForEachWord: 0.3,
    enoughWordWeight: 1.5,
    subjectMatchScore: 0.88,
    subjectRarity: 0.4,
    meaningAlone: 0.9,
    meaningGap: 0,
    strengthWeight: 1,
  });
  expect(ask).toHaveBeenCalledTimes(10);
});

test('both neighbours count for how far a choice is from an edge', async () => {
  // 2 and 4 score alike. Below 2 stands a good neighbour and above it a bad one, and 4 has two fair ones.
  const hits = new Map([
    [1, 40],
    [2, 50],
    [3, 0],
    [4, 50],
    [5, 45],
  ]);
  const grid = {
    wordLikeness: [0.6],
    rareWordWeight: [0.1],
    matchScore: [1, 2, 3, 4, 5],
    weightForEachWord: [0.3],
    enoughWordWeight: [1.5],
    subjectMatchScore: [0.88],
    subjectRarity: [0.4],
    meaningAlone: [0.9],
    meaningGap: [0],
    strengthWeight: [0],
  };
  const chosenWith = (changes: [number, number][]) =>
    chooseLimits(grid, async ({ matchScore }) => {
      const asked = askedWith(new Map([...hits, ...changes]).get(matchScore) ?? 0, 20);
      return stepWith({ all: asked, samples: [asked] });
    });
  expect(await chosenWith([])).toMatchObject({ matchScore: 4 });
  // The upper neighbour of 4 is now the worse one, while the lower ones stay as they are.
  expect(await chosenWith([[5, 30]])).toMatchObject({ matchScore: 2 });
});

test('limits that are worse than the first rule are not chosen, however well they score', async () => {
  const grid = { ...GRID, matchScore: [1, 2, 3] };
  for (const name of ['rareWordWeight', 'weightForEachWord', 'subjectMatchScore'] as const) {
    grid[name] = [LIMITS[name]];
  }
  const allowed = new Set([1]);
  const ask = async ({ matchScore }: MatchLimits) => {
    const asked = askedWith(matchScore === 1 ? 10 : 50, 20);
    const subjects = subjectsWith(1, allowed.has(matchScore) ? 1 : 0.8);
    return stepWith({ all: asked, samples: [asked], subjects });
  };
  expect(await chooseLimits(grid, ask)).toMatchObject({ matchScore: 1 });
  allowed.clear();
  await expect(chooseLimits(grid, ask)).rejects.toThrow(
    'Every combination is worse than the first rule.',
  );
});

test('a replaced memory among any notes fails the run', () => {
  const asked = askedWith(50, 19);
  expect(() => refuseReplaced(asked, new Set(['901']))).not.toThrow();
  expect(() => refuseReplaced(asked, new Set(['900']))).toThrow(
    'Replaced memories were given: 900',
  );
  const onlyOther = { questions: [], others: asked.others };
  expect(() => refuseReplaced(onlyOther, new Set(['900']))).toThrow('were given');
});

test.each([
  [{ compared: undefined }, 'no candidate'],
  [{ compared: undefined, notes: 8 }, 'no candidate'],
  [{ compared: undefined, place: 2 }, 'no candidate'],
  [{ compared: undefined, place: 1 }, 'index: the nearest of all'],
  [{ compared: { sharedWords: 0 }, place: 1 }, 'meaning alone'],
  [{ compared: { sharedWords: 0 } }, 'meaning alone'],
  [{ compared: { sharedWords: 1 } }, 'word rule'],
  [{ isMatch: true, notes: 7 }, 'token estimate'],
  [{ isMatch: true, notes: 8 }, 'crowded out'],
])('the cause of a miss: %o', (members, cause) => {
  expect(causeOf(missOf(members))).toContain(cause);
});

test('no question lacks a stored answer', () => {
  const stored = [...madeUpYear(1), ...ADDED_FACTS].map(({ text }, id) => ({ id: `${id}`, text }));
  const ids = idsOfAnswers(stored);
  const short = [...TUNING_QUESTIONS, ...HELD_OUT_QUESTIONS];
  for (const { key } of [...short, ...TUNING_LONG_QUESTIONS, ...HELD_OUT_LONG_QUESTIONS]) {
    expect(ids.get(key), key).toBeDefined();
  }
  for (const { key, text } of ADDED_FACTS) {
    expect(stored[Number(ids.get(key))]?.text).toBe(text);
  }
  const { key, text } = ADDED_FACTS.find(({ part }) => part === 'tuning') as {
    key: string;
    text: string;
  };
  expect(() => idsOfAnswers(stored.filter((one) => one.text !== text))).toThrow(
    `No answer is stored for: ${key}`,
  );
});

test('each question is about what its fact is about', () => {
  const kinds = QUESTIONS.map(kindOf);
  expect(kinds.slice(0, 15)).toEqual(Array(15).fill('a name, changed fact of the year'));
  expect(kinds.slice(15, 25)).toEqual(Array(10).fill('a name, eleven months old fact of the year'));
  expect(kinds.slice(25, 30)).toEqual(Array(5).fill('a name, added fact'));
  expect(kinds.slice(30)).toEqual(Array(20).fill('everyday, added fact'));
  expect(kindOf({ ...missOf().question, key: ANSWERS.at(-1)?.key ?? '' })).toBe(
    'a name, the rest of the year',
  );
  expect(() => kindOf({ ...missOf().question, key: 'none' })).toThrow('No fact has the key none');
});

test('the results stand beside those of words alone, by what the questions are', () => {
  const results = {
    withModel: askedWith(42, 19, 2, 3),
    wordsAlone: askedWith(30, 20, 1, 4),
  };
  // Found by words alone, and lost with the model.
  results.withModel.questions[3]?.givenIds.pop();
  const lines = resultLines(results);
  expect(lines).toContain('| all | 41 of 50 | 30 of 50 |');
  expect(lines).toContain('| about: a name, changed fact of the year | 14 of 15 | 15 of 15 |');
  expect(lines).toContain('| about: everyday, added fact | 12 of 20 | 0 of 20 |');
  expect(lines).toContain('| form: respelled | 2 of 10 | 0 of 10 |');
  expect(lines).toContain('| language: bengali | 9 of 10 | 10 of 10 |');
  expect(lines).toContain('| other messages without a note | 19 of 20 | 20 of 20 |');
  const [ofShort, ofLong] = lines.filter((line) => line.startsWith('- Answers that words alone'));
  expect(ofShort).toMatch(/the lookup with the model does not: 1\.$/);
  expect(ofLong).toMatch(/does not: 0\.$/);
  const long = lines.slice(lines.findIndex((line) => line.startsWith('Messages of 12 to 24')));
  expect(long).toContain('| all | 2 of 4 | 1 of 4 |');
  expect(long).toContain('| other messages without a note | 3 of 5 | 4 of 5 |');
  // No question has that form.
  expect(lines.join()).not.toContain('no shared word');
});

test('the report of the tuning part', () => {
  const report = reportOfTuning();
  expect(report).toMatch(/^# How well .*\n\n## The measurement\n\n- Measured on a day\.\n/);
  expect(report).toContain('Chosen: `wordLikeness` 0.6, ');
  expect(report).toContain('| all | 50 of 50 | 30 of 50 |');
  expect(report).toContain('| 5 | short | 50 of 50 | 30 of 50 | 20 of 20 | 20 of 20 |');
  expect(report).toContain('| 5 | long | 4 of 4 | 3 of 4 | 5 of 5 | 5 of 5 |');
  expect(report).toContain('| the year | 133 | 39 | 0 | 18 | 18 | 18 |');
  expect(report).toContain('The score, with the model: 1.0000.');
  expect(report).not.toContain('Not reached');
});

test('a changed fact of the tuning part that is not found is not reached', () => {
  const all = askedWith(50, 20);
  all.questions[0]?.givenIds.pop();
  const report = reportOfTuning(tuningPart(stepWith({ all })));
  expect(report).toMatch(
    /^# How well .*\n\n## The measurement\n\nNot reached: every question about a changed fact .* tuning part.*: 18 of 19\./,
  );
});

test('the held-out part with every target reached', () => {
  const report = withHeldOut(reportOfTuning(), heldOut());
  expect(report).toMatch(/^# How well .*\n\n## The measurement\n\n- Measured on a day\./);
  expect(report).toContain(`\n\n${HELD_OUT_HEADING}\n\nAsked on a day.`);
  expect(report).toContain('120 ms in the middle, 140 ms at worst');
  expect(report).toContain('2,500 ms at worst over 1 starts, 0 of them without');
  expect(report).toContain('- Loading took 400 s.');
  expect(report).toContain('- nothing was missed');
  expect(report).toMatch(
    /also a subject, .*: 25 of 25 get no note with the model, and 20 of 25 by/,
  );
  expect(report).not.toContain('Not reached');
});

test('not reached', () => {
  const report = withHeldOut(
    reportOfTuning(),
    heldOut({
      withModel: askedWith(44, 19, 4, 4),
      subjectWords: { withModel: askedWith(0, 18).others, wordsAlone: [] },
      misses: [missOf(), missOf({ isMatch: true, isFoundByWords: true })],
      lookupMilliseconds: [100, 120, 201],
      firstLookups: [{ milliseconds: 3_501, byMeaning: false }],
    }),
  );
  expect(report).toMatch(
    /^# How well .*\n\nNot reached: 45 of 50 short held-out questions .* Measured: 44\./,
  );
  expect(report).toMatch(
    /long ones included, are word rule \(1\), token estimate \(1\); the list under/,
  );
  expect(report).toContain('1 × hindi, respelled, word rule: ');
  expect(report).toContain('1 × hindi, respelled, token estimate');
  expect(report).toContain(
    'Not reached: 25 of 25 other messages, short and long, get no note. Measured: 23.',
  );
  expect(report).toContain(`- "${OTHER_MESSAGES.at(-1)?.text}" got 1`);
  expect(report).toContain(`got notes:\n\n- "${OTHER_MESSAGES[18]?.text}" got 1\n`);
  expect(report).toContain('Not reached: every lookup within 200 ms. Measured: 201 ms at worst');
  expect(report).toContain('ended within 3,500 ms. Measured: 3,501 ms at worst.');
  expect(report).toContain('Options for the answers and the notes: ');
  expect(report).toMatch(/Cause: the model reads .*\n\nOptions for the time: .*faster machine/);
  expect(report).toContain('| all | 44 of 50 | 30 of 50 |');
  expect(report).toMatch(/\| question 49 \| hindi .* \| 1 \| 1 \| yes \|/);
});

test('a new report keeps what is written by hand above and below it', () => {
  const byHand = `# Title\n\nWhat it says.\n\n${MEASURED_HEADING}\n\nold\n${KEPT_HEADING}\n\nBy hand.\n`;
  const report = reportOfTuning(tuningPart(), byHand);
  expect(report).toMatch(/^# Title\n\nWhat it says\.\n\n## The measurement\n\n- Measured/);
  expect(report).toMatch(new RegExp(`\n\n${KEPT_HEADING}\n\nBy hand.\n$`));
  expect(report).not.toContain('old\n');
  const whole = withHeldOut(report, heldOut());
  expect(whole).toMatch(new RegExp(`Loading took 400 s.\n\n${KEPT_HEADING}\n\nBy hand.\n$`));
  expect(whole).toContain('## The tuning part');
});

test('a later asking takes the place of the lines of an earlier one', () => {
  const asked = (hits: number, existing: string) =>
    withHeldOut(existing, heldOut({ withModel: askedWith(hits, 20) }));
  const fromMeasured = reportOfTuning().replace(/^# .*\n\n/, '');
  const first = asked(21, `# Title\n\nBy hand. Not reached: a target.\n\n${fromMeasured}`);
  // Its result is moved below by hand, and a new rule is chosen.
  const next = reportOfTuning(tuningPart(), first.replace(HELD_OUT_HEADING, KEPT_HEADING));
  expect(next).toContain('Measured: 21.');
  const second = asked(30, next);
  expect(second).toMatch(
    /^# Title\n\nBy hand\. Not reached: a target\.\n\nNot reached: 45 of 50 .* Measured: 30\./,
  );
  expect(second).not.toContain('Measured: 21.');
  expect(asked(50, next)).toMatch(
    /^# Title\n\nBy hand\. Not reached: a target\.\n\n## The measurement\n/,
  );
});

test('asked once', () => {
  const chosen = reportOfTuning();
  expect(() => refuseHeldOut(chosen, LIMITS)).not.toThrow();
  expect(() => refuseAfterHeldOut(chosen)).not.toThrow();
  // The report must be the one of the limits in use.
  expect(() => refuseHeldOut(chosen, { ...LIMITS, meaningGap: 0.5 })).toThrow('limits in use');
  const asked = withHeldOut(chosen, heldOut());
  expect(() => refuseHeldOut(asked, LIMITS)).toThrow('asked once');
  expect(() => refuseAfterHeldOut(asked)).toThrow('move it below first');

  // The results of the two rules before stand in the part written by hand.
  const second = { ...LIMITS, matchScore: 0.93 };
  const third = { ...LIMITS, matchScore: 0.97 };
  const before = `${KEPT_HEADING}\n\n${askedLine(second)}\n\n${askedLine(third)}\n`;
  const next = reportOfTuning(tuningPart(), before);
  expect(() => refuseAfterHeldOut(next)).not.toThrow();
  expect(() => refuseHeldOut(next, LIMITS)).not.toThrow();
  expect(() => refuseHeldOut(withHeldOut(next, heldOut()), LIMITS)).toThrow('asked once');
  // Also when the result was moved there, and the same limits are chosen again.
  const moved = reportOfTuning(tuningPart(), `${before}\n${askedLine(LIMITS)}\n`);
  expect(() => refuseHeldOut(moved, LIMITS)).toThrow('asked once');
});

test('the numbers are written into their file', () => {
  const source = readFileSync(new URL('../memory-match-limits.ts', import.meta.url), 'utf8');
  const written = withLimits(source, { ...LIMITS, meaningAlone: 0.123 });
  expect(written).toContain('  meaningAlone: 0.123,\n');
  expect(withLimits(written, MATCH_LIMITS)).toBe(source);
  expect(() => withLimits('', LIMITS)).toThrow('wordLikeness has no line of its own');
});

test('the likeness of words is fixed, and the report says why', () => {
  expect(GRID.wordLikeness).toEqual([0.6]);
  expect(reportOfTuning()).toMatch(/`wordLikeness` is not chosen .* "khaana" is like "khana"/);
});

test('words alone must find what they found before', () => {
  const asked = {
    others: [],
    // The first 110 were asked before. What the later ones find does not make up for them.
    questions: TUNING_QUESTIONS.map((question, place) => ({
      question,
      answerId: '1',
      givenIds: place < 50 || place >= 110 ? ['1'] : [],
    })),
  };
  expect(() => refuseBelowBaseLine(asked)).not.toThrow();
  asked.questions[0]?.givenIds.pop();
  expect(() => refuseBelowBaseLine(asked)).toThrow('Words alone find 49 answers, and 50 before.');
});

test('the limits in use are a step of the grid', () => {
  for (const [name, value] of Object.entries(MATCH_LIMITS)) {
    expect(GRID[name as keyof MatchLimits]).toContain(value);
  }
});
