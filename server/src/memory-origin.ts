import type { PoolClient } from 'pg';
import type { NewMemory, NewMemoryCheck, Origin, Refusal } from './memory.ts';
import { secretIn, secretSentence } from './memory-secrets.ts';
import { estimatedTokens, MEMORY_TEXT_TOKENS } from './memory-tokens.ts';
import { cleanMemoryText, contentWords } from './memory-words.ts';

const TEXT_CHARACTERS = 300;
const SUBJECT_CHARACTERS = 60;
const SEARCH_WORDS_CHARACTERS = 300;
// A shorter one, such as "do it", stands in many messages, so it must be all of one.
const SHORTEST_QUOTE = 12;
// A message such as "yes" or "good morning" has fewer, and must not take the place of a memory.
const FEWEST_WORDS_TO_REPLACE = 2;

// What nobody sees must not keep a quote from being found.
const UNSEEN = /[[\p{C}\p{DI}\ufffc\u{1d159}\u{13441}\u{13442}\u{16fe4}]--[\t-\r\u0085]]/gv;
const BLANKS = /[\s\u0085\u2800]+/g;
const IN_WORD = /[\p{L}\p{M}\p{N}]/u;

export const NO_SOURCE: Refusal = refusal(
  'no_source',
  'the quote stands in no message the owner sent in this chat. Quote at least 12 characters of one, word for word, or a shorter message as a whole.',
);

export const checkNewMemory: NewMemoryCheck = async (client, input, origin) => {
  const text = cleanWholeText(input.text);
  if (typeof text !== 'string') return text;
  const subjects = cleanSubjects(input.subjects);
  const searchWords = cleanSearchWords(input.searchWords);
  const secret = secretRefusal(text, [...subjects, searchWords]);
  if (secret) return secret;

  // Nothing is locked while the texts are compared. The text of a message never changes.
  const source = await findSource(client, input.quote, origin.chatId);
  if (!source) return NO_SOURCE;
  if (!(await lockSourcesAndReply(client, [source.id], origin))) {
    return refusal('no_source', 'the reply that asked for it has ended.');
  }

  if (!(await holdsOtherText(client, origin.chatId))) {
    const leftOut: string[] = [];
    if (subjects.length < input.subjects.length) leftOut.push('subjects');
    if (input.searchWords !== '' && searchWords === '') leftOut.push('searchWords');
    return { text, subjects, searchWords, sourceMessageId: source.id, leftOut };
  }
  return ownersMessageOnly(client, input, origin, subjects, source);
};

type Source = { id: string; text: string };

/**
 * The memory without a word, an order or a negation of the agent. It holds the whole message, since
 * a part of one can say the opposite.
 */
async function ownersMessageOnly(
  client: PoolClient,
  input: NewMemory,
  origin: Origin,
  cleanedSubjects: string[],
  source: Source,
): ReturnType<NewMemoryCheck> {
  const text = messageAsMemory(source.text);
  if (typeof text !== 'string') return text;
  const subjects = subjectsInText(source.text, cleanedSubjects);
  const secret = secretRefusal(text, subjects);
  if (secret) return secret;
  const replaced = input.replaces ?? [];
  if (replaced.length > 1) {
    return refusal(
      'not_owner_words',
      'this chat holds text that is not from the owner, so a memory can replace only one other here.',
    );
  }
  if (replaced.length === 1 && !(await isAnswered(client, source.id, origin))) {
    return refusal(
      'not_owner_words',
      'this chat holds text that is not from the owner, so only the message you are answering can replace a memory here. Save it without replacing one.',
    );
  }
  if (replaced.length === 1 && contentWords(source.text).size < FEWEST_WORDS_TO_REPLACE) {
    return refusal(
      'not_owner_words',
      'this message of the owner says too little to replace a memory. Ask the owner to say what changed.',
    );
  }

  const [replacedId] = replaced;
  if (replacedId !== undefined && (await wouldReplaceAgain(client, source.id, text, replacedId))) {
    return refusal(
      'not_owner_words',
      'this chat holds text that is not from the owner, so one message of the owner can replace only one memory here, and this one already did. Save it without replacing one.',
    );
  }

  const leftOut = ['text'];
  if (subjects.length < input.subjects.length) leftOut.push('subjects');
  if (input.searchWords !== '') leftOut.push('searchWords');
  if (input.endsOn !== undefined) leftOut.push('endsOn');
  if ((input.links ?? []).length > 0) leftOut.push('links');
  if (input.suggestPin === true) leftOut.push('suggestPin');
  return { text, subjects, searchWords: '', sourceMessageId: source.id, leftOut };
}

/**
 * Whether the running reply answers this message. Older messages may not replace a memory: text from
 * a file or a repo could else make the agent replace one behind each message of a long chat.
 */
async function isAnswered(
  client: PoolClient,
  messageId: string,
  { chatId, replyId }: Origin,
): Promise<boolean> {
  const { rows } = await client.query<{ id: string }>(
    `select id from messages where chat_id = $1 and role = 'user' and id < $2
     order by id desc limit 1`,
    [chatId, replyId],
  );
  return rows[0]?.id === messageId;
}

/**
 * Without this limit, text from a file or a repo could make the agent replace one memory after
 * another behind the same harmless message. The memory that holds the message itself may be named,
 * since a save leaves it as it is. The lock on the chat lets a second save of the message look only
 * after the first has ended.
 */
async function wouldReplaceAgain(
  client: PoolClient,
  messageId: string,
  text: string,
  replacedId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ hasReplaced: boolean }>(
    `select exists (
       select from memory_sources join memories on memories.replaced_by = memory_sources.memory_id
       where memory_sources.message_id = $1
     ) as "hasReplaced"`,
    [messageId],
  );
  if (!rows[0]?.hasReplaced) return false;
  const known = await client.query<{ id: string }>(
    'select id from memories where text = $1 and replaced_at is null',
    [text],
  );
  return known.rows[0]?.id !== replacedId;
}

/** Never cut off, because the end of a text can turn what it says. */
export function cleanWholeText(text: string): string | Refusal {
  const whole = cleanMemoryText(text, { characters: Number.POSITIVE_INFINITY });
  if (typeof whole !== 'string') return whole;
  if (whole.length > TEXT_CHARACTERS) {
    return refusal('text', 'it is longer than 300 characters. Shorten it.');
  }
  return cleanMemoryText(whole);
}

export function cleanSubjects(subjects: (string | null)[]): string[] {
  return subjects
    .map((subject) => cleanMemoryText(subject ?? '', { characters: SUBJECT_CHARACTERS }))
    .filter((subject) => typeof subject === 'string');
}

export function cleanSearchWords(searchWords: string): string {
  const cleaned = cleanMemoryText(searchWords, { characters: SEARCH_WORDS_CHARACTERS });
  return typeof cleaned === 'string' ? cleaned : '';
}

export function secretRefusal(text: string, others: string[]): Refusal | undefined {
  for (const member of [text, ...others]) {
    const kind = secretIn(member);
    if (kind) return { refused: 'secret', sentence: secretSentence(kind) };
  }
  // A name in one member and its number in another are a secret only together, and some secrets are
  // found only behind their name.
  const joined = [[text, ...others].join(' '), [...others, text].join(' ')];
  if (!joined.some((members) => secretIn(members) !== undefined)) return undefined;
  return refusal(
    'secret',
    'the text together with the subjects or search words reads as a secret, and secrets are never kept as a memory. If there is none, leave those out.',
  );
}

function refusal(refused: Refusal['refused'], reason: string): Refusal {
  return { refused, sentence: `Not saved: ${reason}` };
}

/** The newest message with the quote, also when it is too long, because it may correct older ones. */
export async function findSource(
  client: PoolClient,
  quote: string,
  chatId: string,
): Promise<Source | undefined> {
  const wanted = comparable(quote);
  if (wanted === '') return undefined;
  const isShort = [...wanted].length < SHORTEST_QUOTE;
  const { rows } = await client.query<Source>(
    "select id, text from messages where chat_id = $1 and role = 'user' order by id desc",
    [chatId],
  );
  return rows.find(({ text }) => {
    const message = comparable(text);
    return isShort ? message === wanted : placesOf(wanted, message).length > 0;
  });
}

function messageAsMemory(message: string): string | Refusal {
  const cleaned = cleanMemoryText(message, { characters: Number.POSITIVE_INFINITY });
  if (typeof cleaned !== 'string') return cleaned;
  const text = `Owner: "${cleaned}"`;
  if (text.length > TEXT_CHARACTERS || estimatedTokens(text) > MEMORY_TEXT_TOKENS) {
    return refusal(
      'text',
      'this chat holds text that is not from the owner, so only a whole message of the owner is stored, and this one is too long. Ask the owner to say it in a short message of its own.',
    );
  }
  return text;
}

/** False when a message is gone or the reply no longer runs. The lowest id is locked first. */
export async function lockSourcesAndReply(
  client: PoolClient,
  sourceIds: string[],
  { chatId, replyId }: Origin,
): Promise<boolean> {
  const messages = await client.query(
    'select id from messages where id = any($1::bigint[]) order by id for key share',
    [sourceIds],
  );
  // The lock keeps the reply running until all is stored, so no clear can come before it.
  const reply = await client.query(
    `select id from messages
     where id = $1 and chat_id = $2 and status = 'running' for no key update`,
    [replyId, chatId],
  );
  return messages.rowCount === new Set(sourceIds).size && reply.rowCount === 1;
}

/** The lock on the chat keeps the answer true until the end of the transaction. */
export async function holdsOtherText(client: PoolClient, chatId: string): Promise<boolean> {
  const { rows } = await client.query(
    `select has_other_text or has_read_code as holds_other_text
     from chats where id = $1 for no key update`,
    [chatId],
  );
  return rows[0].holds_other_text;
}

/** The same for two texts that differ only in case, width, blanks and what nobody sees. */
function comparable(text: string): string {
  return (
    text
      .replace(UNSEEN, '')
      // Putting a long run of marks in order takes time that grows with the square of its length.
      // U+FF9E and U+FF9F are letters that become marks.
      .replace(/([\p{M}\uff9e\uff9f]{4})[\p{M}\uff9e\uff9f]+/gu, '$1')
      .normalize('NFKC')
      .toLowerCase()
      .replace(BLANKS, ' ')
      .trim()
  );
}

/** The subjects that stand in the text as whole words. */
export function subjectsInText(text: string, subjects: string[]): string[] {
  const compared = comparable(text);
  return subjects.filter((subject) => holdsWords(compared, comparable(subject)));
}

/** Whether the words stand there whole: "art" does not stand in "start". */
function holdsWords(message: string, words: string): boolean {
  return placesOf(words, message).some((place) => {
    const before = message.charAt(place - 1);
    const after = message.charAt(place + words.length);
    return !IN_WORD.test(before) && !IN_WORD.test(after);
  });
}

/**
 * Every place where a part starts in a text, by the method of Knuth, Morris and Pratt. The time of
 * `indexOf` can grow with the product of both lengths, which takes seconds for a long hostile quote.
 */
function placesOf(part: string, text: string): number[] {
  // For each length of a beginning of the part, how much of its end is a beginning too.
  const shorterMatch = [0, 0];
  let matched = 0;
  for (let index = 1; index < part.length; index += 1) {
    while (matched > 0 && part[index] !== part[matched]) matched = shorterMatch[matched] ?? 0;
    if (part[index] === part[matched]) matched += 1;
    shorterMatch.push(matched);
  }

  const places: number[] = [];
  matched = 0;
  for (let index = 0; index < text.length; index += 1) {
    while (matched > 0 && text[index] !== part[matched]) matched = shorterMatch[matched] ?? 0;
    if (text[index] === part[matched]) matched += 1;
    if (matched < part.length) continue;
    places.push(index + 1 - part.length);
    matched = shorterMatch[matched] ?? 0;
  }
  return places;
}
