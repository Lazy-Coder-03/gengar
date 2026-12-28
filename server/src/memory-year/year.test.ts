import type { PoolClient } from 'pg';
import { describe, expect, test } from 'vitest';
import { checkNewMemory } from '../memory-origin.ts';
import { cleanMemoryText } from '../memory-words.ts';
import {
  ANSWER_COUNT,
  ANSWERS,
  CHANGED_ANSWERS,
  madeUpYear,
  OLD_ANSWERS,
  ONE_AT_A_TIME,
  TOPICS,
  YEAR_END,
  YEAR_START,
  type YearSave,
} from './year.ts';

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const mixedPatterns = new Set(TOPICS.flatMap((topic) => topic.mixed));

function countBy(saves: YearSave[], key: (save: YearSave) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const save of saves) counts.set(key(save), (counts.get(key(save)) ?? 0) + 1);
  return counts;
}

describe.each([1, 2, 3])('madeUpYear(%i)', (seed) => {
  const year = madeUpYear(seed);
  const answers = year.filter((save) => save.answerKey !== undefined);

  test('gives the same year for the same seed, and another for another', () => {
    expect(madeUpYear(seed)).toEqual(year);
    expect(madeUpYear(seed + 1)).not.toEqual(year);
  });

  test('has 10,000 dated saves over 365 days, in order', () => {
    expect(year).toHaveLength(10_000);
    expect(YEAR_END.getTime() - YEAR_START.getTime()).toBe(365 * DAY_MILLISECONDS);
    const times = year.map((save) => save.savedAt.getTime());
    expect(times).toEqual(times.toSorted((one, other) => one - other));
    expect(times[0]).toBeGreaterThanOrEqual(YEAR_START.getTime());
    expect(times.at(-1)).toBeLessThan(YEAR_END.getTime());
    // 13 months: the first hours of 1 January in India are December in UTC.
    expect(new Set(year.map((save) => save.savedAt.toISOString().slice(0, 7))).size).toBe(13);
  });

  test('builds each text from a pattern of its topic and the subject it names', () => {
    const wrong = year.filter((save) => {
      const topic = TOPICS.find(({ id }) => id === save.topic);
      const patterns = [...(topic?.english ?? []), ...(topic?.mixed ?? [])];
      const text = save.pattern.replace('{who}', save.subject).replace('{what}', save.detail);
      return (
        !patterns.includes(save.pattern) ||
        save.text !== text ||
        !save.subjects.includes(save.subject)
      );
    });
    expect(wrong).toEqual([]);
  });

  test('says a current fact again in each repeat, and nowhere else', () => {
    const repeats = year.filter((save) => save.repeats !== undefined);
    expect(repeats.length).toBeGreaterThan(100);
    const replacedAt = new Map(year.map((save) => [save.replaces, save.savedAt]));
    for (const repeat of repeats) {
      const original = year[repeat.repeats ?? -1] as YearSave;
      expect(original.repeats).toBeUndefined();
      expect(original.savedAt.getTime()).toBeLessThan(repeat.savedAt.getTime());
      expect([repeat.text, repeat.kind, repeat.subjects]).toEqual([
        original.text,
        original.kind,
        original.subjects,
      ]);
      const replaced = replacedAt.get(repeat.repeats);
      expect(replaced === undefined || replaced > repeat.savedAt).toBe(true);
    }
    const others = year.filter((save) => save.repeats === undefined);
    expect(new Set(others.map((save) => save.text)).size).toBe(others.length);
  });

  test('changes at least 300 facts, the later save replacing the earlier', () => {
    const changes = year.filter((save) => save.replaces !== undefined);
    expect(changes.length).toBeGreaterThanOrEqual(300);
    expect(new Set(changes.map((save) => save.replaces)).size).toBe(changes.length);
    for (const change of changes) {
      const earlier = year[change.replaces ?? -1] as YearSave;
      expect(earlier.savedAt.getTime()).toBeLessThan(change.savedAt.getTime());
      expect([change.topic, change.subject]).toEqual([earlier.topic, earlier.subject]);
      expect(change.detail).not.toBe(earlier.detail);
    }
  });

  test('takes each changed fact from a topic where only one detail holds at a time', () => {
    for (const change of year.filter((save) => save.replaces !== undefined)) {
      expect(ONE_AT_A_TIME).toContain(change.topic);
    }
    const replaced = new Set(year.map((save) => save.replaces));
    const current = year.filter(
      (save, place) =>
        ONE_AT_A_TIME.includes(save.topic) && save.repeats === undefined && !replaced.has(place),
    );
    const onPair = countBy(current, (save) => `${save.topic}/${save.subject}`);
    expect(onPair.size).toBe(current.length);
  });

  test('marks each repeat of an answer with its key, and no other save', () => {
    const wrong = year.filter((save) => {
      const original = save.repeats === undefined ? undefined : year[save.repeats];
      const isAnswerToo = original !== undefined && save.answerKey !== undefined;
      return save.repeatsAnswerKey !== original?.answerKey || isAnswerToo;
    });
    expect(wrong).toEqual([]);
  });

  test('has at least 200 groups of similar topics', () => {
    const groups = countBy(year, (save) => `${save.topic}/${save.subject}`);
    expect([...groups.values()].filter((size) => size >= 3).length).toBeGreaterThanOrEqual(200);
  });

  test('mixes English with Hindi or Bengali in at least 1,500 texts', () => {
    const mixed = year.filter((save) => mixedPatterns.has(save.pattern));
    expect(mixed.length).toBeGreaterThanOrEqual(1_500);
    const bengali = /\p{Script=Bengali}/u;
    const devanagari = /\p{Script=Devanagari}/u;
    const latinOnly = /^[^\p{Script=Bengali}\p{Script=Devanagari}]+$/u;
    for (const script of [bengali, devanagari, latinOnly]) {
      expect(mixed.filter((save) => script.test(save.text)).length).toBeGreaterThan(200);
    }
    expect(mixed.filter((save) => /\bthe\b/i.test(save.text))).toEqual([]);
  });

  test('has 80 answers with a key each, the same keys for every seed', () => {
    const keys = ANSWERS.map((answer) => answer.key);
    expect(new Set(keys).size).toBe(ANSWER_COUNT);
    const found = year.flatMap((save) => save.answerKey ?? []);
    expect(found.toSorted()).toEqual(keys.toSorted());
    for (const answer of answers) {
      const wanted = ANSWERS.find(({ key }) => key === answer.answerKey);
      expect([answer.topic, answer.subject, answer.detail]).toEqual([
        wanted?.topic.id,
        wanted?.subject,
        wanted?.detail,
      ]);
    }
  });

  test('puts 24 answers on changed facts and 16 last touched 11 months before the end', () => {
    expect(answers.filter((save) => save.replaces !== undefined)).toHaveLength(CHANGED_ANSWERS);
    const elevenMonthsBefore = YEAR_END.getTime() - 334 * DAY_MILLISECONDS;
    const touched = new Set(year.flatMap(({ repeats, replaces }) => [repeats, replaces]));
    const untouched = year.flatMap(({ answerKey, savedAt }, place) =>
      savedAt.getTime() <= elevenMonthsBefore && !touched.has(place) ? (answerKey ?? []) : [],
    );
    const oldAnswers = ANSWERS.slice(CHANGED_ANSWERS, CHANGED_ANSWERS + OLD_ANSWERS);
    expect(untouched).toEqual(expect.arrayContaining(oldAnswers.map(({ key }) => key)));
  });

  test('keeps each answer current and the only save on its topic and subject', () => {
    const onPair = countBy(
      year.filter((save) => save.repeats === undefined),
      (save) => `${save.topic}/${save.subject}`,
    );
    const onTopic = countBy(year, (save) => save.topic);
    for (const answer of answers) {
      const expected = answer.replaces === undefined ? 1 : 2;
      expect(onPair.get(`${answer.topic}/${answer.subject}`)).toBe(expected);
      expect(onTopic.get(answer.topic)).toBeGreaterThan(20);
    }
    expect(
      year.filter((save) => save.replaces !== undefined && year[save.replaces]?.answerKey),
    ).toEqual([]);
  });

  test('marks answers, repeats and changed facts for the real save, at most 1,500', () => {
    const wrong = year.filter((save) => {
      const needed =
        save.answerKey !== undefined || save.repeats !== undefined || save.replaces !== undefined;
      return save.needsRealSave !== needed;
    });
    expect(wrong).toEqual([]);
    expect(year.filter((save) => save.needsRealSave).length).toBeLessThanOrEqual(1_500);
  });

  test('gives no search words, and an end day only to plans', () => {
    const wrong = year.filter((save) => {
      const hasRealDay =
        save.endsOn !== undefined && new Date(save.endsOn).toISOString().startsWith(save.endsOn);
      return 'searchWords' in save || hasRealDay !== (save.kind === 'plan');
    });
    expect(wrong).toEqual([]);
  });
});

describe('madeUpYear and the rules of a save', () => {
  test('has only rows that the rules of a save take unchanged', async () => {
    let message = '';
    // The owner's message is the statement itself, in a chat that holds no other text.
    const client = {
      async query(sql: string) {
        if (sql.startsWith('select id, text')) return { rows: [{ id: '1', text: message }] };
        if (sql.includes('has_other_text')) return { rows: [{ holds_other_text: false }] };
        return { rows: [], rowCount: 1 };
      },
    } as unknown as PoolClient;

    for (const save of madeUpYear(1)) {
      if (save.repeats !== undefined) continue;
      message = save.text;
      expect(save.text.length).toBeLessThanOrEqual(300);
      expect(cleanMemoryText(save.text)).toBe(save.text);
      expect(save.subjects.length).toBeGreaterThanOrEqual(1);
      expect(save.subjects.length).toBeLessThanOrEqual(5);
      expect(new Set(save.subjects).size).toBe(save.subjects.length);
      for (const subject of save.subjects) expect(subject.length).toBeLessThanOrEqual(60);

      const checked = await checkNewMemory(
        client,
        {
          text: save.text,
          kind: save.kind,
          subjects: save.subjects,
          searchWords: '',
          quote: save.text,
        },
        { chatId: '1', replyId: '2', sessionId: 'year' },
      );
      expect(checked).toEqual({
        text: save.text,
        subjects: save.subjects,
        searchWords: '',
        sourceMessageId: '1',
        leftOut: [],
      });
    }
  }, 30_000);
});
