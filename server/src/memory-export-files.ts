import { replaceUnseen } from './code-texts.ts';
import type { MemoryKind } from './memory.ts';
import type { OneMemory } from './memory-reads.ts';
import type { FileForZip } from './zip.ts';

const MOST_NAME_CHARACTERS = 60;
const MOST_NAME_BYTES = 120;
// Room for a number up to `-99999` behind a name that others have too.
const NUMBER_CHARACTERS = 6;
const NO_TOPIC_FILE = 'no-topic';
// What `memorySection` and `replacedLine` write beside the texts is never shorter than this.
const LEAST_BYTES_BESIDE_MEMORY = 120;
const LEAST_BYTES_BESIDE_REPLACED = 40;

// A run of letters and digits, each letter with its marks. The left out ones are drawn as nothing.
const WORDS = /(?:[[\p{L}\p{Nd}]--\p{DI}][\p{M}--\p{DI}]*)+/gv;
// The index has the first name. Windows keeps the others for devices, whatever ending they have.
const KEPT_NAMES = /^(?:index|con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const JOINED_CHARACTERS = new Intl.Segmenter();

// What `replaceUnseen` leaves: private-use and unassigned characters, halves of one, and the sign
// that stands in place of an object.
const OTHER_UNSEEN = /[\p{Co}\p{Cn}\p{Cs}\ufffc]/gu;
const BLANKS = /[\s\u0085]+/g;
// Every ASCII sign but `'",;/?`, which mean nothing in Markdown.
const MARKDOWN_SIGNS = /[!#$%()*+\-.:=@[\\\]^_`{|}~]/g;

// The day in India, the owner's time, whatever time zone the process runs in.
const DAY_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'Asia/Kolkata',
});

export type ExportedMemory = {
  text: string;
  kind: MemoryKind;
  topics: string[];
  /** From 0 to 1. */
  strength: number;
  isPinned: boolean;
  createdAt: Date;
  /** Whether it was saved in place of another, which was learned before it. */
  isChanged: boolean;
  lastUsedAt: Date | null;
  /** A day such as `2027-03-31`. */
  endsOn: string | null;
  /** Each chat once. The address is the server's own and is written as it is. */
  sources: { name: string; address: string }[];
  /** Why there is no source. Null when there is one. */
  sourcesGone: OneMemory['sourcesGone'];
  /** What it took the place of. Empty when that is not asked for. */
  replaced: { text: string; createdAt: Date; replacedAt: Date }[];
};

type Made = {
  on: Date;
  /** Whether the replaced ones were asked for. The index says so, also when there are none. */
  withReplaced: boolean;
};

/** Gives one Markdown file at a time, the index first. Each is made only when it is taken. */
export function* exportFiles(memories: ExportedMemory[], made: Made): Generator<FileForZip> {
  const byTopic = memoriesByTopic(memories);
  const fileNames = fileNamesOf([...byTopic.keys()]);
  const withoutTopic = memories.filter(({ topics }) => topics.length === 0);

  const indexLines = [...byTopic].map(([topic, { length }]) =>
    indexLine(markdownOf(topic), fileNames.get(topic), length),
  );
  if (withoutTopic.length > 0) {
    indexLines.push(indexLine('No topic', NO_TOPIC_FILE, withoutTopic.length));
  }
  const list = indexLines.length > 0 ? `\n${indexLines.join('')}` : '';
  const withReplaced = made.withReplaced ? ' With the memories that were replaced.' : '';
  const madeOn = `Made on ${DAY_FORMAT.format(made.on)}.${withReplaced}`;
  yield { name: 'index.md', text: `# Memories\n\n${madeOn}\n${list}` };

  for (const [topic, itsMemories] of byTopic) {
    yield fileOf(`${fileNames.get(topic)}.md`, markdownOf(topic), itsMemories);
  }
  if (withoutTopic.length > 0) yield fileOf(`${NO_TOPIC_FILE}.md`, 'No topic', withoutTopic);
}

/** The topics by the alphabet. */
function memoriesByTopic(memories: ExportedMemory[]): Map<string, ExportedMemory[]> {
  const byTopic = new Map<string, ExportedMemory[]>();
  for (const memory of memories) {
    for (const topic of memory.topics) {
      const itsMemories = byTopic.get(topic);
      if (itsMemories) itsMemories.push(memory);
      else byTopic.set(topic, [memory]);
    }
  }
  const { compare } = new Intl.Collator('en');
  return new Map([...byTopic].sort(([one], [other]) => compare(one, other)));
}

function indexLine(title: string, fileName: string | undefined, count: number): string {
  return `- [${title}](${fileName}.md): ${count}\n`;
}

function fileOf(name: string, title: string, memories: ExportedMemory[]): FileForZip {
  return { name, text: `# ${title}\n${memories.map(memorySection).join('')}` };
}

function memorySection(memory: ExportedMemory): string {
  const { text, kind, isPinned, createdAt, isChanged, lastUsedAt, endsOn } = memory;
  const { sources, replaced } = memory;
  const lines = [
    `- Strength: ${strengthWord(memory)}`,
    `- Kind: ${kind}`,
    `- ${isChanged ? 'Changed' : 'Learned'}: ${DAY_FORMAT.format(createdAt)}`,
    `- Last used: ${lastUsedAt ? DAY_FORMAT.format(lastUsedAt) : 'not yet'}`,
    `- Ends: ${endsOn === null ? 'no day given' : endDay(endsOn)}`,
    `- Pinned: ${isPinned ? 'yes' : 'no'}`,
  ];
  for (const { name, address } of sources) {
    lines.push(`- Source: [${markdownOf(name)}](${address})`);
  }
  if (sources.length === 0) lines.push(`- Source: ${whyWithoutSource(memory)}`);
  if (replaced.length > 0) lines.push('- Replaced:', ...replaced.map(replacedLine));
  return `\n## ${markdownOf(text)}\n\n${lines.join('\n')}\n`;
}

/**
 * What the memory adds to all files at the least, since it stands whole in the file of each topic.
 * It tells that there is too much before a file is built.
 */
export function leastBytes({ text, topics, sources, replaced }: ExportedMemory): number {
  const texts = [text, ...replaced.map((older) => older.text)];
  for (const { name, address } of sources) texts.push(name, address);
  const bytesInOneFile =
    Buffer.byteLength(texts.join('')) +
    LEAST_BYTES_BESIDE_MEMORY +
    replaced.length * LEAST_BYTES_BESIDE_REPLACED;
  return bytesInOneFile * Math.max(1, topics.length);
}

function replacedLine({ text, createdAt, replacedAt }: ExportedMemory['replaced'][number]): string {
  const learned = DAY_FORMAT.format(createdAt);
  return `  - ${markdownOf(text)} (learned ${learned}, replaced ${DAY_FORMAT.format(replacedAt)})`;
}

/** The words of the page, `web/src/one-memory.tsx`. */
function whyWithoutSource({ sourcesGone }: ExportedMemory): string {
  return sourcesGone === 'before_sources'
    ? 'it was saved before Gengar kept the chat of each memory'
    : 'its chat was deleted';
}

/** The words and limits of the page, `web/src/strength-words.ts`. */
function strengthWord({ strength, isPinned }: ExportedMemory): string {
  if (isPinned) return 'Pinned';
  if (strength >= 0.65) return 'Strong';
  if (strength >= 0.4) return 'Clear';
  if (strength >= 0.15) return 'Fading';
  return 'Faint';
}

/** Postgres has days that `Date` cannot read, such as `infinity`. One must not stop the export. */
function endDay(day: string): string {
  const date = new Date(day);
  return Number.isNaN(date.getTime()) ? markdownOf(day) : DAY_FORMAT.format(date);
}

/** For each topic the name of its file without `.md`. Equal names get a number. */
function fileNamesOf(topics: string[]): Map<string, string> {
  const fileNames = new Map<string, string>();
  const taken = new Set([nameKey(NO_TOPIC_FILE)]);
  // For each beginning the next number to try, so that many equal names take no longer each.
  const nextNumbers = new Map<string, number>();
  for (const topic of topics) {
    const name = safeFileName(topic);
    let freeName = name;
    if (taken.has(nameKey(name))) {
      const cut = cutName(
        name,
        MOST_NAME_CHARACTERS - NUMBER_CHARACTERS,
        MOST_NAME_BYTES - NUMBER_CHARACTERS,
      );
      // A name of the number alone would begin with `-`, which a command reads as an option.
      const start = cut || 'topic';
      let number = nextNumbers.get(nameKey(start)) ?? 2;
      while (taken.has(nameKey(`${start}-${number}`))) number += 1;
      freeName = `${start}-${number}`;
      nextNumbers.set(nameKey(start), number + 1);
    }
    taken.add(nameKey(freeName));
    fileNames.set(topic, freeName);
  }
  return fileNames;
}

/** Windows takes two names for one file when their capital letters are the same. */
function nameKey(name: string): string {
  return name.toUpperCase();
}

/**
 * The name of a file for a topic, without `.md`: its letters and digits in lower case, with one `-`
 * for whatever stands between them.
 */
export function safeFileName(topic: string): string {
  const words = topic.toLowerCase().normalize('NFC').match(WORDS) ?? [];
  const name = cutName(words.join('-'), MOST_NAME_CHARACTERS, MOST_NAME_BYTES);
  if (name === '') return 'topic';
  return KEPT_NAMES.test(name) ? `topic-${name}` : name;
}

/** Ends before the first character, with all that is joined to it, that does not fit. */
function cutName(name: string, mostCharacters: number, mostBytes: number): string {
  if (name.length <= mostCharacters && Buffer.byteLength(name) <= mostBytes) return name;
  let cut = '';
  let characters = 0;
  let bytes = 0;
  for (const { segment } of JOINED_CHARACTERS.segment(name)) {
    characters += [...segment].length;
    bytes += Buffer.byteLength(segment);
    if (characters > mostCharacters || bytes > mostBytes) break;
    cut += segment;
  }
  return cut.replace(/-$/, '');
}

/**
 * A text from outside as one line of Markdown that is drawn as the text itself. What nobody sees is
 * written as its code, at least all that `withCodes` of `web/src/shown-characters.ts` writes so.
 */
function markdownOf(text: string): string {
  const seen = replaceUnseen(text, asCodes).replace(OTHER_UNSEEN, asCodes);
  const line = seen.replace(BLANKS, ' ').trim() || asCodes(text);
  // Some readers of Markdown know no `\` before `<`, so these three are written the way of HTML.
  return line
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(MARKDOWN_SIGNS, '\\$&');
}

function asCodes(characters: string): string {
  return Array.from(characters, (character) => {
    const code = (character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
    return `[U+${code}]`;
  }).join('');
}
