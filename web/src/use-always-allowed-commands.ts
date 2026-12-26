import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { failureSentence } from './archived-notice.ts';
import type { AlwaysAllowedCommand, Api, Failure } from './types.ts';
import { answerOrLost, isAnswerLost } from './use-chat-deletion.ts';

const NO_SUCH_ENTRY = 'This always allowed command does not exist'; // the server's own sentence
const ANSWER_LOST =
  'The server’s answer did not come. The command may already be removed. Press Remove to try again.';
const STILL_THERE = 'Not removed. Press Remove to try again.';

export type Removal = { phase: 'removing' } | { phase: 'failed'; sentence: string };

type LoadedCommands = {
  status: 'unread' | 'loading' | 'loaded' | 'failed';
  commands: AlwaysAllowedCommand[]; // newest first
  // The page last knew that no command runs without asking. Stays so while the list is read again.
  isKnownEmpty: boolean;
  removals: Record<string, Removal>; // by the id of the entry
  // For a status line. A count, so that the same words said twice are heard twice.
  said: { words: string; count: number };
};

const UNREAD: LoadedCommands = {
  status: 'unread',
  commands: [],
  isKnownEmpty: false,
  removals: {},
  said: { words: '', count: 0 },
};

type AlwaysAllowedCommandsOptions = {
  api: Api;
  onLoginEnded(): void;
  // An entry has gone, whichever way: a card may still say that its command runs without asking.
  // Also after the first answered read, and the first after a failed one took the list away, since
  // one can have gone before it in another tab.
  onGone(): void;
};

/** The commands that run without asking, from the first read on, and the removal of each. */
export function useAlwaysAllowedCommands(options: AlwaysAllowedCommandsOptions) {
  const { api } = options;
  const [list, setList] = useState(UNREAD);
  // The list as the presses and answers see it: one can come before the last has rendered.
  const listRef = useRef(list);
  const newestRead = useRef(0);
  const answeredRead = useRef(0);
  const hasReadList = useRef(false);
  // A `read()` still has no answer, also when a later read has taken its place.
  const isListAwaited = useRef(false);
  // The read that is under way may be from before these were removed.
  const removedSinceReadBegan = useRef(new Set<string>());
  const latestOptions = useRef(options);
  useEffect(() => {
    latestOptions.current = options;
  });

  const change = useCallback((changes: Partial<LoadedCommands>) => {
    listRef.current = { ...listRef.current, ...changes };
    setList(listRef.current);
  }, []);

  const say = useCallback(
    (words: string) => change({ said: { words, count: listRef.current.said.count + 1 } }),
    [change],
  );

  const readList = useCallback(
    async (isAfterLostAnswer: boolean) => {
      newestRead.current += 1;
      const thisRead = newestRead.current;
      removedSinceReadBegan.current.clear();
      const answer = await answerOrLost(api.listAlwaysAllowedCommands());
      // A later read has started, so this answer may be older than what is shown.
      if (thisRead !== newestRead.current) return;
      answeredRead.current = thisRead;
      const wasListAwaited = isListAwaited.current;
      isListAwaited.current = false;

      if (answer.ok) {
        const commands = answer.value
          .filter(({ id }) => !removedSinceReadBegan.current.has(id))
          .toReversed();
        const before = listRef.current;
        // A removal is known also where a failed read has taken the list away.
        const knownIds = [...before.commands.map(({ id }) => id), ...Object.keys(before.removals)];
        const removals = removalsOf(commands, before.removals);
        // The one read right after a lost answer can come before the removal is done. Any other that
        // counts began later than every answer that was lost, as a lost one starts a read itself.
        const notRemovedIds = isAfterLostAnswer ? [] : idsOfLost(removals);
        for (const id of notRemovedIds) removals[id] = { phase: 'failed', sentence: STILL_THERE };
        change({ status: 'loaded', commands, isKnownEmpty: commands.length === 0, removals });
        if (notRemovedIds.length > 0) say(STILL_THERE);
        const isFirstList = !hasReadList.current;
        hasReadList.current = true;
        const hasLostEntry = knownIds.some((id) => !isListed(commands, id));
        if (isFirstList || hasLostEntry) latestOptions.current.onGone();
        return;
      }
      // An older list may name a command that is gone or lack one that runs without asking, so it is
      // not shown. After a lost answer it stays, with the sentence that says what may have changed,
      // but where this read took the place of a `read()`, of which no sentence speaks.
      const keepsList = !wasListAwaited && listRef.current.status === 'loaded';
      if (!keepsList) {
        change({ status: 'failed', commands: [], isKnownEmpty: false });
        hasReadList.current = false;
      }
      if (answer.failure.kind === 'login-ended') latestOptions.current.onLoginEnded();
    },
    [api, change, say],
  );

  const read = useCallback(() => {
    const { status, commands } = listRef.current;
    // An empty list kept from before would state that no command runs without asking.
    if (status !== 'loaded' || commands.length === 0) change({ status: 'loading' });
    isListAwaited.current = true;
    return readList(false);
  }, [change, readList]);

  const remove = useCallback(
    async (id: string) => {
      const { commands, removals } = listRef.current;
      if (!isListed(commands, id) || removals[id]?.phase === 'removing') return;
      change({ removals: { ...removals, [id]: { phase: 'removing' } } });
      say('');

      const answer = await answerOrLost(api.removeAlwaysAllowedCommand(id));
      const { [id]: _ended, ...otherRemovals } = listRef.current.removals;
      if (answer.ok || isAlreadyRemoved(answer.failure)) {
        removedSinceReadBegan.current.add(id);
        const left = listRef.current.commands.filter((entry) => entry.id !== id);
        // Emptied here, the list may still get entries from the read that is under way.
        const isBeingRead = answeredRead.current !== newestRead.current;
        const { status, isKnownEmpty } = listRef.current;
        const isEmptied = status === 'loaded' && left.length === 0;
        change({
          status: isEmptied && isBeingRead ? 'loading' : status,
          commands: left,
          isKnownEmpty: isEmptied || isKnownEmpty,
          removals: otherRemovals,
        });
        latestOptions.current.onGone();
        say('Removed');
        // Removed elsewhere, so the same text may have been allowed again there, under a new id.
        if (!answer.ok) await read();
        return;
      }

      const { failure } = answer;
      if (failure.kind === 'login-ended') latestOptions.current.onLoginEnded();
      // A read has shown meanwhile that the entry is gone, so nothing is left to try again.
      if (!listRef.current.removals[id]) return;
      const isLost = isAnswerLost(failure);
      const sentence = isLost ? ANSWER_LOST : failureSentence('Not removed', failure);
      change({ removals: { ...otherRemovals, [id]: { phase: 'failed', sentence } } });
      say(sentence);
      if (isLost) await readList(true);
    },
    [api, change, say, read, readList],
  );

  return useMemo(() => ({ ...list, read, remove }), [list, read, remove]);
}

export type AlwaysAllowedList = ReturnType<typeof useAlwaysAllowedCommands>;

function isListed(commands: AlwaysAllowedCommand[], id: string): boolean {
  return commands.some((entry) => entry.id === id);
}

/** What is left to tell once the server has said which entries there are. */
function removalsOf(commands: AlwaysAllowedCommand[], removals: Record<string, Removal>) {
  const left = Object.entries(removals).filter(([id]) => isListed(commands, id));
  return Object.fromEntries(left);
}

/** The entries whose removal got no answer. */
function idsOfLost(removals: Record<string, Removal>): string[] {
  const lost = Object.entries(removals).filter(
    ([, removal]) => removal.phase === 'failed' && removal.sentence === ANSWER_LOST,
  );
  return lost.map(([id]) => id);
}

/** A 404 with any other sentence comes from something in front of the server and proves nothing. */
function isAlreadyRemoved(failure: Failure): boolean {
  if (failure.kind !== 'refused') return false;
  return failure.status === 404 && failure.sentence === NO_SUCH_ENTRY;
}
