import {
  Fragment,
  type MouseEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { ignoreHeldEnter, LoadFailure, SkeletonRows } from './chat-list-rows.tsx';
import { chatName } from './chat-name.ts';
import { wholeDay } from './formatted-date.ts';
import { useReadAtEachLook } from './loaded-chats.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import { isMemoryGone } from './memories-api.ts';
import type { HistoryEntry, MemoriesApi, OneMemory as Memory } from './memories-types.ts';
import {
  type Correction,
  type CorrectionProblem,
  type KeptText,
  type KeptTexts,
  MemoryCorrection,
  showFromStart,
  takeKeptText,
} from './memory-correction.tsx';
import { type DeleteProblem, MemoryDeleteQuestion } from './memory-delete-question.tsx';
import {
  type Known,
  MemoryPin,
  type Pinning,
  strengthOrPinRemoved,
  useMemoryPin,
} from './memory-pin.tsx';
import { MemoryText } from './memory-text.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import type { ChatSummary } from './types.ts';
import './one-memory.css';

// As long as the skeletons take to show.
const SLOW_LOAD_MILLISECONDS = 300;

const WHAT_HAPPENED: Record<HistoryEntry['what'], string> = {
  learned: 'Learned',
  changed_in_chat: 'Changed in a chat',
  corrected: 'Corrected by you',
  came_up_again: 'Came up again',
  pinned: 'Pinned',
  unpinned: 'Pin removed',
  pin_suggested: 'Gengar suggested a pin',
  kept: 'Kept when its chat was deleted',
  from_fact: 'Taken over from the facts Gengar kept before',
};

/** What the page's one status line can say of a read. Both stay the same functions. */
export type StatusLineWords = {
  say(words: string): void;
  takeBack(words: string): void;
};

/** The page of a memory, while it is shown. */
export type OpenMemory = {
  /**
   * Where it shows this memory or an older version, its text goes and it is read anew. A question
   * about this memory closes.
   */
  forget(memoryId: string): void;
  isAt(memoryId: string): boolean;
  /** The place of the memory whose field waits for this correction, sent at an earlier look. */
  placeWaitingFor(correction: Correction): string | undefined;
};

type LoadingProps = StatusLineWords & { words: string };

/** Grey blocks and words for the status line, once a load is no quick one. */
function Loading({ words, say, takeBack }: LoadingProps) {
  useEffect(() => {
    const timer = setTimeout(() => say(words), SLOW_LOAD_MILLISECONDS);
    return () => {
      clearTimeout(timer);
      takeBack(words);
    };
  }, [words, say, takeBack]);
  return <SkeletonRows />;
}

/** Whether a press asks the browser itself for a new tab or window. */
function isForNewTab({ metaKey, ctrlKey, shiftKey, altKey }: MouseEvent): boolean {
  return metaKey || ctrlKey || shiftKey || altKey;
}

type Read =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'gone' }
  | { status: 'login-ended' }
  | { status: 'loaded'; memory: Memory };

/** Reads one memory. Once its page was left, an answer changes nothing and tells nobody. */
function useOneMemory(
  id: string,
  api: MemoriesApi,
  onLoginEnded: () => void,
  knownMemory: Memory | undefined,
) {
  const [read, setRead] = useState<Read>(
    knownMemory ? { status: 'loaded', memory: knownMemory } : { status: 'loading' },
  );
  const [tries, setTries] = useState(0);
  const loginEndedRef = useRef(onLoginEnded);
  useEffect(() => {
    loginEndedRef.current = onLoginEnded;
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: each try reads once more
  useEffect(() => {
    let isLeft = false;
    async function load() {
      const answer = await api.readMemory(id);
      if (isLeft) return;
      if (answer.ok) {
        setRead({ status: 'loaded', memory: answer.value });
        return;
      }
      const { failure } = answer;
      if (failure.kind === 'login-ended') {
        loginEndedRef.current();
        setRead({ status: 'login-ended' });
        return;
      }
      setRead({ status: isMemoryGone(failure) ? 'gone' : 'failed' });
    }
    void load();
    return () => {
      isLeft = true;
    };
  }, [id, api, tries]);

  // The login can have come back in another tab.
  const isLoginEnded = read.status === 'login-ended';
  const readAtLook = useCallback(() => {
    if (isLoginEnded) setTries((before) => before + 1);
  }, [isLoginEnded]);
  useReadAtEachLook(readAtLook);

  function retry() {
    setRead({ status: 'loading' });
    setTries((before) => before + 1);
  }

  /** What is known stands there until the answer. */
  function readAnew() {
    setTries((before) => before + 1);
  }

  return { read, retry, readAnew };
}

type FactProps = { name: string; children: ReactNode };

function Fact({ name, children }: FactProps) {
  return (
    <div className="one-memory-fact">
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** With what its pin has changed since the read. */
type ShownMemory = Omit<Memory, 'strength'> & Known;

function Facts({ memory }: { memory: ShownMemory }) {
  const { kind, topics, lastUsedAt, endsOn } = memory;
  const canEnd = kind === 'plan' || kind === 'project';
  const word = strengthOrPinRemoved(memory);
  return (
    <dl className="one-memory-facts">
      <Fact name="Strength">{word === 'Pinned' ? 'Pinned, always strong' : word}</Fact>
      <Fact name="Kind">{kind.charAt(0).toUpperCase() + kind.slice(1)}</Fact>
      <Fact name="Topics">{topics.length === 0 ? 'None' : <Topics topics={topics} />}</Fact>
      <Fact name={nameOfDay(memory)}>{wholeDay(memory.createdAt)}</Fact>
      <Fact name="Last used">{lastUsedAt === null ? 'Not yet' : wholeDay(lastUsedAt)}</Fact>
      {canEnd && endsOn !== null && <Fact name="Ends">{lastDay(endsOn)}</Fact>}
    </dl>
  );
}

/** What the day of this version was. A version can replace another, which was learned before it. */
function nameOfDay({ createdAt, history, historyCount }: ShownMemory): string {
  const madeAt = Date.parse(createdAt);
  const atThatTime = history.filter(({ at }) => Date.parse(at) === madeAt);
  if (atThatTime.some(({ what }) => what === 'changed_in_chat')) return 'Changed';
  if (atThatTime.some(({ what }) => what === 'learned')) return 'Learned';
  // The entries left out of a long history can hold how it was made.
  return historyCount > history.length ? 'Saved' : 'Learned';
}

/** Each topic in a box that it shares with the comma after it. */
function Topics({ topics }: { topics: string[] }) {
  return topics.map((topic, index) => (
    <Fragment key={topic}>
      {index > 0 && ' '}
      <span className="one-memory-topic">
        <MemoryText text={topic} />
        {index < topics.length - 1 && ','}
      </span>
    </Fragment>
  ));
}

/** The day itself, whatever the time zone. The database also holds days that no calendar here has. */
function lastDay(endsOn: string): string {
  const noon = `${endsOn}T12:00:00`;
  return Number.isNaN(Date.parse(noon)) ? endsOn : wholeDay(noon);
}

type SourcesProps = {
  memory: ShownMemory;
  chats: ChatSummary[];
  areChatsLoading: boolean;
  onOpenChat(chatId: string): void;
};

function Sources({ memory, chats, areChatsLoading, onOpenChat }: SourcesProps) {
  const { sources, sourcesGone } = memory;
  if (sources.length === 0) {
    const sentence =
      sourcesGone === 'before_sources'
        ? 'It was saved before Gengar kept the chat of each memory.'
        : 'Its chat was deleted.';
    return <p className="one-memory-muted">{sentence}</p>;
  }

  function open(event: MouseEvent, chatId: string) {
    if (isForNewTab(event)) return;
    event.preventDefault();
    onOpenChat(chatId);
  }

  // A chat has a source for each of its messages that said it. The newest one stands first.
  const newestOfChat = sources.filter(
    ({ chatId }, index) => sources.findIndex((source) => source.chatId === chatId) === index,
  );
  return (
    <ul className="one-memory-list">
      {newestOfChat.map(({ chatId, addedAt }) => {
        const chat = chats.find(({ id }) => id === chatId);
        const isNameLoading = !chat && areChatsLoading;
        return (
          <li key={chatId}>
            <a
              className="one-memory-chat"
              href={`/chats/${chatId}`}
              aria-label={isNameLoading ? 'The name of this chat is loading' : undefined}
              onClick={(event) => open(event, chatId)}
            >
              {isNameLoading ? (
                <span className="skeleton one-memory-chat-skeleton" />
              ) : (
                <MemoryText text={chat ? chatName(chat) : 'Chat'} />
              )}
            </a>
            <p className="one-memory-muted">
              {wholeDay(addedAt)}
              {chat?.archivedAt && ', archived'}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function History({ history, historyCount }: Pick<Memory, 'history' | 'historyCount'>) {
  const shown = history.length.toLocaleString('en-US');
  return (
    <>
      <ol className="one-memory-list">
        {history.map(({ what, at, before }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an entry has no id, and none ever moves
          <li key={index}>
            <p>{WHAT_HAPPENED[what]}</p>
            <p className="one-memory-muted">{wholeDay(at)}</p>
            {before.map((text, place) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two of the texts can be the same
              <p key={place} className="one-memory-before">
                <span>Before: </span>
                <MemoryText text={text} isQuoted />
              </p>
            ))}
          </li>
        ))}
      </ol>
      {historyCount > history.length && (
        <p className="one-memory-muted">
          The newest {shown} of {historyCount.toLocaleString('en-US')} are shown.
        </p>
      )}
    </>
  );
}

type OneMemoryProps = StatusLineWords & {
  // Another memory gets a key of its own, so that nothing of this one is left.
  memoryId: string;
  visits: { openMemory?: OpenMemory; keptTexts: KeptTexts };
  api: MemoriesApi;
  pinning: Pinning;
  // What its row in the list says, which stands there until the memory is read.
  knownText?: string;
  // As it was read at an earlier look at this page. It stands there until it is read again.
  knownMemory?: Memory;
  onRead(memory: Memory): void;
  onGone(): void;
  /** Deletes the memory that is shown. Without a problem this page is left. */
  onDelete(shown: Pick<Memory, 'id' | 'olderVersions'>): Promise<DeleteProblem | undefined>;
  /** Corrects the memory that is shown. Without a problem the new version takes its place. */
  onCorrect(shown: Memory, correction: Correction): Promise<CorrectionProblem | undefined>;
  isCorrected?: boolean; // just now, and this version came in the place of the field
  // A read can take away the link that had the focus.
  takeLostFocus(): void;
  // Those that the page knows, archived ones too. They name the chats of the memory.
  chats: ChatSummary[];
  areChatsLoading: boolean;
  // While the page loads anew for a login, no failure is told.
  isReloading: boolean;
  hasLoginEnded: boolean;
  onLoginEnded(): void;
  onOpenAll(): void;
  onShowNewer(memoryId: string): void;
  onOpenChat(chatId: string): void;
};

/** One memory, whole: what is known of it, the chats it came from and its history. */
export function OneMemory(props: OneMemoryProps) {
  const { memoryId, visits, pinning, isReloading, onShowNewer, takeLostFocus } = props;
  const { say, takeBack, isCorrected = false } = props;
  const { read, retry, readAnew } = useOneMemory(
    memoryId,
    props.api,
    props.onLoginEnded,
    props.knownMemory,
  );
  const allRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const textRef = useRef<HTMLHeadingElement>(null);
  const correctRef = useRef<HTMLButtonElement>(null);
  const [memoryInField, setMemoryInField] = useState<Memory>(); // while its text is corrected
  const [keptText, setKeptText] = useState<KeptText>(); // that the field has opened with
  const [isFadingIn, setIsFadingIn] = useState(isCorrected); // the text, until the field opens
  const isCorrectionSentRef = useRef(false); // since the field opened
  const [askedMemory, setAskedMemory] = useState<ShownMemory>();
  const isOutcomeUnknownRef = useRef(false); // of the last delete
  const pin = useMemoryPin(pinning.pins, memoryId);
  const memory = read.status === 'loaded' ? { ...read.memory, ...pin.known } : undefined;
  const [isForgotten, setIsForgotten] = useState(false);
  const knownText = isForgotten ? undefined : props.knownText;
  const text = memory ? memory.text : knownText;

  // Before the lost focus goes to what scrolls, and after that has gone to its place.
  useEffect(() => {
    if (!isCorrected || !textRef.current || document.activeElement !== document.body) return;
    textRef.current.focus({ preventScroll: true, focusVisible: false });
    showFromStart(textRef.current);
  }, [isCorrected]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each read is told of once
  useEffect(() => {
    if (read.status === 'loaded') {
      props.onRead(read.memory);
      // What was typed is kept for the newer version. An answer still to come tells more.
      const isReplaced = read.memory.state === 'older' && read.memory.newerId !== null;
      const kept = visits.keptTexts.get(memoryInField?.placeId ?? '');
      if (isReplaced && !kept?.underWay) setMemoryInField(undefined);
    }
    if (read.status === 'gone') props.onGone();
    takeLostFocus();
  }, [read]);

  // A read can close the field, and the focus goes with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at once as the field goes
  useEffect(takeLostFocus, [memoryInField]);

  useEffect(() => {
    visits.openMemory = {
      forget(forgottenId) {
        // An older version goes with the newer one, which can have another id than it had at the read.
        const isItself = memory?.id === forgottenId || memoryId === forgottenId;
        const showsForgotten = memory !== undefined && (isItself || memory.state === 'older');
        if (!showsForgotten) return;
        setIsForgotten(true);
        // Behind the question about a changed memory an older version stands.
        if (isItself) setAskedMemory(undefined);
        retry();
      },
      isAt: (id) => memoryId === id || memory?.id === id,
      placeWaitingFor: (correction) =>
        keptText?.underWay?.correction === correction ? memoryInField?.placeId : undefined,
    };
    return () => {
      visits.openMemory = undefined;
    };
  });

  function tryAgain() {
    // Try again leaves while the memory loads, and would take the focus with it.
    allRef.current?.focus();
    retry();
  }

  function askToDelete(shown: ShownMemory) {
    // The line may still tell of an earlier delete, and the same words are not heard again.
    say('');
    setAskedMemory(shown);
  }

  async function deleteAsked(shown: Pick<Memory, 'id' | 'olderVersions'>) {
    const problem = await props.onDelete(shown);
    // After Keep the page shows what the memory has become.
    if (problem?.kind === 'changed') readAnew();
    isOutcomeUnknownRef.current = problem?.kind === 'unknown';
    return problem;
  }

  function keep() {
    setAskedMemory(undefined);
    // Else a memory that may be gone would stand there as if it had been kept.
    if (isOutcomeUnknownRef.current) readAnew();
    isOutcomeUnknownRef.current = false;
  }

  function correct(shown: ShownMemory) {
    say('');
    setIsFadingIn(false);
    // Without a strength its pin was just removed, and the new version is read anew.
    const inField = { ...shown, strength: shown.strength ?? 0 };
    const kept = takeKeptText(visits.keptTexts, inField);
    isCorrectionSentRef.current = kept?.underWay !== undefined;
    // Once it is saved, the page is read anew.
    void kept?.underWay?.problem.then((problem) => {
      if (!problem) setMemoryInField(undefined);
    });
    setKeptText(kept);
    setMemoryInField(inField);
  }

  function keepTyped(shown: Memory, text: string, currentText: string) {
    if (text.trim() === currentText) visits.keptTexts.delete(shown.placeId);
    else keepText(shown, text);
  }

  function keepText({ id, placeId }: Memory, text: string): KeptText {
    // The first version stays, so that the sentence about a change comes again at the next look.
    const kept = { versionId: id, ...visits.keptTexts.get(placeId), text };
    visits.keptTexts.set(placeId, kept);
    return kept;
  }

  async function sendCorrection(shown: Memory, correction: Correction) {
    isCorrectionSentRef.current = true;
    const kept = keepText(shown, correction.text);
    const answer = props.onCorrect(shown, correction);
    kept.underWay = { correction, problem: answer };
    const problem = await answer;
    kept.underWay = undefined;
    return problem;
  }

  function closeField(shown: Memory) {
    visits.keptTexts.delete(shown.placeId);
    const showedRing = document.activeElement?.matches(':focus-visible') === true;
    flushSync(() => setMemoryInField(undefined));
    // Correct and the pin come in the place of the buttons of the field.
    pinning.pins.noteChange();
    (correctRef.current ?? allRef.current)?.focus({ focusVisible: showedRing });
    // Else a memory that may be changed or corrected would stand there as it was.
    if (isCorrectionSentRef.current) readAnew();
  }

  function whyNotRead() {
    const hasFailed = read.status === 'failed' || read.status === 'login-ended';
    if (read.status === 'loading' || (hasFailed && isReloading)) {
      return <Loading words="Loading the memory" say={say} takeBack={takeBack} />;
    }
    if (read.status === 'login-ended') return <LoginEndedLine />;
    if (read.status === 'failed') {
      return <LoadFailure sentence="This memory did not load." onRetry={tryAgain} />;
    }
    return <p role="alert">This memory is gone. It was deleted, or its save was undone.</p>;
  }

  function whatIsKnownOf(memory: ShownMemory) {
    return (
      <>
        {memory.state === 'current' && (
          // Hidden, since the pin would tell of its last press anew when it comes back.
          <div className="one-memory-acts" hidden={memoryInField !== undefined}>
            <CorrectButton ref={correctRef} pin={pin} onPress={() => correct(memory)} />
            <MemoryPin memory={memory} pin={pin} pinning={pinning} className="quiet-button" />
          </div>
        )}
        <Facts memory={memory} />
        <h2 className="one-memory-heading">Where it came from</h2>
        <Sources
          memory={memory}
          chats={props.chats}
          areChatsLoading={props.areChatsLoading}
          onOpenChat={props.onOpenChat}
        />
        <h2 className="one-memory-heading">History</h2>
        <History history={memory.history} historyCount={memory.historyCount} />
        {memory.state === 'current' && !memoryInField && (
          <div className="one-memory-delete">
            <button
              ref={deleteRef}
              type="button"
              className="quiet-button"
              onClick={() => askToDelete(memory)}
            >
              Delete this memory
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <div className="one-memory">
        <button ref={allRef} type="button" className="one-memory-all" onClick={props.onOpenAll}>
          All memories
        </button>
        {memory?.state === 'older' && (
          <OlderVersion newerId={memory.newerId} onShowNewer={onShowNewer} />
        )}
        {memoryInField && (
          <MemoryCorrection
            memory={memoryInField}
            keptText={keptText}
            isGone={read.status === 'gone'}
            hasLoginEnded={props.hasLoginEnded}
            onLoginEnded={props.onLoginEnded}
            onType={(typed, currentText) => keepTyped(memoryInField, typed, currentText)}
            onSave={(correction) => sendCorrection(memoryInField, correction)}
            onCancel={() => closeField(memoryInField)}
            onOpenAll={props.onOpenAll}
          />
        )}
        {!memoryInField && text !== undefined && read.status !== 'gone' && (
          <h2
            ref={textRef}
            className="one-memory-text"
            tabIndex={isCorrected ? -1 : undefined}
            data-corrected={isFadingIn || undefined}
          >
            <MemoryText text={text} />
          </h2>
        )}
        {memory && whatIsKnownOf(memory)}
        {/* The field itself tells that its memory is gone. */}
        {!memory && !(memoryInField && read.status === 'gone') && whyNotRead()}
      </div>
      {askedMemory && (
        <MemoryDeleteQuestion
          memory={askedMemory}
          onDelete={deleteAsked}
          onKeep={keep}
          focusAfterClose={() => deleteRef.current ?? allRef.current}
        />
      )}
    </>
  );
}

type CorrectButtonProps = {
  ref: Ref<HTMLButtonElement>;
  pin: ReturnType<typeof useMemoryPin>;
  onPress(): void;
};

/** It waits for a pin that is being saved, whose answer can change what the memory is. */
function CorrectButton({ ref, pin, onPress }: CorrectButtonProps) {
  const shownAtRef = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    shownAtRef.current = performance.now();
  }, []);

  function press() {
    if (pin.isSaving) return;
    if (isPressTooSoonAfter(shownAtRef.current)) {
      shownAtRef.current = performance.now();
      return;
    }
    if (!pin.refusePressTooSoon()) onPress();
  }

  return (
    <button
      ref={ref}
      type="button"
      className="quiet-button"
      aria-disabled={pin.isSaving}
      onKeyDown={ignoreHeldEnter}
      onClick={press}
    >
      Correct
    </button>
  );
}

type OlderVersionProps = { newerId: string | null; onShowNewer(memoryId: string): void };

function OlderVersion({ newerId, onShowNewer }: OlderVersionProps) {
  if (newerId === null) return <p>This is an older version. The newer one was deleted.</p>;
  return (
    <>
      <p>This is an older version. A newer one took its place.</p>
      <button type="button" className="quiet-button" onClick={() => onShowNewer(newerId)}>
        Show the newer one
      </button>
    </>
  );
}
