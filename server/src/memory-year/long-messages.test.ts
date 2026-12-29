import { describe, expect, test } from 'vitest';
import { contentWords } from '../memory-words.ts';
import { ADDED_FACTS } from './added-facts.ts';
import {
  HELD_OUT_LONG_MESSAGES,
  HELD_OUT_LONG_QUESTIONS,
  TUNING_LONG_MESSAGES,
  TUNING_LONG_QUESTIONS,
} from './long-messages.ts';
import type { Message, Question } from './questions.ts';
import { ANSWERS, SUBJECTS } from './year.ts';

const SCRIPT = /[\p{Script=Bengali}\p{Script=Devanagari}]/u;
const OF_THE_OWNER =
  /(?<![\p{L}\p{M}])(i|my|we|our|mera|meri|mujhe|amar|ami|मेरा|मेरी|मुझे|আমার|আমি)(?![\p{L}\p{M}])/iu;

const messages = [...TUNING_LONG_MESSAGES, ...HELD_OUT_LONG_MESSAGES];
const questions = [...TUNING_LONG_QUESTIONS, ...HELD_OUT_LONG_QUESTIONS];

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{M}\p{Nd}]+/gu) ?? [];
}

/** The fact as it is written and everything a lookup can read of it, one entry for each wording. */
function factsOf({ key }: Question): { written: string; held: string; subjects: string }[] {
  const added = ADDED_FACTS.find((fact) => fact.key === key);
  if (added) {
    const written = `${added.text} ${added.subjects.join(' ')}`;
    const names = added.about === 'name' ? added.subjects.join(' ') : '';
    return [{ written, held: `${written} ${added.searchWords}`, subjects: names }];
  }
  const answer = ANSWERS.find((one) => one.key === key);
  if (!answer) throw new Error(`No fact has the key ${key}`);
  return [...answer.topic.english, ...answer.topic.mixed].map((pattern) => {
    const row = pattern.replace('{who}', answer.subject).replace('{what}', answer.detail);
    const written = `${row} ${answer.subject} ${answer.topic.area}`;
    return { written, held: written, subjects: answer.subject };
  });
}

function shared(question: Question, text: string): string[] {
  const held = contentWords(text);
  return [...contentWords(question.text)].filter((word) => held.has(word));
}

function count<Item>(items: Item[], nameOf: (item: Item) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[nameOf(item)] = (counts[nameOf(item)] ?? 0) + 1;
  return counts;
}

describe('the long messages', () => {
  test('are 60 and 45 for tuning, 20 and 15 held out', () => {
    expect(TUNING_LONG_MESSAGES).toHaveLength(60);
    expect(HELD_OUT_LONG_MESSAGES).toHaveLength(20);
    expect(TUNING_LONG_QUESTIONS).toHaveLength(45);
    expect(HELD_OUT_LONG_QUESTIONS).toHaveLength(15);
  });

  test('hold 12 to 24 content words', () => {
    const wrong = [...messages, ...questions]
      .map(({ text }) => ({ text, words: contentWords(text).size }))
      .filter(({ words }) => words < 12 || words > 24);
    expect(wrong).toEqual([]);
  });

  test('are often enough in Hindi or Bengali, in script and in Latin letters', () => {
    for (const [part, atLeast] of [
      [TUNING_LONG_MESSAGES, 21],
      [HELD_OUT_LONG_MESSAGES, 7],
      [TUNING_LONG_QUESTIONS, 15],
      [HELD_OUT_LONG_QUESTIONS, 5],
    ] as [Message[], number][]) {
      const other = part.filter(({ language }) => language !== 'english');
      expect(other.length).toBeGreaterThanOrEqual(atLeast);
      expect(other.some(({ text }) => SCRIPT.test(text))).toBe(true);
      expect(other.some(({ text }) => !SCRIPT.test(text))).toBe(true);
    }
  });

  test('without need of a memory name no subject and say nothing of the owner', () => {
    const names = Object.values(SUBJECTS)
      .flat()
      .map((name) => name.split(' ')[0] as string);
    const ofFacts = ADDED_FACTS.flatMap(({ subjects }) => subjects);
    const wrong = messages.filter(
      ({ text }) =>
        OF_THE_OWNER.test(text) || [...names, ...ofFacts].some((name) => text.includes(name)),
    );
    expect(wrong).toEqual([]);
  });

  test('share no sentence between the two parts', () => {
    const sentencesOf = (part: Message[]) =>
      part.flatMap(({ text }) =>
        text
          .split(/[.?!।:;"]+/u)
          .map((sentence) => wordsOf(sentence).join(' '))
          .filter(Boolean),
      );
    const tuned = new Set(sentencesOf([...TUNING_LONG_MESSAGES, ...TUNING_LONG_QUESTIONS]));
    const held = sentencesOf([...HELD_OUT_LONG_MESSAGES, ...HELD_OUT_LONG_QUESTIONS]);
    expect(held.filter((sentence) => tuned.has(sentence))).toEqual([]);
  });
});

describe('the long questions', () => {
  test('ask about facts of their own part, each once', () => {
    const partOf = (key: string) => ADDED_FACTS.find((fact) => fact.key === key)?.part;
    const answerKeys = new Set(ANSWERS.map(({ key }) => key));
    for (const { key } of TUNING_LONG_QUESTIONS) {
      expect(partOf(key) === 'tuning' || answerKeys.has(key), key).toBe(true);
    }
    for (const { key } of HELD_OUT_LONG_QUESTIONS) expect(partOf(key), key).toBe('held-out');
    expect(new Set(questions.map(({ key }) => key)).size).toBe(60);
  });

  test('are in each part two thirds as written, a fifth respelled, the rest without a shared word', () => {
    expect(count(TUNING_LONG_QUESTIONS, ({ form }) => form)).toEqual({
      'as written': 30,
      respelled: 9,
      'no shared word': 6,
    });
    expect(count(HELD_OUT_LONG_QUESTIONS, ({ form }) => form)).toEqual({
      'as written': 10,
      respelled: 3,
      'no shared word': 2,
    });
  });

  test('that are as written share a word with every wording of their fact', () => {
    const wrong = questions.filter(
      (question) =>
        question.form === 'as written' &&
        factsOf(question).some(({ written }) => shared(question, written).length === 0),
    );
    expect(wrong).toEqual([]);
  });

  test('that are respelled hang on the respelled word', () => {
    const wrong = questions.filter((question) => {
      if (question.form !== 'respelled') return question.respelling !== undefined;
      const { asked, stored } = question.respelling ?? { asked: '', stored: '' };
      const words = wordsOf(question.text);
      return factsOf(question).some(({ held, subjects }) => {
        const names = contentWords(subjects);
        return (
          !words.includes(asked) ||
          words.includes(stored) ||
          !wordsOf(held).includes(stored) ||
          shared(question, held).some((word) => !names.has(word))
        );
      });
    });
    expect(wrong).toEqual([]);
  });

  test('that share no word have none that begins as a word of the fact does', () => {
    const wrong = questions.filter((question) => {
      if (question.form !== 'no shared word') return false;
      return factsOf(question).some(({ held }) => {
        const beginnings = [...contentWords(held)]
          .filter((word) => word.length >= 4)
          .map((word) => word.slice(0, 4));
        return (
          shared(question, held).length > 0 ||
          [...contentWords(question.text)].some((word) =>
            beginnings.some((beginning) => word.startsWith(beginning)),
          )
        );
      });
    });
    expect(wrong).toEqual([]);
  });
});
