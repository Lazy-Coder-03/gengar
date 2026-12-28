import { setImmediate as nextTurn } from 'node:timers/promises';
import type { Embed } from './model.ts';
import { errorKind } from './settings.ts';

const TEXTS_LIMIT = 32;
const CHARACTERS_LIMIT = 2_000;
const ID_LENGTH_LIMIT = 100;
// The model was trained with these words in front of each text.
const PREFIXES = { query: 'query: ', passage: 'passage: ' };

type Id = string | number;
type Request = { as: keyof typeof PREFIXES; texts: string[] };
/** `id` is null when the request has none that can be sent back. */
export type Answer = { id: Id; vectors: number[][] } | { id: Id | null; error: string };

/**
 * The answer to one line, or undefined when the client leaves before it is ready. It never throws, so
 * no request can end the process.
 */
export async function answerTo(
  line: string,
  embed: Embed,
  hasLeft: () => boolean,
): Promise<Answer | undefined> {
  const value = parseObject(line);
  if (value === undefined) return { id: null, error: 'The line must be one JSON object' };
  const { id } = value;
  if (!isId(id)) {
    return {
      id: null,
      error: `id must be a number or a text of at most ${ID_LENGTH_LIMIT} characters`,
    };
  }
  const request = requestFrom(value);
  if (typeof request === 'string') return { id, error: request };

  const vectors: number[][] = [];
  try {
    for (const text of request.texts) {
      // The model blocks the process while it runs. Before each text, one turn lets in the clients
      // that wait and the next one reads what they sent, or that this client has left.
      await nextTurn();
      await nextTurn();
      if (hasLeft()) return undefined;
      vectors.push(await embed(PREFIXES[request.as] + text));
    }
  } catch (error) {
    console.error(`The model failed (${errorKind(error)})`);
    return { id, error: 'The model failed' };
  }
  return { id, vectors };
}

/** Undefined when the line is not one JSON object. */
function parseObject(line: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    // The error quotes the line, so nothing of it is passed on.
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function isId(id: unknown): id is Id {
  return typeof id === 'number' || (typeof id === 'string' && id.length <= ID_LENGTH_LIMIT);
}

/** The request, or the sentence that says what is wrong with it. */
function requestFrom({ as, texts }: Record<string, unknown>): Request | string {
  if (as !== 'query' && as !== 'passage') return 'as must be query or passage';
  if (!isListOfTexts(texts)) return 'texts must be a list of texts';
  if (texts.length > TEXTS_LIMIT) return `texts must hold at most ${TEXTS_LIMIT} texts`;
  // Counted as Postgres counts them, where a character beyond the first 65,536 is one and not two.
  if (texts.some((text) => [...text].length > CHARACTERS_LIMIT)) {
    return `A text must have at most ${CHARACTERS_LIMIT} characters`;
  }
  return { as, texts };
}

function isListOfTexts(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((text) => typeof text === 'string');
}
