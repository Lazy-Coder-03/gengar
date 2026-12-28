import { describe, expect, test } from 'vitest';
import { secretIn } from '../memory-secrets.ts';
import { cleanMemoryText, contentWords } from '../memory-words.ts';
import { ADDED_FACTS, type AddedFact } from './added-facts.ts';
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
import {
  ANSWERS,
  type Answer,
  CHANGED_ANSWERS,
  OLD_ANSWERS,
  SUBJECTS,
  YEAR_END,
  YEAR_START,
} from './year.ts';

const BENGALI = /\p{Script=Bengali}/u;
const DEVANAGARI = /\p{Script=Devanagari}/u;
// Words that only a Hindi or Bengali sentence in Latin letters holds.
const ROMANISED =
  /\b(hai|hain|mein|mujhe|mera|mere|ko|ka|ke|amar|amader|ami|er|ache|te|hole|jata|hota|ekhon)\b/i;

const subjectNames = Object.values(SUBJECTS).flat();

function isHindiOrBengali(text: string): boolean {
  return BENGALI.test(text) || DEVANAGARI.test(text) || ROMANISED.test(text);
}

function namesASubject(text: string): boolean {
  return subjectNames.some((name) => text.includes(name));
}

function isWholeMessage(fact: AddedFact): boolean {
  return /^Owner: ".+"$/u.test(fact.text);
}

function factsOf(part: AddedFact['part']): AddedFact[] {
  return ADDED_FACTS.filter((fact) => fact.part === part);
}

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

describe('added facts', () => {
  test('are 80, 50 held out and 30 for tuning, half of each part about a name', () => {
    expect(ADDED_FACTS).toHaveLength(80);
    expect(new Set(ADDED_FACTS.map(({ key }) => key)).size).toBe(80);
    expect(new Set(ADDED_FACTS.map(({ text }) => text)).size).toBe(80);
    for (const [part, count] of [
      ['held-out', 50],
      ['tuning', 30],
    ] as const) {
      const facts = factsOf(part);
      expect(facts).toHaveLength(count);
      expect(facts.filter(({ about }) => about === 'name')).toHaveLength(count / 2);
    }
  });

  test('about a name hold a subject of the year, and the everyday ones none', () => {
    const wrong = ADDED_FACTS.filter((fact) =>
      fact.about === 'name'
        ? !namesASubject(fact.text) || !fact.subjects.some((name) => subjectNames.includes(name))
        : namesASubject(`${fact.text} ${fact.subjects.join(' ')}`),
    );
    expect(wrong).toEqual([]);
  });

  test('are in Hindi or Bengali at least 30 times, in script and in Latin letters', () => {
    const texts = ADDED_FACTS.map(({ text }) => text).filter(isHindiOrBengali);
    const inScript = texts.filter((text) => BENGALI.test(text) || DEVANAGARI.test(text));
    expect(texts.length).toBeGreaterThanOrEqual(30);
    expect(inScript.length).toBeGreaterThanOrEqual(8);
    expect(texts.length - inScript.length).toBeGreaterThanOrEqual(8);
  });

  test('are a whole message with no search words in a third of each part or more', () => {
    for (const part of ['held-out', 'tuning'] as const) {
      const facts = factsOf(part);
      expect(facts.filter(isWholeMessage).length).toBeGreaterThanOrEqual(facts.length / 3);
    }
    const wrong = ADDED_FACTS.filter((fact) => {
      if (isWholeMessage(fact)) {
        return fact.searchWords !== '' || fact.subjects.some((name) => !fact.text.includes(name));
      }
      const count = fact.searchWords.split(' ').length;
      return count < 5 || count > 8 || !/^[A-Za-z ]+$/.test(fact.searchWords);
    });
    expect(wrong).toEqual([]);
  });

  test('are one line that is kept as it is and holds no secret, saved within the year', () => {
    const wrong = ADDED_FACTS.filter(
      ({ text, savedAt }) =>
        cleanMemoryText(text) !== text ||
        secretIn(text) !== undefined ||
        savedAt < YEAR_START ||
        savedAt >= YEAR_END,
    );
    expect(wrong).toEqual([]);
  });

  test('have no key that an answer of the year has', () => {
    const answerKeys = new Set(ANSWERS.map(({ key }) => key));
    expect(ADDED_FACTS.filter(({ key }) => answerKeys.has(key))).toEqual([]);
  });
});
