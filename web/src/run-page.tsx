import { type MouseEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { focusMessageList } from './archived-notice.ts';
import type { ChatFigures } from './chat-figures.ts';
import { InLoopRun, waitingCommands } from './command-card-state.ts';
import { useDroppedFiles } from './dropped-files.ts';
import { useReadAtEachLook } from './loaded-chats.ts';
import { LoginEndedLine } from './login-ended-line.tsx';
import type { LoopsApi, Run } from './loops-types.ts';
import { Marker } from './marker.tsx';
import { MessageList } from './message-list.tsx';
import { ChatState, FailureLine, keepFocusInList, Message } from './messages.tsx';
import { Reply, type ReplyChat, type StepExplaining } from './reply.tsx';
import { RunFoot } from './run-foot.tsx';
import type { useRun } from './run-page-read.ts';
import { TextBlock } from './text-block.tsx';
import type { Answer, Api, Drafts, OpenReplyStream, ShownMessage } from './types.ts';
import { NOT_KNOWN_YET, STATES_OF_A_REPLY, useChat } from './use-chat.ts';
import { BROUGHT_INTO_VIEW } from './use-counted-press.ts';
import { WorkingLine } from './working-line.tsx';
import './run-page.css';

// Between a run and its reply, as the one begins or the other ends.
const MILLISECONDS_BETWEEN_READS = 3_000;

type RunPageProps = {
  // Another run gets a key of its own, so that nothing of this one is left.
  loopId: string;
  runId: string;
  read: ReturnType<typeof useRun>;
  loopsApi: LoopsApi;
  api: Api;
  openReplyStream: OpenReplyStream;
  drafts: Drafts;
  // While the page loads anew for a login, no failure is told.
  isReloading: boolean;
  hasLoginEnded: boolean;
  /** For the page's one status line. Both stay the same functions. */
  say(words: string): void;
  takeBack(words: string): void;
  onLoginEnded(): void;
  /** Before a press asks the server. */
  onAsk(): void;
  onAlwaysAllowed(): void;
};

/** A run of a loop, in the list of messages of its chat and without a message box. */
export function RunPage(props: RunPageProps) {
  const { run, problem, retry, readAgain } = props.read;
  // One chat and one list from the first read on, so that loading is one load to the eye.
  const chat = useChat(run?.chatId ?? NOT_KNOWN_YET, {
    api: props.api,
    openReplyStream: props.openReplyStream,
    drafts: props.drafts,
    // A run takes no message.
    newSendId: () => crypto.randomUUID(),
    onChatCreated() {},
    onLoginEnded: props.onLoginEnded,
    onAlwaysAllowed: props.onAlwaysAllowed,
  });
  const waitingCommandIds = waitingCommands(chat.messages).map(({ id }) => id);
  const waitingIds = waitingCommandIds.join();
  useReadsBetweenRunAndReply(run, problem, chat, waitingIds, readAgain);
  const isReadSinceEnd = useIsReadSinceEnd(run, chat.figures);
  const hasWords = run?.result === 'said' || run?.result === 'no_result';
  useReadReport(props, hasWords && isReadSinceEnd && chat.phase === 'idle');
  // A state that changes by itself is not told.
  const isTold = !chat.isGone && !STATES_OF_A_REPLY.includes(chat.announcement);
  useStatusLineWords(isTold ? chat.announcement : '', props);
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);

  // What scrolls takes the focus on arrival, also from another run.
  useEffect(() => focusMessageList(false), []);
  const isLoaded = run !== undefined && chat.state === 'loaded';
  useOpenedAtCard(isLoaded, run?.state === 'waiting');

  // The buttons of a card go when its loop or its run ends, and one of them can have the focus.
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at as what is shown changes
  useEffect(() => {
    if (document.activeElement === document.body) focusMessageList(false);
  }, [run?.state, waitingIds]);

  function problemToShow() {
    if (chat.isGone) return 'gone';
    if (run === undefined) return problem;
    return chat.state === 'failed' ? 'failed' : undefined;
  }

  function tryAgain() {
    props.onAsk();
    if (run === undefined) retry();
    else chat.retryLoad();
  }

  async function stopRun(): Promise<Answer<undefined>> {
    props.onAsk();
    const answer = await props.loopsApi.stopRun(props.loopId, props.runId);
    if (!answer.ok && answer.failure.kind === 'login-ended') props.onLoginEnded();
    else {
      // It goes on after a failure, and ends the reply here also where its stream has died unnoticed.
      void chat.readAgain();
      // Before the foot tells of a refusal: what is read can take the foot away.
      await readAgain();
    }
    // The run had ended or begun to wait, so nothing is left to stop. The foot goes once that is read.
    if (!answer.ok && answer.failure.kind === 'refused' && answer.failure.status === 409) {
      return { ok: true, value: undefined };
    }
    return answer;
  }

  // The foot comes in exchange for the strip, before a read shows the command as allowed.
  const idsForStrip = waitingCommandIds.filter((id) => {
    const decision = chat.decisions[id];
    return chat.phase === 'idle' || decision === undefined || decision === 'deny';
  });

  return (
    <div className="run-page">
      <MessageList
        chatKey={props.runId}
        sentCount={chat.sentCount}
        waitingCommandIds={idsForStrip}
        opensAtStart={isLoaded}
      >
        {isLoaded ? (
          <InLoopRun value={true}>
            <LoadedRun
              run={run}
              chat={chat}
              onAsk={props.onAsk}
              hasLoginEnded={props.hasLoginEnded}
            />
          </InLoopRun>
        ) : (
          <WithoutRun
            problem={problemToShow()}
            isReloading={props.isReloading}
            hasLoginEnded={props.hasLoginEnded}
            onRetry={tryAgain}
          />
        )}
      </MessageList>
      {isLoaded && goesOn(run, chat.phase, waitingCommandIds.length > 0) && (
        <RunFoot
          loopName={props.read.loopName}
          replyCount={chat.messages.filter(({ role }) => role === 'assistant').length}
          onStop={stopRun}
        />
      )}
    </div>
  );
}

/** The page can know of a reply that runs or has ended before it knows so of the run. */
function goesOn(run: Run, phase: ReturnType<typeof useChat>['phase'], hasWaiting: boolean) {
  if (run.state === 'ended') return false;
  if (phase !== 'idle') return true;
  return run.state === 'running' && !hasWaiting;
}

/** On arrival alone, as later the owner may read elsewhere. */
function useOpenedAtCard(isLoaded: boolean, isWaiting: boolean) {
  const isOpened = useRef(false);
  useLayoutEffect(() => {
    if (!isLoaded || isOpened.current) return;
    // Once the list has opened at its start, which in a low view takes it another draw.
    const frame = requestAnimationFrame(() => {
      isOpened.current = true;
      if (isWaiting) showWaitingCard();
    });
    return () => cancelAnimationFrame(frame);
  }, [isLoaded, isWaiting]);
}

/** As Show waiting command does it. */
function showWaitingCard() {
  const list = document.querySelector('.message-list');
  const card = list?.querySelector<HTMLElement>('[data-command-id]');
  if (!card) return;
  card.closest('.reply-card')?.scrollIntoView({ block: 'start' });
  document.dispatchEvent(new Event(BROUGHT_INTO_VIEW));
  const focused = document.activeElement;
  // Whoever went on to another part while the run loaded keeps the focus there.
  if (focused !== list && focused !== document.body) return;
  card.focus({ preventScroll: true, focusVisible: true });
}

type WithoutRunProps = {
  problem: RunPageProps['read']['problem'];
  isReloading: boolean;
  hasLoginEnded: boolean;
  onRetry(): void;
};

/** What stands in the list while there is no run to show. */
function WithoutRun({ problem, isReloading, hasLoginEnded, onRetry }: WithoutRunProps) {
  function retry(event: MouseEvent) {
    keepFocusInList(event);
    onRetry();
  }

  if (problem === 'gone') return <p className="messages-missing">This run is gone.</p>;
  const isLoginEnded = hasLoginEnded || problem === 'login-ended';
  if (isReloading || (problem === undefined && !isLoginEnded)) {
    return <ChatState state="loading" onRetry={onRetry} onNewChat={neverOffered} />;
  }
  if (isLoginEnded) return <LoginEndedLine />;
  return (
    <>
      <FailureLine sentence="This run did not load." />
      <button type="button" className="quiet-button messages-button" onClick={retry}>
        Try again
      </button>
    </>
  );
}

/** A run leads to no new chat, and nothing that it draws has the button for one. */
function neverOffered() {}

type LoadedRunProps = Pick<RunPageProps, 'onAsk' | 'hasLoginEnded'> & {
  run: Run;
  chat: ReturnType<typeof useChat>;
};

/** The parts of the list, from the time of the run to what it cost. */
function LoadedRun({ run, chat, onAsk, hasLoginEnded }: LoadedRunProps) {
  const isIdle = chat.phase === 'idle';
  const replies = chat.messages.filter(({ role }) => role === 'assistant');
  const task = chat.messages.find(({ role }) => role === 'user')?.text;
  const hasEnded = run.state === 'ended' && isIdle;

  const replyChat: ReplyChat = {
    ...chat,
    decide(commandId, decision) {
      onAsk();
      chat.decide(commandId, decision);
    },
    askExplanation(commandId) {
      onAsk();
      chat.askExplanation(commandId);
    },
    retryCommandRead() {
      onAsk();
      chat.retryCommandRead();
    },
  };
  const explanations: StepExplaining = {
    ...chat,
    askStepExplanation(stepId) {
      onAsk();
      chat.askStepExplanation(stepId);
    },
  };

  return (
    <>
      <Marker sentence={run.markerLine} />
      {task !== undefined && <Task text={task} />}
      {replies.map((reply) => (
        <Message key={reply.key} role={reply.role}>
          <Reply
            message={shownReply(reply, hasEnded && reply === replies.at(-1))}
            chat={replyChat}
            explanations={explanations}
            onNewChat={neverOffered}
          />
        </Message>
      ))}
      {run.state === 'running' && isIdle && replies.length === 0 && <WorkingLine isStill={false} />}
      {hasEnded && <StatusLine run={run} />}
      {hasLoginEnded && <LoginEndedLine />}
    </>
  );
}

/** As its chat has it, but for what a chat says under a reply and a run says in another way. */
function shownReply(reply: ShownMessage, hasStatusLine: boolean): ShownMessage {
  if (hasStatusLine) return { ...reply, status: 'done' };
  // The sentence of a chat speaks of the next message, which a run does not take.
  if (reply.status === 'end-not-saved') {
    return { ...reply, status: 'failed', error: 'It was not saved' };
  }
  return reply;
}

/** A line as a step has one, which opens the task as this run was given it. */
function Task({ text }: { text: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const [isWhole, setIsWhole] = useState(false);
  return (
    <div className="run-page-task">
      <button
        type="button"
        className="step-line"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="step-line-words">Task</span>
        {/* A screen reader is told the state instead. */}
        <span className="step-line-show" aria-hidden="true">
          {isOpen ? 'Hide' : 'Show'}
        </span>
      </button>
      {isOpen && (
        <div className="run-page-task-text">
          <TextBlock
            text={text}
            isCut={false}
            isWhole={isWhole}
            isLoading={false}
            notice={undefined}
            onShowAll={() => setIsWhole(true)}
            onShowLess={() => setIsWhole(false)}
          />
        </div>
      )}
    </div>
  );
}

/** How the run ended and what it cost. */
function StatusLine({ run: { result, statusLine, costLine } }: { run: Run }) {
  const words = [statusLine, costLine].filter((line) => line !== null).join(' ');
  if (words === '') return null;
  return (
    <div className="run-page-status">
      {result === 'failed' ? (
        <FailureLine sentence={words} />
      ) : (
        <p className="messages-status">{words}</p>
      )}
    </div>
  );
}

/**
 * The server changes the run after its reply, and begins the reply after the run. So the run is read
 * again once its reply has ended or a command was decided. Both are read again and again while the
 * run goes on without a reply that runs, and while a run that waited is not known anew.
 */
function useReadsBetweenRunAndReply(
  run: Run | undefined,
  problem: RunPageProps['read']['problem'],
  { state: chatState, phase, readAgain: readChatAgain }: ReturnType<typeof useChat>,
  waitingIds: string,
  readRunAgain: () => Promise<void>,
) {
  const runState = run?.state;
  const isIdle = phase === 'idle';
  const shown = chatState === 'loaded' ? `${isIdle} ${waitingIds}` : undefined;
  const seen = useRef(shown);
  useEffect(() => {
    const before = seen.current;
    seen.current = shown;
    // After Allow the run goes on, though its reply runs already.
    const canHaveChanged = isIdle || runState === 'waiting';
    if (before !== undefined && before !== shown && canHaveChanged) void readRunAgain();
  }, [shown, isIdle, runState, readRunAgain]);

  // The messages can be from before what the run has come to. Those of its first read are not.
  const seenState = useRef(runState);
  useEffect(() => {
    const before = seenState.current;
    seenState.current = runState;
    if (before !== undefined && before !== runState) void readChatAgain();
  }, [runState, readChatAgain]);

  const isUnsettled = runState === 'running' || (runState === 'waiting' && problem === 'failed');
  // Until the login is back every read is refused, and the next look at the page finds that out.
  const canRead = problem !== 'login-ended' && chatState !== 'loading';
  // A read on its way counts for nothing once another one begins, so the first one is left alone.
  const isBetween = isUnsettled && isIdle && canRead;
  useEffect(() => {
    if (!isBetween) return;
    let isOver = false;
    let timer = setTimeout(readBoth, MILLISECONDS_BETWEEN_READS);
    async function readBoth() {
      if (document.visibilityState === 'visible') {
        await Promise.all([readRunAgain(), readChatAgain()]);
      }
      // However long the answers took, the next wait begins after both.
      if (!isOver) timer = setTimeout(readBoth, MILLISECONDS_BETWEEN_READS);
    }
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [isBetween, readRunAgain, readChatAgain]);
}

/** Whether the messages were read after the run was known as ended. Older ones can lack its last words. */
function useIsReadSinceEnd(run: Run | undefined, figures: ChatFigures | undefined): boolean {
  // Each read of the messages gives other figures, and the first one gives some.
  const [atEnd, setAtEnd] = useState<{ figures: ChatFigures | undefined }>();
  if (run?.state === 'ended' && atEnd === undefined) setAtEnd({ figures });
  return atEnd !== undefined && figures !== atEnd.figures;
}

type Reported = Pick<RunPageProps, 'loopId' | 'runId' | 'loopsApi'>;

/** Tells the server once that the owner has the words of the run in sight. */
function useReadReport({ loopId, runId, loopsApi }: Reported, isInSight: boolean) {
  const isReported = useRef(false);
  const report = useCallback(async () => {
    if (!isInSight || isReported.current || document.visibilityState !== 'visible') return;
    isReported.current = true;
    const answer = await loopsApi.markRunRead(loopId, runId);
    // The owner has asked for nothing, so nothing is told. The next look reports it again.
    if (!answer.ok) isReported.current = false;
  }, [loopId, runId, loopsApi, isInSight]);

  useEffect(() => void report(), [report]);
  useReadAtEachLook(report);
}

/** The words stand in the page's status line for as long as the run has them. */
function useStatusLineWords(
  words: string,
  { say, takeBack }: Pick<RunPageProps, 'say' | 'takeBack'>,
) {
  useEffect(() => {
    if (words === '') return;
    say(words);
    return () => takeBack(words);
  }, [words, say, takeBack]);
}
