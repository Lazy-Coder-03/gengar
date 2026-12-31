import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { MeetingApi, MeetingState } from './meeting-types.ts';
import { answerOrLost } from './use-chat-deletion.ts';

type FirstMeetingOptions = {
  api: Pick<MeetingApi, 'readMeeting' | 'startMeeting' | 'claimOpening'>;
  // Names what the owner is at: the chat, the memories, a view of the list, the drawer or a dialog.
  place: string;
  isLoadedAtBareAddress: boolean;
  isBoxEmpty: boolean;
  onOpenByItself(chatId: string): void;
  onOpen(chatId: string): void;
  // The meeting is there, but the owner has gone on to something else since the press on the row.
  onNotOpened(chatId: string): void;
  // The same for one that nobody asked for.
  onNotOpenedByItself(chatId: string): void;
  onLoginEnded(): void;
};

// Each press, typed character and scroll of the owner's begins with one of these. A scroll event
// does not count, as the page scrolls by itself too.
const ACTS_OF_OWNER = [
  'pointerdown',
  'touchstart',
  'click',
  'keydown',
  'input',
  'drop',
  'wheel',
  'popstate',
];

/** The opening of the first meeting by itself, and the row for it at the foot of the chat list. */
export function useFirstMeeting(options: FirstMeetingOptions) {
  const { api, place } = options;
  const [state, setState] = useState<MeetingState>();
  const [isStarting, setIsStarting] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const newestRead = useRef(0);
  // A second press can come before the first one has rendered.
  const isStartingNow = useRef(false);
  const hasGoneOn = useRef(false);
  const hasOwnerActed = useRef(false);
  const hasClaimed = useRef(false);

  // An answer goes to the page as it is by then.
  const latestOptions = useRef(options);
  useLayoutEffect(() => {
    latestOptions.current = options;
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: each time that the owner is elsewhere
  useLayoutEffect(() => {
    hasGoneOn.current = true;
  }, [place]);

  useEffect(() => {
    function noteAct() {
      hasOwnerActed.current = true;
    }
    for (const name of ACTS_OF_OWNER) window.addEventListener(name, noteAct, true);
    return () => {
      for (const name of ACTS_OF_OWNER) window.removeEventListener(name, noteAct, true);
    };
  }, []);

  const read = useCallback(async () => {
    newestRead.current += 1;
    const thisRead = newestRead.current;
    const answer = await answerOrLost(api.readMeeting());
    // A later read has started, so this answer may be older than what is shown.
    if (thisRead !== newestRead.current) return;
    // The chat list is read at the same moments and tells why nothing can be read.
    if (answer.ok) setState(answer.value);
  }, [api]);
  useEffect(() => void read(), [read]);
  useReadAtEachLook(read);

  function canOpenByItself() {
    const { isLoadedAtBareAddress, isBoxEmpty } = latestOptions.current;
    return isLoadedAtBareAddress && isBoxEmpty && !hasOwnerActed.current;
  }

  /** Asks once, since the server gives the opening once: the chat is in the list from then on. */
  const claimOpening = useEffectEvent(async () => {
    // A page that nobody sees yet, as one loaded ahead, would use it up.
    const isSeen = document.visibilityState === 'visible';
    if (hasClaimed.current || !isSeen || !canOpenByItself()) return;
    hasClaimed.current = true;
    const answer = await answerOrLost(api.claimOpening());
    void read();
    const { onOpenByItself, onNotOpenedByItself, onLoginEnded } = latestOptions.current;
    if (!answer.ok) {
      if (answer.failure.kind === 'login-ended') onLoginEnded();
      return;
    }
    if (canOpenByItself()) onOpenByItself(answer.value);
    // A press on the row that is on its way opens the same chat.
    else if (!isStartingNow.current) onNotOpenedByItself(answer.value);
  });
  // Each read gives a new state, so a claim that had to wait is thought of again.
  useEffect(() => {
    if (state?.isOpeningDue) void claimOpening();
  }, [state]);

  async function start() {
    if (isStartingNow.current) return;
    isStartingNow.current = true;
    hasGoneOn.current = false;
    setIsStarting(true);
    const answer = await answerOrLost(api.startMeeting());
    isStartingNow.current = false;
    setIsStarting(false);
    // The meeting can be there although its answer was lost.
    void read();
    const { onOpen, onNotOpened, onLoginEnded } = latestOptions.current;
    if (!answer.ok) {
      setHasFailed(true);
      if (answer.failure.kind === 'login-ended') onLoginEnded();
      return;
    }
    setHasFailed(false);
    if (hasGoneOn.current) onNotOpened(answer.value);
    else onOpen(answer.value);
  }

  return {
    words: state && wordsOf(state),
    isStarting,
    // Of the last start that was answered, so it stays while the next one is on its way.
    hasFailed,
    read,
    start,
    hideFailure: () => setHasFailed(false),
  };
}

function wordsOf({ unfinishedChatId, wasFinished }: MeetingState): string {
  if (unfinishedChatId !== null) {
    return wasFinished ? 'Carry on the new meeting' : 'Carry on the first meeting';
  }
  return wasFinished ? 'Run the first meeting again' : 'Start the first meeting';
}
