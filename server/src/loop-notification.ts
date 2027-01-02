import { createHash } from 'node:crypto';
import { lastDayInWords, resultInWords } from './loop-words.ts';
import type { PushNotification } from './push-round.ts';

// 28 days, and push services take no longer one. What the loop tells next takes its place.
const KEEP_SECONDS = 28 * 24 * 60 * 60;
/** The mark by which a browser knows a push that it can show without the page's worker. */
const DECLARATIVE_PUSH = 8030;

/** What the owner is to be told of a loop. `paused` is only the pause after failures. */
export type TellKind = 'said' | 'waits' | 'limit' | 'ended' | 'paused';

export type LoopToTell = {
  id: string;
  name: string;
  /** The run that it is about, if there is one. */
  runId: string | null;
  /** What that run said. Null also for one that ended without a result. */
  words: string | null;
  /** As `2027-01-31`. */
  lastDay: string;
  /** The state as the page words it. Null when it was not read, which only `limit` needs. */
  stateLine: string | null;
  /** Text of others can have chosen its name, and the owner has not confirmed it since. */
  madeBesideOtherText: boolean;
};

export function notificationForLoop(
  kind: TellKind,
  loop: LoopToTell,
  { hideWords }: { hideWords: boolean },
  publicAddress: string,
): PushNotification {
  // Not the id alone, which a reminder can have too.
  const tag = createHash('sha256').update(`loop ${loop.id}`).digest('base64url').slice(0, 32);
  const isHidden = hideWords || loop.madeBesideOtherText;
  const notification = {
    ...(isHidden ? hiddenTextsOf(kind) : textsOf(kind, loop)),
    navigate: `${publicAddress}${pathOf(kind, loop)}`,
    tag,
  };
  return {
    payload: JSON.stringify({ web_push: DECLARATIVE_PUSH, notification }),
    ttlSeconds: KEEP_SECONDS,
    topic: tag,
  };
}

type Texts = { title: string; body: string };

function textsOf(kind: TellKind, { id, name, words, lastDay, stateLine }: LoopToTell): Texts {
  switch (kind) {
    case 'said':
      return { title: `Loop: ${name}`, body: words ?? noResultInWords() };
    case 'waits':
      return {
        title: `Loop waits: ${name}`,
        body: 'A command needs your answer. Open Gengar to see it.',
      };
    case 'limit':
      if (stateLine === null) throw new Error(`The state of loop ${id} was not read`);
      return { title: `Loop at its limit: ${name}`, body: stateLine };
    case 'ended':
      return { title: `Loop ended: ${name}`, body: `Its last day was ${lastDayInWords(lastDay)}.` };
    case 'paused':
      return { title: `Loop paused: ${name}`, body: '3 runs in a row failed.' };
  }
}

function hiddenTextsOf(kind: TellKind): Texts {
  switch (kind) {
    case 'said':
      return { title: 'A loop has something to say', body: 'Open Gengar to read it.' };
    case 'waits':
      return { title: 'A loop waits for you', body: 'A command needs your answer.' };
    case 'limit':
      return { title: 'A loop is at its limit', body: 'Open Gengar to see it.' };
    case 'ended':
      return { title: 'A loop has ended', body: 'Open Gengar to see it.' };
    case 'paused':
      return { title: 'A loop is paused', body: '3 runs in a row failed.' };
  }
}

/** As the list of the runs says it. */
function noResultInWords(): string {
  return resultInWords({ result: 'no_result', words: null, limitUsd: null, failure: null });
}

function pathOf(kind: TellKind, { id, runId }: LoopToTell): string {
  if (kind !== 'said' && kind !== 'waits') return `/loops/${id}`;
  if (runId === null) throw new Error(`No run is noted for what loop ${id} tells`);
  return `/loops/${id}/${runId}`;
}
