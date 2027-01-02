import { replaceUnseen } from './code-texts.ts';

const WORDS_LIMIT = 200;
const NAME_LIMIT = 80;
const TASK_LIMIT = 2_000;

const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
// They turn the order of the letters after them, so the owner would read other words.
const TURNS_TEXT = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
// Nobody sees them, and a model reads them. Some flags hold them too, and are refused with them.
const TAG = /[\u{E0000}-\u{E007F}]/u;
// Assigned to nothing, private, or drawn as nothing.
const WITHOUT_SIGN = /[\uFFFC\p{Co}\p{Cn}]/u;
// Bengali keyboards end a word such as বাহ্ with U+200C, and nothing shows it there. U+200D can change
// how the last letter is drawn, as in Malayalam, and the word stays readable without it. The joiner
// after an emoji or its form selector belongs to the emoji, also where that is a letter, such as ℹ.
const JOINER_AFTER_WORD =
  /(?<=[[\p{L}\p{M}]--[\p{DI}\p{ExtPict}]])[\u200c\u200d](?![\p{L}\p{M}])/gv;
// Drawn as a space, and not the same to whoever compares or searches.
const OTHER_BLANK = /[\p{Zs}--\u0020]/v;
// Drawn on the blank before it, or on whatever stands in front of the text.
const MARK_WITHOUT_LETTER = /(?:^|\s)\p{M}/u;

/** The words as they are checked and kept. */
export function storedWords(words: string): string {
  return words.replace(JOINER_AFTER_WORD, '').trim();
}

/**
 * The same for the name of a loop and the words of a run, which are one line of a notification. A row
 * of spaces could push a second sentence onto a line of its own.
 */
export function storedLine(words: string): string {
  return storedWords(words).replace(/ {2,}/g, ' ');
}

/** The sentence for the first thing that is wrong in the words of a reminder, or undefined. */
export function whyWrongWords(words: string): string | undefined {
  const stored = storedWords(words);
  if (stored === '') return 'Not saved: the reminder has no words.';
  if (lengthOf(stored) > WORDS_LIMIT) {
    return `Not saved: the words are longer than ${WORDS_LIMIT} characters. Shorten them.`;
  }
  if (NOT_ONE_LINE.test(stored)) {
    return 'Not saved: the words hold a line break or a control character. Write them in one line.';
  }
  const hidden = hiddenIn(stored);
  return hidden && `Not saved: the words hold ${hidden}. Leave it out.`;
}

/**
 * The same for the words of a run. Text that the run read can have chosen them, and with wide blanks
 * a second sentence would look like one of Gengar's.
 */
export function whyWrongRunWords(words: string): string | undefined {
  const stored = storedLine(words);
  const misplaced = misplacedIn(stored);
  return whyWrongWords(stored) ?? (misplaced && `Not saved: the words hold ${misplaced}`);
}

/** The sentence for the first thing that is wrong in the name of a loop, or undefined. */
export function whyWrongName(name: string): string | undefined {
  const stored = storedLine(name);
  if (stored === '') return 'The loop has no name.';
  if (lengthOf(stored) > NAME_LIMIT) {
    return `The name is longer than ${NAME_LIMIT} characters. Shorten it.`;
  }
  if (NOT_ONE_LINE.test(stored)) {
    return 'The name holds a line break or a control character. Write it in one line.';
  }
  return whyMisleading('name', stored);
}

/** The sentence for the first thing that is wrong in the task of a loop, or undefined. */
export function whyWrongTask(task: string): string | undefined {
  const stored = storedWords(task);
  if (stored === '') return 'The loop has no task.';
  if (lengthOf(stored) > TASK_LIMIT) {
    return `The task is longer than ${TASK_LIMIT.toLocaleString('en')} characters. Shorten it.`;
  }
  if (NOT_ONE_LINE.test(stored.replaceAll('\n', ' '))) {
    return 'The task holds a control character. Leave it out.';
  }
  return whyMisleading('task', stored);
}

/** Stricter than for a reminder: a loop acts on its text while nobody looks. */
function whyMisleading(part: 'name' | 'task', stored: string): string | undefined {
  const hidden = hiddenIn(stored);
  if (hidden) return `The ${part} holds ${hidden}. Leave it out.`;
  const misplaced = misplacedIn(stored);
  return misplaced && `The ${part} holds ${misplaced}`;
}

/** What it is, and what to do about it. */
function misplacedIn(stored: string): string | undefined {
  if (OTHER_BLANK.test(stored)) {
    return 'a blank that only looks like a space. Write a plain space.';
  }
  if (MARK_WITHOUT_LETTER.test(stored)) {
    return 'an accent or vowel sign without its letter. Leave it out.';
  }
  return undefined;
}

function hiddenIn(stored: string): string | undefined {
  if (TURNS_TEXT.test(stored)) return 'a hidden character that turns the direction of text';
  if (TAG.test(stored)) return 'a hidden tag character';
  // The joiners of a word and of an emoji stay.
  if (WITHOUT_SIGN.test(stored) || replaceUnseen(stored, () => '') !== stored) {
    return 'a hidden character that shows nothing';
  }
  return undefined;
}

/** Counted as the database counts, where an emoji is one and not two. */
function lengthOf(text: string): number {
  return [...text].length;
}
