import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useReadAtEachLook } from './loaded-chats.ts';
import type { MeetingApi, MeetingState } from './meeting-types.ts';
import { answerOrLost } from './use-chat-deletion.ts';

type FirstMeetingOptions = {
  api: Pick<MeetingApi, 'readMeeting' | 'startMeeting'>;
  // Names what the owner is at: the chat, the memories, a view of the list, the drawer or a dialog.
  place: string;
  onOpen(chatId: string): void;
  // The meeting is there, but the owner has gone on to something else.
  onNotOpened(chatId: string): void;
  onLoginEnded(): void;
};

/** The row for the first meeting at the foot of the chat list: its words, and what a press does. */
export function useFirstMeeting(options: FirstMeetingOptions) {
  const { api, place } = options;
  const [state, setState] = useState<MeetingState>();
  const [isStarting, setIsStarting] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const newestRead = useRef(0);
  // A second press can come before the first one has rendered.
  const isStartingNow = useRef(false);
  const hasGoneOn = useRef(false);

  // An answer goes to the page as it is by then.
  const latestOptions = useRef(options);
  useLayoutEffect(() => {
    latestOptions.current = options;
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: each time that the owner is elsewhere
  useLayoutEffect(() => {
    hasGoneOn.current = true;
  }, [place]);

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

  async function start() {
    if (isStartingNow.current) return;
    isStartingNow.current = true;
    hasGoneOn.current = false;
    setIsStarting(true);
    setHasFailed(false);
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
    if (hasGoneOn.current) onNotOpened(answer.value);
    else onOpen(answer.value);
  }

  return {
    words: state && wordsOf(state),
    isStarting,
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
