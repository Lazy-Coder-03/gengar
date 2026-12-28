import { describe, expect, test } from 'vitest';
import { contentWords } from '../memory-words.ts';
import {
  HELD_OUT_NO_MEMORY_MESSAGES,
  HELD_OUT_QUESTIONS,
  type Message,
  NO_MEMORY_MESSAGES,
  QUESTIONS,
  type Question,
  TUNING_NO_MEMORY_MESSAGES,
  TUNING_QUESTIONS,
} from './questions.ts';
import { ANSWERS, type Answer, CHANGED_ANSWERS, OLD_ANSWERS, SUBJECTS } from './year.ts';

const BENGALI = /\p{Script=Bengali}/u;
const DEVANAGARI = /\p{Script=Devanagari}/u;

const oldEnd = CHANGED_ANSWERS + OLD_ANSWERS;
const changedKeys = new Set(ANSWERS.slice(0, CHANGED_ANSWERS).map((answer) => answer.key));
const oldKeys = new Set(ANSWERS.slice(CHANGED_ANSWERS, oldEnd).map((answer) => answer.key));

function answerOf(question: Question): Answer {
  return ANSWERS.find(({ key }) => key === question.key) as Answer;
}

/** The row of the answer as every pattern of its topic words it. */
function rowsOf(answer: Answer): string[] {
  const patterns = [...answer.topic.english, ...answer.topic.mixed];
  return patterns.map((pattern) =>
    pattern.replace('{who}', answer.subject).replace('{what}', answer.detail),
  );
}

function languageAndForm({ language, text }: Message): string {
  if (language === 'english') return 'english';
  const isInScript = BENGALI.test(text) || DEVANAGARI.test(text);
  return `${language} ${isInScript ? 'script' : 'romanised'}`;
}

function countByLanguage(messages: Message[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const message of messages) {
    const name = languageAndForm(message);
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

function countByKind(questions: Question[]) {
  const changed = questions.filter(({ key }) => changedKeys.has(key)).length;
  const old = questions.filter(({ key }) => oldKeys.has(key)).length;
  return { changed, old, rest: questions.length - changed - old };
}

/** Each run of four words, so that a question that lifts a phrase from its row is caught. */
function runsOfFour(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{M}\p{Nd}]+/gu) ?? [];
  return words.slice(3).map((_, start) => words.slice(start, start + 4).join(' '));
}

describe('the questions', () => {
  test('ask once about each of the 80 answers', () => {
    expect(QUESTIONS.map(({ key }) => key)).toEqual(ANSWERS.map(({ key }) => key));
  });

  test('are drawn into 30 for tuning and 50 held out, every kind in proportion', () => {
    expect(countByKind(TUNING_QUESTIONS)).toEqual({ changed: 9, old: 6, rest: 15 });
    expect(countByKind(HELD_OUT_QUESTIONS)).toEqual({ changed: 15, old: 10, rest: 25 });
    expect(new Set([...TUNING_QUESTIONS, ...HELD_OUT_QUESTIONS])).toEqual(new Set(QUESTIONS));
  });

  test('are in Hindi or Bengali 32 times, both forms, in proportion in both parts', () => {
    expect(countByLanguage(TUNING_QUESTIONS)).toEqual({
      english: 18,
      'hindi script': 3,
      'hindi romanised': 3,
      'bengali script': 3,
      'bengali romanised': 3,
    });
    expect(countByLanguage(HELD_OUT_QUESTIONS)).toEqual({
      english: 30,
      'hindi script': 5,
      'hindi romanised': 5,
      'bengali script': 5,
      'bengali romanised': 5,
    });
  });

  test('are written in the script of the language they are marked with', () => {
    const wrong = [...QUESTIONS, ...NO_MEMORY_MESSAGES].filter(
      ({ language, text }) =>
        (BENGALI.test(text) && language !== 'bengali') ||
        (DEVANAGARI.test(text) && language !== 'hindi'),
    );
    expect(wrong).toEqual([]);
  });

  test('never hold the detail that answers them, or the one before it', () => {
    const wrong = QUESTIONS.filter((question) => {
      const answer = answerOf(question);
      const asked = contentWords(question.text);
      const details = `${answer.detail} ${answer.earlierDetail ?? ''}`;
      const subject = contentWords(answer.subject);
      return [...contentWords(details)].some((word) => asked.has(word) && !subject.has(word));
    });
    expect(wrong).toEqual([]);
  });

  test('do not copy the text of their answer, however it is worded', () => {
    const wrong = QUESTIONS.filter((question) => {
      const asked = question.text.toLowerCase();
      const phrases = new Set(runsOfFour(question.text));
      return rowsOf(answerOf(question)).some(
        (row) =>
          asked.includes(row.toLowerCase()) || runsOfFour(row).some((run) => phrases.has(run)),
      );
    });
    expect(wrong).toEqual([]);
  });

  test('share a content word with every wording of at least 8 of the 16 old answers', () => {
    const sharing = QUESTIONS.filter((question) => {
      if (!oldKeys.has(question.key)) return false;
      const asked = contentWords(question.text);
      return rowsOf(answerOf(question)).every((row) =>
        [...contentWords(row)].some((word) => asked.has(word)),
      );
    });
    expect(sharing.length).toBeGreaterThanOrEqual(8);
  });
});

describe('the messages that need no memory', () => {
  test('are 10 for tuning and 20 held out, the languages in proportion', () => {
    expect(NO_MEMORY_MESSAGES).toHaveLength(30);
    expect(TUNING_NO_MEMORY_MESSAGES).toHaveLength(10);
    expect(HELD_OUT_NO_MEMORY_MESSAGES).toHaveLength(20);
    expect(new Set(NO_MEMORY_MESSAGES.map(({ text }) => text)).size).toBe(30);
    expect(countByLanguage(TUNING_NO_MEMORY_MESSAGES)).toEqual({
      english: 6,
      'hindi script': 1,
      'hindi romanised': 1,
      'bengali script': 1,
      'bengali romanised': 1,
    });
    expect(countByLanguage(HELD_OUT_NO_MEMORY_MESSAGES)).toEqual({
      english: 14,
      'hindi script': 1,
      'hindi romanised': 2,
      'bengali script': 2,
      'bengali romanised': 1,
    });
  });

  test('name nobody and nothing that the year speaks of', () => {
    const wrong = NO_MEMORY_MESSAGES.filter(({ text }) =>
      ANSWERS.some(({ subject }) => text.includes(subject)),
    );
    expect(wrong).toEqual([]);
  });

  // The owner has these, so a message that speaks of one is helped by what the year says of it.
  test('speak of no product that the owner has', () => {
    const productWords = contentWords(SUBJECTS.product.join(' '));
    const wrong = NO_MEMORY_MESSAGES.filter(({ text }) =>
      [...contentWords(text)].some((word) => productWords.has(word)),
    );
    expect(wrong).toEqual([]);
  });
});
