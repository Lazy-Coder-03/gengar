import { hasWords } from './command-card-state.ts';
import { tokensAbout } from './figure-words.ts';
import { withCodes } from './shown-characters.ts';
import type { ToolCall } from './types.ts';

type KnownKind =
  'command' | 'read' | 'write' | 'file-search' | 'web-search' | 'web-page' | 'subagent';

export type StepKind = KnownKind | `tool ${string}`;

/** `tool` is the agent's word and is drawn apart from the page's own words around it. */
export type LineWords = { before: string; tool: string | undefined; after: string };

// Each pair is for one step and for several. `{n}` is their number and `{tool}` the tool's name.
type KindWords = {
  running: [string, string];
  done: [string, string];
  nouns: [string, string];
  one: string; // what "failed" or "was cut off" is said of
  capitalisedNoun: string;
};

const KNOWN_WORDS: Record<KnownKind, KindWords> = {
  command: {
    running: ['Working on a command', 'Working on {n} commands'],
    done: ['Ran a command', 'Ran {n} commands'],
    nouns: ['command', 'commands'],
    one: 'A command',
    capitalisedNoun: 'Command',
  },
  read: {
    running: ['Reading a file', 'Reading {n} files'],
    done: ['Read a file', 'Read {n} files'],
    nouns: ['read', 'reads'],
    one: 'A read',
    capitalisedNoun: 'Read',
  },
  write: {
    running: ['Changing a file', 'Making {n} file changes'],
    done: ['Changed a file', 'Made {n} file changes'],
    nouns: ['file change', 'file changes'],
    one: 'A file change',
    capitalisedNoun: 'File change',
  },
  'file-search': {
    running: ['Searching files', 'Searching files {n} times'],
    done: ['Searched files', 'Searched files {n} times'],
    nouns: ['file search', 'file searches'],
    one: 'A file search',
    capitalisedNoun: 'File search',
  },
  'web-search': {
    running: ['Searching the web', 'Searching the web {n} times'],
    done: ['Searched the web', 'Searched the web {n} times'],
    nouns: ['web search', 'web searches'],
    one: 'A web search',
    capitalisedNoun: 'Web search',
  },
  'web-page': {
    running: ['Reading a web page', 'Reading {n} web pages'],
    done: ['Read a web page', 'Read {n} web pages'],
    nouns: ['web page', 'web pages'],
    one: 'A web page',
    capitalisedNoun: 'Web page',
  },
  subagent: {
    running: ['A subagent is working', '{n} subagents are working'],
    done: ['A subagent did a task', 'Subagents did {n} tasks'],
    nouns: ['subagent task', 'subagent tasks'],
    one: 'A subagent task',
    capitalisedNoun: 'Subagent task',
  },
};

const OTHER_TOOL_WORDS: KindWords = {
  running: ['Using {tool}', 'Using {tool}, {n} times'],
  done: ['Used {tool}', 'Used {tool} {n} times'],
  nouns: ['use of {tool}', 'uses of {tool}'],
  one: '{tool}',
  capitalisedNoun: '{tool}',
};

// Maps, so that a status such as `constructor` finds nothing.
const ENDED_WORDS = new Map([
  ['failed', 'failed'],
  ['interrupted', 'was cut off'],
  ['taken_back', 'was taken back'],
]);

const STATE_WORDS = new Map([
  ['running', 'Running'],
  ['failed', 'Failed'],
  ['interrupted', 'Cut off'],
  ['taken_back', 'Taken back'],
]);

// In the order a line counts them.
const COUNTED_STATUSES = [
  ['done', 'done'],
  ['running', 'running'],
  ['failed', 'failed'],
  ['interrupted', 'cut off'],
  ['taken_back', 'taken back'],
] as const;

// A line never breaks between a number and what it counts.
const NO_BREAK = '\u00A0';

const TOOL_NAME_SHOWN = 40;
const SUBJECT_LENGTH = 200;
const LONGEST_INDENTED = 200_000;

export function stepKind(name: string): StepKind {
  switch (name) {
    case 'Bash':
      return 'command';
    case 'Read':
      return 'read';
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'write';
    case 'Grep':
    case 'Glob':
      return 'file-search';
    case 'WebSearch':
      return 'web-search';
    case 'WebFetch':
      return 'web-page';
    case 'Agent':
    case 'Task':
      return 'subagent';
    default:
      return `tool ${name}`;
  }
}

function isKnownKind(kind: StepKind): kind is KnownKind {
  return Object.hasOwn(KNOWN_WORDS, kind);
}

function kindWords(kind: StepKind): KindWords {
  return isKnownKind(kind) ? KNOWN_WORDS[kind] : OTHER_TOOL_WORDS;
}

/** The words of one line. The steps of a line that is no whole run are all of one kind. */
export function lineWords(
  steps: ToolCall[],
  as: 'kind' | 'run' | 'allowed',
  stepsUnder: ToolCall[], // directly under these steps, when they are subagents
): LineWords {
  const [first] = steps;
  if (!first) throw new Error('A step line has no step');
  const count = steps.length;
  const name = shownToolName(first.name);

  if (as === 'run') {
    const counted = countedStatuses(steps, COUNTED_STATUSES.slice(1));
    return filled(`{n} steps${counted}`, count, name);
  }

  const status = steps.every((step) => step.status === first.status) ? first.status : undefined;
  if (as === 'allowed') {
    if (status === 'running') return filled('Working on the command you allowed', count, name);
    if (status === 'done') return filled('Ran the command you allowed', count, name);
    const ended = ENDED_WORDS.get(first.status);
    if (ended) return filled(`The command you allowed ${ended}`, count, name);
  }

  const kind = stepKind(first.name);
  const words = kindWords(kind);
  const form = count === 1 ? 0 : 1;
  if (status === 'running') {
    if (kind === 'subagent' && count === 1 && stepsUnder.length > 0) {
      const unit = stepsUnder.length === 1 ? 'step' : 'steps';
      return filled(`${words.running[0]}, {n} ${unit} so far`, stepsUnder.length, name);
    }
    return filled(words.running[form], count, name);
  }
  if (status === 'done') {
    const failed = kind === 'subagent' ? failedStepsWord(stepsUnder) : undefined;
    return filled(failed ? `${words.done[form]}, ${failed}` : words.done[form], count, name);
  }
  if (count === 1) {
    const ended = ENDED_WORDS.get(first.status);
    return filled(ended ? `${words.one} ${ended}` : words.capitalisedNoun, count, name);
  }
  const counted = countedStatuses(steps, COUNTED_STATUSES);
  return filled(`{n} ${words.nouns[1]}${counted}`, count, name);
}

/** Such as "2 steps failed", for what stands directly under subagents that are done. */
export function failedStepsWord(stepsUnder: ToolCall[]): string | undefined {
  const failed = stepsUnder.filter((step) => step.status === 'failed').length;
  if (failed === 0) return undefined;
  return `${failed}${NO_BREAK}${failed === 1 ? 'step' : 'steps'} failed`;
}

// A status the page does not know is in none of the parts.
function countedStatuses(
  steps: ToolCall[],
  statuses: readonly (readonly [string, string])[],
): string {
  const parts: string[] = [];
  for (const [status, word] of statuses) {
    const count = steps.filter((step) => step.status === status).length;
    if (count > 0) parts.push(`${count}${NO_BREAK}${word}`);
  }
  if (parts.length === 0) return '';
  return `: ${parts.join(', ')}`;
}

// The phrase is split before the name goes anywhere, so nothing in a name is read as a placeholder.
function filled(phrase: string, count: number, name: string): LineWords {
  const [before = '', after] = phrase.replace('{n} ', `${count}${NO_BREAK}`).split('{tool}');
  if (after === undefined) return { before, tool: undefined, after: '' };
  return { before, tool: name, after };
}

// Only a connector's tool is rewritten: another name with blanks could read as words of the page.
function shownToolName(name: string): string {
  const connector = /^mcp__(.+?)__(.+)$/s.exec(name);
  const written = connector ? `${connector[1]}: ${connector[2]?.replaceAll('_', ' ')}` : name;
  return cutAfter(withCodes(written), TOOL_NAME_SHOWN);
}

/** Counted in characters, so that no emoji is cut in half. */
export function cutAfter(text: string, length: number): string {
  const characters = [...text];
  if (characters.length <= length) return text;
  return `${characters.slice(0, length).join('')}…`;
}

/** The input of a step, or nothing when its text is not whole JSON, as a cut one is not. */
export function readInput(inputText: string): unknown | undefined {
  try {
    return JSON.parse(inputText);
  } catch {
    // Parsing a string fails only on text that is not JSON.
    return undefined;
  }
}

function textMember(input: unknown, name: string): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const value: unknown = (input as Record<string, unknown>)[name];
  return typeof value === 'string' ? value : undefined;
}

/** One line that says what a step is about. Only a noun is the page's own word. */
export function stepSubject(step: ToolCall): { text: string; isFromAgent: boolean } {
  const kind = stepKind(step.name);
  if (!isKnownKind(kind)) return fromAgent(shownToolName(step.name));
  const input = readInput(step.inputText);

  if (kind === 'file-search' || kind === 'web-search') {
    const sought = textMember(input, kind === 'file-search' ? 'pattern' : 'query');
    if (!hasWords(sought)) return noun(kind);
    // Two characters are kept for the quotes, so that a cut keeps the closing one.
    return fromAgent(`“${atMost(withCodes(onOneLine(sought)), SUBJECT_LENGTH - 2)}”`);
  }

  const subject = subjectOfInput(kind, input);
  if (!hasWords(subject)) return noun(kind);
  return fromAgent(subject);
}

function subjectOfInput(kind: KnownKind, input: unknown): string | undefined {
  switch (kind) {
    case 'command': {
      const command = textMember(input, 'command')?.trim();
      const line = command
        ?.split(/\r\n|\r|\n/)
        .find(hasWords)
        ?.trim();
      return line === undefined || line === command ? line : `${withCodes(line)} …`;
    }
    case 'read':
    case 'write':
      return lastParts(textMember(input, 'file_path') ?? textMember(input, 'notebook_path'));
    case 'web-page':
      return hostOf(textMember(input, 'url'));
    default:
      return textMember(input, 'description');
  }
}

// A path with nothing before its last two parts is shown as it is.
function lastParts(path: string | undefined): string | undefined {
  const parts = path?.split('/').filter((part) => part !== '') ?? [];
  if (parts.length === 0) return undefined;
  if (parts.length <= 2) return path;
  return `…/${parts.slice(-2).join('/')}`;
}

function hostOf(address: string | undefined): string | undefined {
  if (address === undefined || !URL.canParse(address)) return undefined;
  return new URL(address).host;
}

function fromAgent(text: string) {
  return { text: atMost(withCodes(onOneLine(text)), SUBJECT_LENGTH), isFromAgent: true };
}

// The … of a cut counts towards the length.
function atMost(text: string, length: number): string {
  if ([...text].length <= length) return text;
  return cutAfter(text, length - 1);
}

function noun(kind: KnownKind) {
  return { text: KNOWN_WORDS[kind].capitalisedNoun, isFromAgent: false };
}

function onOneLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, ' ');
}

/** The word a row adds to a step that is not done. */
export function stateWord(status: string): string | undefined {
  return STATE_WORDS.get(status);
}

export function detailSentence(step: ToolCall, isAlwaysAllowed: boolean): string | undefined {
  switch (step.status) {
    case 'failed':
      return failedSentence(step);
    case 'interrupted':
      return 'Cut off: the reply ended before this step did. It may have done part of its work.';
    case 'taken_back':
      return 'Taken back by the agent’s program. It may have run all the same, and what it did is not undone.';
    case 'done':
      return isAlwaysAllowed ? 'You always allow this command, so it did not ask.' : undefined;
    default:
      return undefined;
  }
}

// A failed command may have changed something, which another failed step is not said to have.
function failedSentence({ name, result }: ToolCall): string {
  const isCommand = stepKind(name) === 'command';
  if (!hasWords(result)) {
    if (!isCommand) return 'Failed, with no result.';
    return 'Failed, with no result. The command may have run in part or not at all.';
  }
  if (!isCommand) return 'Failed. The result says more.';
  return 'Failed. The command may have run in part or not at all. The result says more.';
}

type ShownInput = { label: string; text: string; agentNote?: string; notStored?: string };

// The label and the member of the input that is shown by itself. Any other input is shown whole.
const SHOWN_MEMBERS: Partial<Record<StepKind, { label: string; member: string }>> = {
  command: { label: 'Command', member: 'command' },
  read: { label: 'File', member: 'file_path' },
  'file-search': { label: 'Search', member: 'pattern' },
  'web-search': { label: 'Search', member: 'query' },
  'web-page': { label: 'Address', member: 'url' },
  subagent: { label: 'Task', member: 'prompt' },
};

const NOT_STORED_SENTENCES = new Map([
  ['too_large', 'The input was too large to keep.'],
  ['too_deeply_nested', 'The input was too deeply nested to keep.'],
  ['fact', 'The input is not kept, because it could hold a secret.'],
  ['points', 'The points are not kept with this step, because one of them could hold a secret.'],
]);

export function shownInput(name: string, input: unknown): ShownInput {
  const notStored = notStoredSentence(input);
  if (notStored) return { label: 'Input', text: '', notStored };

  const kind = stepKind(name);
  const shown = SHOWN_MEMBERS[kind];
  const text = shown && textMember(input, shown.member);
  if (!shown || text === undefined) return { label: 'Input', text: asJson(input) };

  const agentNote = kind === 'command' ? textMember(input, 'description') : undefined;
  if (!hasWords(agentNote)) return { label: shown.label, text };
  return { label: shown.label, text, agentNote };
}

// `JSON.stringify` gives no text for `undefined`, which is what an input that did not parse is.
function asJson(input: unknown): string {
  const indented = JSON.stringify(input, null, 2) ?? '';
  // Many small values far inside others would get so long that the page runs out of memory.
  return indented.length > LONGEST_INDENTED ? JSON.stringify(input) : indented;
}

// The server stores this one member in place of an input that it does not keep.
function notStoredSentence(input: unknown): string | undefined {
  const reason = textMember(input, 'notStored');
  if (reason === undefined || Object.keys(input as object).length !== 1) return undefined;
  return NOT_STORED_SENTENCES.get(reason);
}

export const CLEARED_SENTENCE = 'Chat cleared. Gengar starts anew from here.';

export function compactionSentence(step: ToolCall): string {
  if (step.status === 'running') return 'Compacting the chat';
  if (step.status !== 'done') return 'The chat was not compacted.';

  const input = readInput(step.inputText);
  const before = tokenCount(input, 'tokensBefore');
  const after = tokenCount(input, 'tokensAfter');
  const goesOn = 'Gengar goes on from a summary of what is above.';
  if (before === undefined || after === undefined) return `Chat compacted. ${goesOn}`;
  return `Chat compacted, from about ${before} to ${after} tokens. ${goesOn}`;
}

function tokenCount(input: unknown, name: string): string | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const count: unknown = (input as Record<string, unknown>)[name];
  if (typeof count !== 'number') return undefined;
  return tokensAbout(count);
}
