import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isChatGone } from './api.ts';
import { type ChatFigures, chatFiguresFrom } from './chat-figures.ts';
import { cardKind, hasWords, waitingCommands } from './command-card-state.ts';
import {
  joinDrafts,
  messageKey,
  sameMessage,
  withFile,
  withFileAgain,
  withoutArrived,
  withoutChoice,
  withoutFile,
} from './drafts.ts';
import { createExplanationLine, type ExplanationLine } from './explanation-line.ts';
import {
  createMemorySaves,
  endedRememberSteps,
  joinSentences,
  NO_MEMORIES,
  type SentMemoryPresses,
} from './memory-saves.ts';
import { isSameChoice } from './model-choice.ts';
import { isCompaction, type ReadMemories } from './reply-parts.ts';
import { createStepExplanations, type StepExplanations } from './step-explanations.ts';
import type {
  Answer,
  Api,
  ChatMessage,
  Choice,
  ChosenFile,
  Command,
  Decision,
  Draft,
  DraftPart,
  Drafts,
  Failure,
  LedgePhase,
  MemorySave,
  Notice,
  OpenReplyStream,
  ReplyEnd,
  ReplyStatus,
  SentFile,
  ShownMessage,
  ToolCall,
  TriedText,
  WholeToolCall,
} from './types.ts';
import type { Uploads } from './uploads.ts';

const NEW_CHAT = 'new';
/** In the place of an id: the chat is loading, and asks the server for nothing until its id is there. */
export const NOT_KNOWN_YET = 'not known yet';
const LONGEST_TEXT = 100_000;
export const MOST_FILES = 5; // in one message
const LOAD_AGAIN_MILLISECONDS = 3_000;
// So long an opened chat waits for its saves once its messages are there.
const SAVES_WAIT_MILLISECONDS = 1_000;
// A tab that is shown again also gets the focus, in this time.
const SAME_LOOK_MILLISECONDS = 1_000;
// After a read that still shows a command as waiting although the answer to its decision was lost.
const LOOK_AGAIN_MILLISECONDS = [3_000, 10_000, 30_000];
// 100 ms more than the motion token `exit`, because a slow phone draws the first frame late.
const TAKEN_BACK_MILLISECONDS = 300;
const EXPLANATION_ANNOUNCED_MILLISECONDS = 1_000;
const EXPLANATION_READY = 'Explanation ready';
const NO_EXPLANATION = 'No explanation';

const NO_CONNECTION =
  'Not sent: no connection to the server. Your message is still here. Press Send to try again.';
const NOT_SENT_BEFORE =
  'Not sent when you last tried. Your message is still here. Press Send to try again.';
const REPLY_RUNNING = 'Not sent: this chat has a reply running. Your message is still here.';
const GONE_ELSEWHERE = 'This text was sent or cleared in another tab.';
const PART_ARRIVED =
  'Not sent: a part of this message had already arrived. Only the rest is still here. Press Send to send it.';
const ALL_ARRIVED = 'Not sent again: this message had already arrived.';
// The server's own sentences.
const FILES_NOT_FREE = 'A file of this message does not exist or already belongs to a message';
const NO_SUCH_FILE = 'This file does not exist';
const FILES_UP_AGAIN =
  'Not sent: the server no longer had these files as they were. They are on their way again.';
const FILES_HELD_ELSEWHERE =
  'Not sent: a file here was already sent in another chat. To send it here as well, remove the files and choose them again.';
export const IN_BOX_AGAIN = 'The message is in the box again.';
/** Answers a press on a button that stands in the chat. */
export const BOX_NOT_EMPTY: Notice = {
  text: 'The message box is not empty. Send what is in it first, or empty it.',
  tone: 'plain',
};
const DELETED = 'This chat was deleted.';
const MISSING = 'This chat does not exist.';
const NOT_SENT_GONE = 'What you had not sent is gone too.';
const NOT_STOPPED = 'Not stopped: no connection to the server. Press Stop to try again.';

const REPLYING = 'Replying';
const REPLY_FINISHED = 'Reply finished';
const REPLY_STOPPED = 'Reply stopped';
/** What `announcement` says of a reply that goes on or ends by itself. */
export const STATES_OF_A_REPLY = [REPLYING, REPLY_FINISHED, REPLY_STOPPED];
const CLEARED = 'Chat cleared';
const COMPACTED = 'Chat compacted';
const ACT_WORDS = {
  clear: {
    notDone: 'Not cleared',
    nothingThere: 'This chat has nothing to clear',
    unknown: {
      text: 'It is not known whether the chat was cleared: no connection to the server. This page keeps checking.',
    },
  },
  compact: {
    notDone: 'Not compacted',
    nothingThere: 'This chat has nothing to compact',
    unknown: {
      text: 'It is not known whether compacting started: no connection to the server. This page keeps checking.',
    },
  },
};

const DECISION_UNKNOWN =
  'No connection to the server. It is not known whether your decision arrived. This page keeps checking.';
const ALREADY_DECIDED = 'This had already been decided.';
const NOT_ALWAYS_ALLOWED = 'It is not always allowed. This decision covers one run.';
const CHAT_BUSY = 'This chat already has a reply running';
const DECISION_WORDS = {
  allow: { button: 'Allow', refused: 'Not allowed', stored: 'Command allowed' },
  deny: { button: 'Deny', refused: 'Not denied', stored: 'Command denied' },
  'always-allow': {
    button: 'Always allow this command',
    refused: 'Not allowed',
    stored: 'Command always allowed',
  },
};

type ChatOptions = {
  api: Api;
  openReplyStream: OpenReplyStream;
  drafts: Drafts;
  // Without it nothing can be added to a message.
  uploads?: Uploads;
  newSendId(): string;
  onChatCreated(chatId: string): void;
  // The new chat's first message arrived in this chat. Also told once the owner is at another one.
  onNewChatMade?(chatId: string): void;
  // A message arrived in a chat, which takes the chat out of the archive, or a chat was made while
  // the owner is at another one.
  onChatListChanged?(): void;
  // The chat made for the new chat's first message is gone. The text stays the new chat's.
  onMadeChatGone?(chatId: string): void;
  onLoginEnded(): void;
  // A read shows that a clear or compaction was done, whose answer was lost. Not told once the owner
  // knew it as not done and the chat went on: a question that is open then is about the new messages.
  onLostActDone?(name: ActName): void;
  // The server may have put a command on the list of always allowed ones.
  onAlwaysAllowed?(): void;
  // A model may have read the chat for a message of this page: it was accepted, or its answer was
  // lost. The key is the chat's id, or 'new'. Also told once the owner is at another chat.
  onChoiceSpent?(chatKey: string, choice: Choice): void;
  // What a press on the line of a save has brought, or what was saved, for the status line while
  // this chat is open.
  sayIn?(chatKey: string, words: string): void;
};

export type ActName = 'clear' | 'compact';

type LostAct = {
  name: ActName;
  lastMessageId: string; // the newest one known at the press
  waitingCommandIds: string[]; // at the press
  failure: Failure;
  // The time of one more look, once a read did not show the act. Unknown until then.
  lookAgainAt?: number;
};

// By chat id. The answer was lost, while the server may have cleared or compacted the chat, or may
// still do so. Kept outside the visits, because the owner may leave before a read tells.
type LostActs = Map<string | undefined, LostAct>;

type DecisionAnswer = Answer<string | undefined>;

// By command id, until the answer, and one for always until a read decides it. Kept outside the
// visits, so that coming back to a chat finds them.
type SentDecisions = Map<
  string,
  { chatId: string | undefined; decision: Decision; answer: Promise<DecisionAnswer> }
>;

// By command id. The answer was lost, while the server may still store the decision. Kept outside the
// visits too, because the owner may leave the chat before its later reads are made.
type LostDecisions = Map<
  string,
  { chatId: string | undefined; decision: Decision; readTimes: number[] }
>;

type KeptOutsideVisits = {
  sentDecisions: SentDecisions;
  lostDecisions: LostDecisions;
  lostActs: LostActs;
  sentMemoryPresses: SentMemoryPresses;
  explanationLine: ExplanationLine;
  stepExplanations: StepExplanations;
  filePlaces: FilePlaces;
  goneChats: Set<string>; // the ids of chats this page knows to be gone
};

// By the key of a file, counted up from the first one shown. So a file keeps its row in every state,
// also when one chosen later gets there before it.
type FilePlaces = Map<string, number>;

// Messages now known to be in the chat, and what the box may still hold of them.
// The ids of a whole chat stand in its order.
type Arrived = { sendIds: Set<string | null>; files: SentFile[]; tried: TriedText[] };

// What the read of the saves came to, once an opened chat waits for it no longer.
type OpeningSaves = 'read' | 'failed' | 'late';

type Screen = {
  // A chat that is gone was deleted when it had loaded in this stay, and is missing otherwise.
  state: 'new' | 'loading' | 'loaded' | 'failed' | 'missing' | 'deleted';
  // A text or files not sent went with the chat that is gone.
  isTextGone: boolean;
  messages: ShownMessage[];
  // A message that was not sent and its reply, for as long as they fade out.
  takenBack: ShownMessage[];
  // The keys of the message sent last and of its reply, which rise into place.
  arrivingKeys: string[];
  connectionLost: boolean;
  text: string;
  // The rows of the box, the same array until one changes. The files of a message on its way stand in
  // the chat instead.
  files: ChosenFile[];
  phase: LedgePhase;
  notice: Notice | undefined;
  // An act whose answer was lost, until a read answers. Nothing can be sent meanwhile.
  unknownAct: ActName | undefined;
  announcement: string;
  // The look for a command the running reply told of, which no load has shown yet.
  commandRead: 'none' | 'reading' | 'failed';
  // By command id, from the press until a read shows what came of it.
  decisions: Record<string, Decision>;
  commandNotices: Record<string, string>;
  // What the chat saved, read apart from its messages.
  memories: ReadMemories;
  // Of the last read, and the same object until the next one. An opened chat has none before it.
  figures: ChatFigures | undefined;
  // What the message in the box was tried with, and goes again with whatever is chosen now.
  retryChoice: Choice | undefined;
  // Of the message on its way or the reply that runs, when it was sent from this page.
  replyChoice: Choice | undefined;
};

type ChatVisit = ReturnType<typeof createChatVisit>;

let newChatStays = 0;

/** What the page shows of one chat, or of the new chat when there is no id, and what it can do. */
export function useChat(chatId: string | undefined, options: ChatOptions) {
  const latestOptions = useRef(options);
  useLayoutEffect(() => {
    latestOptions.current = options;
  });

  const [sentCount, setSentCount] = useState(0);
  const countSent = () => setSentCount((count) => count + 1);

  const [sentDecisions] = useState<SentDecisions>(() => new Map());
  const [lostDecisions] = useState<LostDecisions>(() => new Map());
  const [lostActs] = useState<LostActs>(() => new Map());
  const [sentMemoryPresses] = useState<SentMemoryPresses>(() => ({
    undos: new Set(),
    pins: new Set(),
  }));
  const [explanationLine] = useState(() =>
    createExplanationLine((...asked) => latestOptions.current.api.explainCommand(...asked)),
  );
  const [stepExplanations] = useState(() =>
    createStepExplanations((...asked) => latestOptions.current.api.explainToolCall(...asked)),
  );
  const [filePlaces] = useState<FilePlaces>(() => new Map());
  const [goneChats] = useState(() => new Set<string>());
  const kept = {
    filePlaces,
    goneChats,
    sentDecisions,
    lostDecisions,
    lostActs,
    sentMemoryPresses,
    explanationLine,
    stepExplanations,
  };
  const createVisit = () => createChatVisit(chatId, latestOptions, countSent, kept);

  const [open, setOpen] = useState(() => ({
    chatId,
    visit: createVisit(),
    // Visits whose message or act was still on its way when the owner left. Coming back goes on with
    // them.
    sending: [] as ChatVisit[],
  }));
  // Changed while rendering, so that no chat is ever drawn with the messages of the one before.
  if (open.chatId !== chatId) {
    const sending = [open.visit, ...open.sending].filter((visit) => visit.isSending());
    const known = [open.visit, ...sending].find((visit) => visit.isFor(chatId));
    const visit = known ?? createVisit();
    setOpen({ chatId, visit, sending });
  }

  const { visit } = open;
  const screen = useSyncExternalStore(visit.subscribe, visit.read);
  const explanations = useSyncExternalStore(explanationLine.subscribe, explanationLine.read);
  const shownStepExplanations = useSyncExternalStore(
    stepExplanations.subscribe,
    stepExplanations.read,
  );
  useEffect(() => {
    visit.start();
    return visit.leave;
  }, [visit]);

  /** For a chat deleted in this page. A message still on its way there goes with it. */
  function dropDeletedChat(deletedChatId: string) {
    for (const known of [visit, ...open.sending]) known.dropDeletedChat(deletedChatId);
  }

  return {
    ...screen,
    chatKey: visit.chatKey,
    canSend: canSend(screen),
    blocksSend: whyFilesWait(screen.files) !== undefined,
    canEditAgain: messageToEditAgain(screen) !== undefined,
    isGone: isGone(screen),
    isActUnknown: screen.unknownAct !== undefined,
    notice: noticeToShow(screen),
    sentCount,
    setText: visit.setText,
    addFiles: visit.addFiles,
    removeFile: visit.removeFile,
    tryFileAgain: visit.tryFileAgain,
    tellWhyNotSent: visit.tellWhyNotSent,
    editAgain: visit.editAgain,
    send: visit.send,
    stop: visit.stop,
    refuseAct: visit.refuseAct,
    clear: visit.clear,
    compact: visit.compact,
    followReply: visit.followReply,
    retryLoad: visit.retryLoad,
    readAgain: visit.readAgain,
    dropDeletedChat,
    retryCommandRead: visit.retryCommandRead,
    decide: visit.decide,
    explanations,
    askExplanation: visit.askExplanation,
    stepExplanations: shownStepExplanations,
    openStepExplanation: visit.openStepExplanation,
    askStepExplanation: visit.askStepExplanation,
    readStep: visit.readStep,
    readToldSaves: visit.readToldSaves,
    undoSave: visit.undoSave,
    setPinned: visit.setPinned,
    setCovered: visit.setCovered,
  };
}

/**
 * One stay at a chat: its messages, the text in its box, and the reply it follows. The new chat's
 * stay goes on in the chat its first message makes. A message on its way when the owner leaves is
 * still sent.
 */
function createChatVisit(
  openedChatId: string | undefined,
  latestOptions: { readonly current: ChatOptions },
  countSent: () => void,
  kept: KeptOutsideVisits,
) {
  const { sentDecisions, lostDecisions, lostActs, sentMemoryPresses } = kept;
  const { explanationLine, stepExplanations, filePlaces, goneChats } = kept;
  const { api, drafts, uploads } = latestOptions.current;
  const chatKey = openedChatId ?? nextNewChatKey();
  // The new chat's text moves to the made chat once that chat holds a message.
  let draftKey = openedChatId ?? NEW_CHAT;
  let draft: Draft = drafts.read(draftKey);
  let chatId = openedChatId === NOT_KNOWN_YET ? undefined : (openedChatId ?? draft.chatId);
  // The key each file of the draft had last, by its id.
  const fileKeys = new Map<string, string>();
  // The files that were not there at the last look at the uploads.
  let keysNotThere = uploadRows().map(({ key }) => key);
  let screen: Screen = {
    state: openedChatId === undefined ? 'new' : 'loading',
    isTextGone: false,
    messages: [],
    takenBack: [],
    arrivingKeys: [],
    connectionLost: false,
    text: draft.text,
    files: rowsOf(draft.files, []),
    phase: 'idle',
    notice: draft.notSentUntold && { text: NOT_SENT_BEFORE },
    unknownAct: unknownActIn(openedChatId),
    announcement: '',
    commandRead: 'none',
    decisions: {},
    commandNotices: {},
    memories: NO_MEMORIES,
    figures: openedChatId === undefined ? chatFiguresFrom([]) : undefined,
    retryChoice: draft.choice,
    replyChoice: undefined,
  };
  let isOnScreen = false;
  let showChange = () => {};
  let runningReplyId: string | undefined;
  // The reply that a Stop pressed here may have stopped: a refused press is forgotten, one that got
  // no answer is kept.
  let replyIdStoppedHere: string | undefined;
  let closeStream = () => {};
  let loadTimer: ReturnType<typeof setTimeout> | undefined;
  let takenBackTimer: ReturnType<typeof setTimeout> | undefined;
  // Only while an opened chat has its messages and waits for its saves.
  let savesWaitTimer: ReturnType<typeof setTimeout> | undefined;
  let hasLookedInWait = false;
  let shownAt = Number.NEGATIVE_INFINITY;
  // The load that `loadTimer` waits for is the one after a stop elsewhere.
  let isLoadAfterStopDue = false;
  // An answer counts only for the last load asked for.
  let loadNumber = 0;
  // Something else on the page has said already that the chat is gone.
  let isGoneTold = false;
  // What stood in the box when another tab emptied it: it was sent or cleared there, or its chat was
  // found gone.
  let draftClearedElsewhere: Draft | undefined;
  let lastSendIdTried: string | undefined;
  let lastChoiceTried: Choice | undefined;
  // Counts the sends, because a message that is sent again keeps its sendId.
  let sendNumber = 0;
  // Sends that went with their chat, which was deleted here before their answer came.
  const droppedSends = new Set<number>();
  // Each message tried and not known to have arrived. Written again with the same files, it is still
  // the same message. The choice is missing once it is sure that it did not arrive.
  const triedMessages = new Map<string, TriedText>();
  // A message may have arrived, or a command changed, that no load has shown yet.
  let mayMissChange = false;
  let letDraftGo = () => {};
  let hasMissedDraftChange = false;
  // Another tab keeps another message under the same key, and the browser told so.
  let hasOwnText = false;
  // Decisions with an answer that no read has confirmed yet.
  const answeredDecisions = new Map<string, { decision: Decision; answer: DecisionAnswer }>();
  // The later reads for lost decisions, while the owner is at this chat.
  let laterReadTimers: ReturnType<typeof setTimeout>[] = [];
  // What was said of the last act that was not done. It goes when a later read shows the act.
  let notDoneNotice: Notice | undefined;
  // Tells why Send does nothing. It goes when the files change state or number.
  let filesWaitNotice: Notice | undefined;
  // Tells that files go up again. It goes once none of them, known by their keys, is on its way.
  let upAgain: { notice: Notice; keys: string[] } | undefined;
  let lookAgainTimer: ReturnType<typeof setTimeout> | undefined;
  let letExplanationsGo = () => {};
  let letStepExplanationsGo = () => {};
  let explanationAnnouncedTimer: ReturnType<typeof setTimeout> | undefined;
  const announcedCommandIds = new Set<string>();
  // The steps whose saves were read once more because a read of the chat showed their end.
  const stepIdsReadAgain = new Set<string>();
  // The last reply whose end was followed by a read of the chat.
  let replyIdReadAtEnd: string | undefined;
  // Behind a drawer or a dialog nothing that the page says is heard.
  let isCovered = false;
  // Its answer is told in one line with what was saved.
  let isReadingChat = false;
  // What is said again after the saves while this announcement stands: an end that was not heard,
  // or that a command waits.
  let afterNews: { announcement: string; words: string } | undefined;
  // The end of a reply with its saves, as a read has just told it, before its other news.
  let endWithSaves: string[] = [];
  const memorySaves = createMemorySaves(
    api,
    sentMemoryPresses,
    {
      showMemories: (memories) => change({ memories }),
      say: (words) => latestOptions.current.sayIn?.(chatKey, words),
      tellLoginEnded: () => latestOptions.current.onLoginEnded(),
      readChatAgain: () => readAgain(),
      tellNews,
    },
    openedChatId === undefined,
  );
  noteTried();
  waitForSentDecisions();

  function change(changes: Partial<Screen>) {
    const changed = { ...screen, ...changes };
    // While a message is on its way the box is empty of it, and the draft still holds it.
    const inBox = changed.phase === 'sending' ? draftWithoutSent(changed.messages) : draft;
    const isDraftInBox = inBox === draft && changed.text === draft.text;
    noteKeysAndPlaces(inBox.files);
    const files = rowsOf(inBox.files, screen.files);
    const isWaitOver =
      changed.notice === filesWaitNotice && statesOf(files) !== statesOf(screen.files);
    const isUpAgainOver =
      changed.notice === upAgain?.notice && !files.some((row) => isOnItsWayAgain(row));
    if (isOnScreen) keysNotThere = uploadRows().map(({ key }) => key);
    screen = {
      ...changed,
      files,
      notice: isWaitOver || isUpAgainOver ? undefined : changed.notice,
      retryChoice: isDraftInBox ? draft.choice : undefined,
      replyChoice: changed.phase === 'idle' ? undefined : changed.replyChoice,
    };
    showChange();
  }

  function isOnItsWayAgain({ key, state }: ChosenFile) {
    return state !== 'there' && state !== 'failed' && !!upAgain?.keys.includes(key);
  }

  function draftWithoutSent(messages: ShownMessage[]): Draft {
    const sent = messages.find(({ key }) => key === lastSendIdTried);
    // By its files, because what is left of it once a part was found in the chat has no sendId.
    return withoutFiles(draft, sent?.files);
  }

  function uploadRows() {
    return uploads?.rows(draftKey) ?? [];
  }

  /** The keys tell `settleFile` which file was replaced, and the places give `rowsOf` its order. */
  function noteKeysAndPlaces(filesThere: SentFile[] = []) {
    for (const { id } of filesThere) fileKeys.set(id, fileKeyOf(id));
    const keys = [
      ...filesThere.map(({ id }) => fileKeyOf(id)),
      ...uploadRows().map(({ key }) => key),
    ];
    for (const key of keys) {
      if (!filePlaces.has(key)) filePlaces.set(key, filePlaces.size);
    }
  }

  function fileKeyOf(fileId: string) {
    return uploads?.keyOf(fileId) ?? fileId;
  }

  /** The rows of the files that are there and of the others. Gives `before` when none has changed. */
  function rowsOf(filesThere: SentFile[] = [], before: ChosenFile[]): ChosenFile[] {
    const notThere = uploadRows();
    const there: ChosenFile[] = [];
    for (const file of filesThere) {
      const key = fileKeyOf(file.id);
      // It is uploaded again, and that row stands for it.
      if (notThere.some((row) => row.key === key)) continue;
      const drawing = uploads?.drawingOf(file.id);
      const known = before.find((row) => row.file?.id === file.id && row.drawing === drawing);
      there.push(known ?? rowOfFileThere(key, file, drawing));
    }
    const placeOf = ({ key }: ChosenFile) => filePlaces.get(key) ?? filePlaces.size;
    const rows = [...there, ...notThere].sort((a, b) => placeOf(a) - placeOf(b));
    const isSame = rows.length === before.length && rows.every((row, at) => row === before[at]);
    return isSame ? before : rows;
  }

  function subscribe(listener: () => void) {
    showChange = listener;
    return () => {
      showChange = () => {};
    };
  }

  function start() {
    isOnScreen = true;
    followDraft();
    uploads?.look(draftKey);
    // A file may have got there while the owner was at another chat.
    handleUploads();
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    setLaterReads();
    setLookAgain();
    letExplanationsGo = explanationLine.follow(handleExplanation);
    letStepExplanationsGo = stepExplanations.follow(handleStepExplanation);
    if (chatId !== undefined && !isGone(screen)) memorySaves.waitForSentPresses(chatId);
    // The answer to a message on its way tells more than a load would.
    if (screen.phase !== 'sending') {
      load();
      return;
    }
    // Nobody told of changes made while the owner was at another chat.
    hasMissedDraftChange = true;
    change({ messages: explanationLine.withTexts(screen.messages) });
    showToLine();
    if (hasCommand(screen.messages)) mayMissChange = true;
    readMemorySaves();
  }

  function leave() {
    isOnScreen = false;
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('focus', handleFocus);
    letDraftGo();
    cancelLoad();
    memorySaves.leave();
    stopFollowing();
    clearLaterReads();
    clearTimeout(lookAgainTimer);
    letExplanationsGo();
    explanationLine.show(chatId, []);
    letStepExplanationsGo();
    stepExplanations.leave();
    endExplanationAnnouncement();
    // Nothing moves when the owner comes back.
    clearTimeout(takenBackTimer);
    change({ takenBack: [], arrivingKeys: [] });
  }

  function isFor(otherChatId: string | undefined) {
    if (otherChatId === undefined) return draftKey === NEW_CHAT;
    return otherChatId === chatId;
  }

  // Loading

  async function load() {
    cancelLoad();
    if (chatId === undefined || isGone(screen)) return;
    const thisLoad = loadNumber;
    const loadedChatId = chatId;
    isReadingChat = true;
    const savesRead = readMemorySaves();
    const answer = await api.readChat(loadedChatId);
    // Also when it comes late or after the owner left: a chat that was deleted never comes back.
    if (!answer.ok && isChatGone(answer.failure)) {
      handleChatGone(loadedChatId);
      return;
    }
    if (thisLoad !== loadNumber) return;
    // A chat that shows for the first time shows whole, so that no line changes under the owner.
    const isOpening = answer.ok && screen.state !== 'loaded';
    const openingSaves = isOpening ? await savesInTime(savesRead) : undefined;
    if (thisLoad !== loadNumber) return;
    endSavesWait();
    isReadingChat = false;
    if (answer.ok) {
      const isOutdated = hasLookedInWait;
      showLoaded(loadedChatId, answer.value, openingSaves);
      handleActsRead(answer.value);
      if (isOutdated) readAgain();
    } else {
      handleNotLoaded(answer.failure);
    }
  }

  async function readMemorySaves(): Promise<boolean> {
    if (chatId === undefined || isGone(screen)) return false;
    return memorySaves.read(chatId);
  }

  function readToldSaves() {
    if (chatId !== undefined && !isGone(screen)) memorySaves.readToldSaves(chatId);
  }

  function undoSave(save: MemorySave) {
    if (isOnScreen && chatId !== undefined && !isGone(screen)) memorySaves.undo(chatId, save);
  }

  function setPinned(save: MemorySave, isPinned: boolean) {
    if (!isOnScreen || chatId === undefined || isGone(screen)) return;
    memorySaves.setPinned(chatId, save, isPinned);
  }

  /** The words for the end of a reply, after those for what it saved. */
  function tellEnd(replyId: string, end: string): string {
    memorySaves.noteReplyEnded(replyId);
    afterNews = isCovered ? { announcement: end, words: end } : undefined;
    return isCovered ? end : joinSentences([memorySaves.takeNews(), end]);
  }

  function tellNews(wordsBefore: string[] = []): boolean {
    if (isCovered || isReadingChat) return false;
    const news = memorySaves.takeNews();
    if (news === '') return false;
    change({ announcement: joinSentences([...wordsBefore, news, wordsThatStand()]) });
    return true;
  }

  function wordsThatStand(): string {
    return afterNews?.announcement === screen.announcement ? afterNews.words : '';
  }

  /** What was saved behind a drawer or a dialog is told once that has closed. */
  function setCovered(isCoveredNow: boolean) {
    isCovered = isCoveredNow;
    tellNews();
  }

  function savesInTime(savesRead: Promise<boolean>) {
    return new Promise<OpeningSaves>((resolve) => {
      savesWaitTimer = setTimeout(resolve, SAVES_WAIT_MILLISECONDS, 'late');
      savesRead.then((isRead) => resolve(isRead ? 'read' : 'failed'));
    });
  }

  function endSavesWait() {
    clearTimeout(savesWaitTimer);
    savesWaitTimer = undefined;
  }

  function cancelLoad() {
    clearTimeout(loadTimer);
    endSavesWait();
    hasLookedInWait = false;
    isLoadAfterStopDue = false;
    isReadingChat = false;
    loadNumber += 1;
  }

  function loadLater() {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(load, LOAD_AGAIN_MILLISECONDS);
  }

  /** A delete stops the reply before it removes the chat, so a read at once may still find it. */
  function loadAfterStopElsewhere() {
    loadLater();
    isLoadAfterStopDue = true;
    // A message sent meanwhile ends the wait, and its answer asks for the read instead.
    mayMissChange = true;
  }

  function retryLoad() {
    if (screen.state !== 'failed') return;
    change({ state: 'loading' });
    load();
  }

  /**
   * Loads what may have changed, also when the reply ends or a message is sent meanwhile. With
   * `goneIsTold` a chat found gone is shown so and not announced. It is over once the chat was answered.
   */
  async function readAgain(goneIsTold = false) {
    if (!isOnScreen) return;
    if (goneIsTold) isGoneTold = true;
    mayMissChange = true;
    // A load would end the sending on the page. The answer to the message asks for one instead.
    if (screen.phase === 'sending') {
      cancelLoad();
      readMemorySaves();
    } else await load();
  }

  // Another tab or device may have decided a command, or put its text on the list of always allowed
  // ones or taken it off, or sent a message with another model, or undone a save, and no event tells
  // of that.
  function handleVisibility() {
    if (document.visibilityState !== 'visible') return;
    shownAt = performance.now();
    // A new load would drop the messages that are there already, so it waits until they show. They can
    // be old by now, as a locked phone stops the wait.
    if (savesWaitTimer !== undefined) {
      hasLookedInWait = true;
      return;
    }
    // A read of the chat now would take the place of the later one, which may be the first to find
    // the chat gone.
    if (isLoadAfterStopDue) readMemorySaves();
    else readAgain();
  }

  // Of two windows side by side none is ever hidden, so only the focus tells of a look.
  function handleFocus() {
    const isSameLook = performance.now() - shownAt < SAME_LOOK_MILLISECONDS;
    if (document.visibilityState !== 'visible' || isSameLook) return;
    // The opening has a read of its own.
    if (screen.state === 'loaded') readMemorySaves();
  }

  function readNewCommand() {
    change({ commandRead: 'reading' });
    readAgain();
  }

  function retryCommandRead() {
    if (screen.commandRead === 'failed') readNewCommand();
  }

  function giveUpCommandRead() {
    if (screen.commandRead === 'reading') change({ commandRead: 'failed' });
  }

  function handleNotLoaded(failure: Failure) {
    tellNews();
    if (screen.state === 'loading') change({ state: 'failed' });
    giveUpCommandRead();
    showDecisionsUnknown();
    if (failure.kind === 'login-ended') {
      keepCheckingUnknowns();
      latestOptions.current.onLoginEnded();
      return;
    }
    if (screen.state !== 'failed') loadLater();
    else keepCheckingUnknowns();
  }

  /**
   * Only for an answer that proves it, a 404 that `isChatGone` takes or a delete that is done: the
   * text not sent to this very chat is removed for good. The new chat keeps its text.
   */
  function handleChatGone(goneChatId: string) {
    goneChats.add(goneChatId);
    const isNewChat = draftKey === NEW_CHAT;
    // A first message on its way gets the same answer, and needs the chat's id until then.
    if (isNewChat && screen.phase === 'sending' && goneChatId === chatId) return;
    forgetStepsAndCommandsOf(goneChatId);
    lostActs.delete(goneChatId);
    const notSent = [draft, drafts.read(goneChatId), draftClearedElsewhere ?? { text: '' }];
    drafts.clear(goneChatId);
    drafts.forgetMadeChat(goneChatId);
    // Another tab that does not know yet may still write a text.
    if (goneChatId === draftKey) letDraftGo();
    uploads?.endFor(goneChatId);
    if (isNewChat) {
      untieNewChatFrom(goneChatId);
      return;
    }
    // The new chat was tied to another chat before it became this one.
    if (goneChatId !== chatId || isGone(screen)) return;

    // Before anything changes the screen, which then has no row for an upload that was ended.
    const isTextGone = screen.files.length > 0 || notSent.some(hasSomethingToSend);
    cancelLoad();
    memorySaves.leave();
    stopFollowing();
    clearTimeout(takenBackTimer);
    clearTimeout(lookAgainTimer);
    const wasLoaded = screen.state === 'loaded';
    draft = { text: '' };
    const sentences = [wasLoaded ? DELETED : MISSING];
    if (isTextGone) sentences.push(NOT_SENT_GONE);
    // An address without a chat is no news of its own, but a lost text is.
    const isNews = wasLoaded || isTextGone;
    change({
      state: wasLoaded ? 'deleted' : 'missing',
      isTextGone,
      messages: [],
      takenBack: [],
      arrivingKeys: [],
      text: '',
      phase: 'idle',
      notice: undefined,
      unknownAct: undefined,
      connectionLost: false,
      announcement: isNews && !isGoneTold ? sentences.join(' ') : '',
      commandRead: 'none',
      decisions: {},
      commandNotices: {},
      memories: NO_MEMORIES,
    });
  }

  /**
   * A visit that was left is not told when its chat goes, so it looks before it writes. Answers
   * whether the chat is gone.
   */
  function takeInIfGone() {
    if (goneChats.has(draftKey)) handleChatGone(draftKey);
    return isGone(screen);
  }

  function forgetStepsAndCommandsOf(goneChatId: string) {
    explanationLine.dropChat(goneChatId);
    stepExplanations.dropChat(goneChatId);
    for (const [commandId, sent] of sentDecisions) {
      if (sent.chatId === goneChatId) sentDecisions.delete(commandId);
    }
    for (const [commandId, lost] of lostDecisions) {
      if (lost.chatId === goneChatId) stopLookingFor(commandId);
    }
  }

  /**
   * For a chat deleted in this page. The new chat's first message may still be on its way to the
   * chat made for it. That message goes too, and its answer counts no more.
   */
  function dropDeletedChat(deletedChatId: string) {
    const isMadeChat = draftKey === NEW_CHAT && deletedChatId === chatId;
    const isOnItsWay = isMadeChat && screen.phase === 'sending';
    if (isOnItsWay && lastSendIdTried !== undefined) {
      droppedSends.add(sendNumber);
      forgetSentText(lastSendIdTried);
      change({ phase: 'idle', messages: [], arrivingKeys: [], text: draft.text });
    }
    handleChatGone(deletedChatId);
    // Another tab may have kept a newer text for the new chat.
    if (isOnItsWay && isOnScreen) takeMissedChangeOver();
  }

  function showLoaded(
    loadedChatId: string,
    readMessages: ChatMessage[],
    openingSaves?: OpeningSaves,
  ) {
    // The new chat was open while its first reply ran.
    if (screen.state !== 'loaded' && screen.state !== 'new') {
      const ended = readMessages.filter(({ status }) => status !== 'running');
      memorySaves.noteEndedAtOpening(ended.map(({ id }) => id));
    }
    // The answer to the read on its way tells of them.
    if (openingSaves === 'late') memorySaves.awaitSteps(endedStepsOf(readMessages));
    // A read that failed goes out again by itself.
    else if (openingSaves !== 'failed') readSavesOfNewSteps(readMessages);
    change({ figures: chatFiguresFrom(readMessages) });
    const messages = explanationLine.withTexts(readMessages);
    mayMissChange = false;
    draftClearedElsewhere = undefined;
    // The chat is there, so what was told is not true.
    isGoneTold = false;
    const filesInChat = messages.flatMap(({ files }) => files);
    const arrived = takeArrived(sendIdsOf(messages), filesInChat);
    const draftBefore = draft;
    const hasArrived =
      withoutArrived(draft, arrived.sendIds) !== draft ||
      arrived.tried.some((tried) => withoutWordsOf(draft, tried, arrived.sendIds) !== draft);
    forgetArrived(arrived);
    const hasDraftShrunk = draft !== draftBefore;
    if (hasArrived) tellMessageArrived();
    const lastTried = messages.find(({ sendId }) => sendId === lastSendIdTried)?.sendId;
    const hasLastArrived = !!lastTried && holdsMessage(draftBefore, lastTried);
    const wasFollowing = runningReplyId !== undefined;
    const followed = messages.find(({ id }) => id === runningReplyId);
    const noticeLeft = wasFollowing ? withoutReplyNotice() : withoutStopNotice();
    if (followed?.status === 'running') {
      showMessagesBefore(followed, messages);
      // The stream gives the rest without a gap once it is back. Until then only a load can tell
      // that the reply ended.
      if (screen.connectionLost || screen.phase === 'stopping') loadLater();
      return;
    }
    stopFollowing();

    const isNewChat = draftKey === NEW_CHAT;
    // The chat was made, but no message arrived in it.
    if (isNewChat && messages.length === 0) return;

    if (isNewChat) {
      latestOptions.current.onNewChatMade?.(loadedChatId);
      // The text that waits in the made chat may have arrived too.
      forgetStored(loadedChatId, arrived);
      moveDraftToMadeChat(loadedChatId);
    }
    // A reply that is gone from its chat has nothing to tell.
    const plainEnd = endAnnouncement(followed?.status, followed);
    const end = followed ? tellEnd(followed.id, plainEnd) : plainEnd;
    if (end !== plainEnd) endWithSaves = [end];
    change({
      state: 'loaded',
      messages: shownMessages(messages, screen.messages),
      connectionLost: false,
      text: draft.text,
      phase: 'idle',
      notice: hasLastArrived || (hasDraftShrunk && holdsNothing(draft)) ? undefined : noticeLeft,
      announcement: wasFollowing ? end : screen.announcement,
      commandRead: 'none',
    });
    const running = messages.find(({ status }) => status === 'running');
    if (running) {
      follow(running.id, running.lastEventNumber ?? 0);
      const { key } = screen.messages.find(({ id }) => id === running.id) ?? {};
      // The answer to the message was lost, and it was sent from here all the same.
      if (lastTried && key === replyKey(lastTried)) change({ replyChoice: lastChoiceTried });
    }

    // It had been taken back, and comes from the box once more.
    if (hasLastArrived) {
      change({ takenBack: [], arrivingKeys: [lastTried] });
      countSent();
    }
    if (isNewChat) latestOptions.current.onChatCreated(loadedChatId);
  }

  /**
   * The read of the saves that went out with this read of the chat may be from before the end of a
   * step that the page did not see end. At the opening only the last reply can have such a step.
   */
  function readSavesOfNewSteps(messages: ChatMessage[]) {
    const lastReply = messages.findLast(({ role }) => role === 'assistant');
    const isOpening = screen.state !== 'loaded';
    const mayBeNew = isOpening ? messages.filter((message) => message === lastReply) : messages;
    const known = new Set([
      ...endedStepsOf(screen.messages),
      ...screen.memories.saves.map(({ toolCallId }) => toolCallId),
      // While its stream is lost, a running reply on screen does not learn that they ended.
      ...stepIdsReadAgain,
    ]);
    const newStepIds = endedStepsOf(mayBeNew).filter((id) => !known.has(id));
    if (newStepIds.length === 0) return;
    for (const id of newStepIds) stepIdsReadAgain.add(id);
    memorySaves.awaitSteps(newStepIds);
    readMemorySaves();
  }

  function showMessagesBefore(followed: ChatMessage, messages: ChatMessage[]) {
    const before = shownMessages(messages.slice(0, messages.indexOf(followed)), screen.messages);
    // The stream may have given more of the text and steps than the load, but it gives no commands.
    const shownReply = screen.messages
      .filter(({ id }) => id === followed.id)
      .map((reply) => ({ ...reply, commands: followed.commands }));
    change({ messages: [...before, ...shownReply], text: draft.text, commandRead: 'none' });
  }

  // The running reply

  function follow(replyId: string, afterEventNumber: number) {
    runningReplyId = replyId;
    change({ phase: 'running', announcement: REPLYING });
    closeStream = latestOptions.current.openReplyStream(replyId, afterEventNumber, {
      onText: (text) => changeReply(replyId, (reply) => ({ ...reply, text: reply.text + text })),
      onToolCall(toolCall) {
        const endedStepIds = endedRememberSteps([toolCall]);
        // First, so that the step has no step line in between.
        memorySaves.noteStepsEnded(endedStepIds);
        changeReply(replyId, (reply) => ({
          ...reply,
          toolCalls: withToolCall(reply.toolCalls, toolCall),
        }));
        const isCommandStart = toolCall.name === 'Bash' && toolCall.status === 'running';
        if (isCommandStart && mayUseCommand()) readAgain();
        if (endedStepIds.length > 0) readMemorySaves();
      },
      onCommandWaiting: readNewCommand,
      onFinished: (end) => finishReply(replyId, end),
      onConnection: handleConnection,
      onLoginEnded() {
        cancelLoad();
        giveUpCommandRead();
        keepCheckingUnknowns();
        latestOptions.current.onLoginEnded();
      },
    });
  }

  function stopFollowing() {
    closeStream();
    closeStream = () => {};
    runningReplyId = undefined;
  }

  function changeReply(replyId: string, changed: (reply: ShownMessage) => ShownMessage) {
    change({
      messages: screen.messages.map((message) =>
        message.id === replyId ? changed(message) : message,
      ),
    });
  }

  function finishReply(replyId: string, { status, error, saved }: ReplyEnd) {
    cancelLoad();
    stopFollowing();
    const ended = screen.messages.find(({ id }) => id === replyId);
    const running = ended?.toolCalls.filter(({ status }) => status === 'running') ?? [];
    memorySaves.noteStepsEnded(endedRememberSteps(running.map(cutOffIfRunning)));
    changeReply(replyId, (reply) => ({
      ...reply,
      status: saved ? status : 'end-not-saved',
      error: error ?? null,
      toolCalls: reply.toolCalls.map(cutOffIfRunning),
    }));
    change({
      phase: 'idle',
      connectionLost: false,
      notice: withoutReplyNotice(),
      announcement: tellEnd(replyId, endAnnouncement(status, ended)),
    });
    // No event tells what the reply cost, or whether it used an allowed command. Once for each reply:
    // one whose end was not saved is followed again by the read, and ends again.
    if (replyIdReadAtEnd !== replyId) {
      replyIdReadAtEnd = replyId;
      mayMissChange = true;
    }
    if (status === 'stopped' && replyIdStoppedHere !== replyId) loadAfterStopElsewhere();
    else if (mayMissChange) {
      load();
      return;
    }
    readMemorySaves();
  }

  function handleConnection(isConnected: boolean) {
    change({
      connectionLost: !isConnected,
      announcement: isConnected ? REPLYING : 'Connection lost',
    });
    // A stream refused for good never tells that the reply ended, but the loaded chat does.
    if (isConnected && !mayMissChange) cancelLoad();
    else load();
  }

  async function stop() {
    const replyId = runningReplyId;
    if (screen.phase !== 'running' || replyId === undefined) return;
    replyIdStoppedHere = replyId;
    change({ phase: 'stopping', notice: withoutStopNotice() });
    const answer = await api.stopReply(replyId);
    // A refused Stop stopped nothing. One whose answer was lost may have.
    const isRefused = !answer.ok && answer.failure.kind !== 'no-connection';
    if (isRefused && replyIdStoppedHere === replyId) replyIdStoppedHere = undefined;
    if (runningReplyId !== replyId) {
      if (isRefused) readIfStoppedElsewhere(replyId);
      return;
    }

    if (answer.ok || hasReplyEnded(answer.failure)) {
      // The stream tells the end at once, unless it is dead without having noticed.
      loadLater();
      return;
    }
    change({ phase: 'running' });
    if (answer.failure.kind === 'login-ended') latestOptions.current.onLoginEnded();
    else change({ notice: { text: NOT_STOPPED } });
  }

  /** For a Stop that was refused only after the reply had ended. */
  function readIfStoppedElsewhere(replyId: string) {
    // A load during a sending would end it on the page.
    if (!isOnScreen || screen.phase !== 'idle') return;
    const reply = screen.messages.find(({ id }) => id === replyId);
    if (reply?.status === 'stopped') loadAfterStopElsewhere();
  }

  function withoutStopNotice() {
    return screen.notice?.text === NOT_STOPPED ? undefined : screen.notice;
  }

  // One says to press Stop, the others that a reply runs, which is wrong once the reply has ended.
  function withoutReplyNotice() {
    const notice = withoutStopNotice();
    const saysReplyRuns =
      notice?.text === refusedActNotice('clear', CHAT_BUSY).text ||
      notice?.text === refusedActNotice('compact', CHAT_BUSY).text;
    return saysReplyRuns ? undefined : notice;
  }

  /** Follows a reply that was started without a message, and does nothing in a chat that is busy. */
  function followReply(replyId: string) {
    const canFollow = isOnScreen && screen.state === 'loaded' && screen.phase === 'idle';
    if (!canFollow || screen.messages.some(({ id }) => id === replyId)) return;
    change({ messages: [...screen.messages, startedReply(replyId, replyId)] });
    follow(replyId, 0);
  }

  // Clearing and compacting

  /** Refuses an act that cannot be asked for now, says why if nothing says so yet, and tells it. */
  function refuseAct(name: ActName): boolean {
    const isOpen = screen.state === 'new' || screen.state === 'loaded';
    if (!isOnScreen || !isOpen || screen.phase === 'sending' || screen.unknownAct) return true;
    if (screen.phase !== 'idle') {
      change({ notice: refusedActNotice(name, CHAT_BUSY) });
      return true;
    }
    const newest = screen.messages.at(-1);
    if (chatId === undefined || !newest || newest.role === 'clear') {
      change({ notice: refusedActNotice(name, ACT_WORDS[name].nothingThere) });
      return true;
    }
    return false;
  }

  /** Asks once. Only another press asks again: a clear cannot be undone, and compacting costs. */
  async function askFor(name: ActName) {
    const newest = screen.messages.at(-1);
    if (refuseAct(name) || chatId === undefined || !newest) return;

    cancelLoad();
    if (lostActs.get(chatId)?.name !== name) endLostAct();
    const waitingCommandIds = waitingCommands(screen.messages).map(({ id }) => id);
    // Emptied, so that the same words are announced anew.
    change({ phase: 'sending', notice: undefined, announcement: '' });
    const answer: Answer<string | undefined> =
      name === 'clear'
        ? await api.clearChat(chatId, newest.id)
        : await api.compactChat(chatId, newest.id);
    if (takeInIfGone()) return;
    if (!answer.ok && isChatGone(answer.failure)) {
      handleChatGone(chatId);
      return;
    }
    change({ phase: 'idle' });
    if (isOnScreen) takeMissedChangeOver();
    if (!answer.ok) {
      const { failure } = answer;
      handleActFailed({ name, lastMessageId: newest.id, waitingCommandIds, failure });
    } else if (answer.value === undefined) handleCleared();
    else handleCompactionStarted(answer.value);
  }

  function handleCleared() {
    endLostAct();
    // Coming back reads the chat.
    if (!isOnScreen) return;
    countSent();
    change({ announcement: CLEARED });
    mayMissChange = true;
    load();
  }

  function handleCompactionStarted(replyId: string) {
    endLostAct();
    latestOptions.current.onChatListChanged?.();
    if (!isOnScreen) return;
    countSent();
    followReply(replyId);
    if (mayMissChange) load();
  }

  function handleActFailed(act: LostAct) {
    const { name, failure } = act;
    if (mayActBeDone(failure)) {
      lostActs.set(chatId, act);
      if (!isOnScreen) return;
      change({ unknownAct: name });
      mayMissChange = true;
      load();
      return;
    }
    putNameInBox(name);
    if (!isOnScreen) return;
    if (failure.kind !== 'refused') {
      giveUpCommandRead();
      keepCheckingUnknowns();
      latestOptions.current.onLoginEnded();
      return;
    }
    tellNotDone(refusedActNotice(name, failure.sentence));
    // Another device has begun a reply or cleared the chat, which only a read shows.
    if (failure.status === 409) mayMissChange = true;
    if (mayMissChange) load();
  }

  function tellNotDone(notice: Notice) {
    notDoneNotice = notice;
    change({ notice });
  }

  /** Ends what a read decides of an act whose answer was lost, and gives the words for one done. */
  function settleLostAct(messages: ChatMessage[]): string[] {
    const act = lostActs.get(chatId);
    if (!act) return [];
    const done = messageOfAct(act, messages);
    if (done) {
      endLostAct();
      const notice = screen.notice === notDoneNotice ? undefined : screen.notice;
      change({ unknownAct: undefined, notice });
      const wasToldNotDone = act.lookAgainAt !== undefined;
      if (wasToldNotDone && messages.at(-1) !== done) {
        if (act.name === 'compact') latestOptions.current.onChatListChanged?.();
        return [];
      }
      takeNameOutOfBox(act.name);
      countSent();
      latestOptions.current.onLostActDone?.(act.name);
      if (act.name === 'clear') return [CLEARED];
      // A compaction takes the chat out of the archive.
      latestOptions.current.onChatListChanged?.();
      return done.status === 'running' ? [] : [endAnnouncement(done.status, done)];
    }
    if (act.lookAgainAt === undefined) {
      // The request may still reach the server, so the next read may show the act.
      lostActs.set(chatId, { ...act, lookAgainAt: Date.now() + LOAD_AGAIN_MILLISECONDS });
      setLookAgain();
      change({ unknownAct: undefined });
      putNameInBox(act.name);
      tellNotDone(lostActNotice(act, draft.text === commandText(act.name)));
      return [];
    }
    // The reply that runs may be the compaction, whose step comes only at its end. A read follows.
    const isReplyRunning = messages.some(({ status }) => status === 'running');
    if (Date.now() >= act.lookAgainAt && !isReplyRunning) endLostAct();
    return [];
  }

  function endLostAct() {
    lostActs.delete(chatId);
    clearTimeout(lookAgainTimer);
  }

  /** Once the time has passed, the read on coming back is the one more look. */
  function setLookAgain() {
    clearTimeout(lookAgainTimer);
    const wait = (lostActs.get(chatId)?.lookAgainAt ?? 0) - Date.now();
    if (wait > 0) lookAgainTimer = setTimeout(readAgain, wait);
  }

  function unknownActIn(id: string | undefined) {
    const act = lostActs.get(id);
    return act?.lookAgainAt === undefined ? act?.name : undefined;
  }

  /** So that Send tries again. Words and files that stand in the box stay. */
  function putNameInBox(name: ActName) {
    if (draft.text !== '' || !sameMessage(drafts.read(draftKey), draft)) return;
    saveDraft({ text: commandText(name), files: draft.files });
    change({ text: draft.text });
  }

  /** Left there, Send would offer to do it a second time. */
  function takeNameOutOfBox(name: ActName) {
    if (draft.text !== commandText(name)) return;
    const stored = drafts.read(draftKey);
    // Another tab may have changed words or files, and the browser did not tell yet.
    if (!sameMessage(stored, draft)) takeDraftOver(stored);
    if (draft.text !== commandText(name)) return;
    saveDraft(asTried({ text: '', files: draft.files }));
    change({ text: '' });
  }

  // Decisions about commands

  /** Sends one press of Allow, Always allow or Deny. Nothing sends it again but another press. */
  function decide(commandId: string, decision: Decision) {
    if (!isOnScreen) return;
    const command = shownCommand(commandId);
    if (!command || screen.decisions[commandId]) return;
    if (decision !== 'deny' && !canAllow(command, screen)) return;
    if (decision === 'always-allow' && !command.canAlwaysAllow) return;

    const answer = api.decideCommand(commandId, decision);
    sentDecisions.set(commandId, { chatId, decision, answer });
    // Emptied, so that the same words are announced anew when they come for another command.
    change({ commandNotices: without(screen.commandNotices, commandId), announcement: '' });
    waitForDecision(commandId, decision, answer);
    showToLine();
  }

  function shownCommand(commandId: string) {
    const commands = screen.messages.flatMap((message) => message.commands);
    return commands.find(({ id }) => id === commandId);
  }

  /** The owner may come back to a chat before the answer to a decision made there. */
  function waitForSentDecisions() {
    for (const [commandId, sent] of sentDecisions) {
      if (sent.chatId === openedChatId) waitForDecision(commandId, sent.decision, sent.answer);
    }
  }

  async function waitForDecision(
    commandId: string,
    decision: Decision,
    sentAnswer: Promise<DecisionAnswer>,
  ) {
    change({ decisions: { ...screen.decisions, [commandId]: decision } });
    const answer = await sentAnswer;
    // Another visit has heard the answer before this one, or the chat was found gone meanwhile.
    const isHeardOrGone = !sentDecisions.has(commandId);
    // What came of an Always allow is told by a read, which may come only after the owner is back.
    const waitsForRead =
      decision === 'always-allow' && (answer.ok || !isSurelyNotStored(answer.failure));
    if (!waitsForRead) sentDecisions.delete(commandId);
    if (!answer.ok && isSurelyNotStored(answer.failure)) {
      // A chat that has not loaded again shows no command yet. The read ends a notice that is wrong.
      const status = shownCommand(commandId)?.status ?? 'waiting';
      const isOver = isGone(screen) || status !== 'waiting';
      endDecision(
        commandId,
        isOver
          ? undefined
          : stillWaitsNotice(decision, { answer, button: decision, isReplyRunning: false }),
      );
      if (isOnScreen) showToLine();
      if (isOnScreen && answer.failure.kind === 'login-ended') latestOptions.current.onLoginEnded();
      // The command may have gone with its chat, and only a read of the chat tells.
      if (isNotFound(answer.failure)) readAgain();
      return;
    }
    if (waitsForRead) latestOptions.current.onAlwaysAllowed?.();
    answeredDecisions.set(commandId, { decision, answer });
    if (!isHeardOrGone && mayStillBeStored(answer)) noteLost(commandId, decision);
    // Coming back reads the chat, because the command still waits in what was shown last.
    if (!isOnScreen) return;
    if (answer.ok && answer.value !== undefined) {
      countSent();
      // Where it does nothing, the read that comes next shows the reply and follows it.
      followReply(answer.value);
    }
    readAgain();
  }

  function endDecision(commandId: string, notice?: string) {
    const commandNotices = without(screen.commandNotices, commandId);
    if (notice !== undefined) commandNotices[commandId] = notice;
    change({ decisions: without(screen.decisions, commandId), commandNotices });
  }

  /** Only for a read that was asked for after the answers to the decisions, and to an act. */
  function handleActsRead(messages: ChatMessage[]) {
    const actsNews = [...settleLostAct(messages), ...settleDecisions(messages)];
    const waiting = newWaitingCommands();
    const saved = isCovered ? '' : memorySaves.takeNews();
    const last = saved !== '' && waiting.length === 0 ? [wordsThatStand()] : waiting;
    const news = [...endWithSaves, saved, ...actsNews, ...last].filter((words) => words !== '');
    endWithSaves = [];
    showToLine();
    // One line holds all that a read shows, because a second one would replace the first unheard.
    if (news.length === 0) return;
    change({ announcement: joinSentences(news) });
    afterNews = { announcement: screen.announcement, words: waiting.join('') };
  }

  /** Ends what the read decides, and gives the words for the owner's own decisions it shows. */
  function settleDecisions(messages: ChatMessage[]): Set<string> {
    const commands = messages.flatMap((message) => message.commands);
    const isReplyRunning = messages.some(({ status }) => status === 'running');
    const stored = new Set<string>();
    for (const [commandId, { decision, answer }] of answeredDecisions) {
      sentDecisions.delete(commandId);
      const command = commands.find(({ id }) => id === commandId);
      const isDone = command !== undefined && isStored(command, decision);
      const pressedAlwaysAllow = decision === 'always-allow';
      if (command?.status === 'waiting') {
        const button = buttonOf(decision, command);
        endDecision(commandId, stillWaitsNotice(decision, { answer, button, isReplyRunning }));
        if (mayStillBeStored(answer)) {
          noteLost(commandId, decision);
          setLaterReads();
        }
        continue;
      }
      // This press has the last word over an earlier one whose answer was lost. Only a conflict of a
      // plain press may come from the lost one, which the read then shows.
      if (answer.ok || pressedAlwaysAllow) stopLookingFor(commandId);
      if (command && isAllowedOnce(command, decision)) {
        endDecision(commandId, NOT_ALWAYS_ALLOWED);
      } else if (isConflict(answer) && !(pressedAlwaysAllow && isDone)) {
        endDecision(commandId, ALREADY_DECIDED);
      } else {
        endDecision(commandId);
        const words = command && storedWords(command, decision);
        if (words) stored.add(words);
        // The list was read when the answer was lost, maybe before the server stored the decision.
        if (isDone && pressedAlwaysAllow && !answer.ok) latestOptions.current.onAlwaysAllowed?.();
      }
      // Only the list itself can tell whether the text got onto it.
      if (pressedAlwaysAllow && command && hidesTheList(command)) {
        latestOptions.current.onAlwaysAllowed?.();
      }
    }
    answeredDecisions.clear();

    // What was said of a command while it waited is no longer true. A decision still on its way ends
    // here too, because the read shows the command.
    for (const command of commands) {
      if (command.status === 'waiting') {
        nameButtonThatIsThere(command);
        continue;
      }
      const lost = lostDecisions.get(command.id);
      const words = lost && storedWords(command, lost.decision);
      if (words) stored.add(words);
      if (lost?.decision === 'always-allow' && isStored(command, lost.decision)) {
        latestOptions.current.onAlwaysAllowed?.();
      }
      if (lost?.decision === 'always-allow' && hidesTheList(command)) {
        latestOptions.current.onAlwaysAllowed?.();
      }
      stopLookingFor(command.id);
      const notice = screen.commandNotices[command.id];
      if (notice === ALREADY_DECIDED) continue;
      const keepsOneRunNotice =
        notice === NOT_ALWAYS_ALLOWED && command.canAlwaysAllow && !command.isAlwaysAllowed;
      // A later press that is still on its way gets words of its own.
      const lostPressRanOnce =
        lost && isAllowedOnce(command, lost.decision) && !sentDecisions.has(command.id);
      endDecision(
        command.id,
        keepsOneRunNotice || lostPressRanOnce ? NOT_ALWAYS_ALLOWED : undefined,
      );
    }
    return stored;
  }

  /** The chat can have read code since the notice was written, and Always allow is then gone. */
  function nameButtonThatIsThere(command: Command) {
    const { commandNotices } = screen;
    const isWrong = commandNotices[command.id] === notArrivedNotice('always-allow', 'always-allow');
    if (!isWrong || command.canAlwaysAllow) return;
    const notice = notArrivedNotice('always-allow', 'allow');
    change({ commandNotices: { ...commandNotices, [command.id]: notice } });
  }

  function noteLost(commandId: string, decision: Decision) {
    // Counted from now. The first read that still shows the command as waiting counts anew.
    const readTimes = LOOK_AGAIN_MILLISECONDS.map((wait) => Date.now() + wait);
    lostDecisions.set(commandId, { chatId, decision, readTimes });
  }

  /** Those that came due while the owner was away are made up for by the read on coming back. */
  function setLaterReads() {
    clearLaterReads();
    const ofThisChat = [...lostDecisions.values()].filter((lost) => lost.chatId === chatId);
    const waits = ofThisChat.flatMap(({ readTimes }) => readTimes.map((time) => time - Date.now()));
    laterReadTimers = waits.filter((wait) => wait > 0).map((wait) => setTimeout(readAgain, wait));
  }

  function clearLaterReads() {
    for (const timer of laterReadTimers) clearTimeout(timer);
  }

  function stopLookingFor(commandId: string) {
    if (!lostDecisions.delete(commandId)) return;
    if (isOnScreen) setLaterReads();
  }

  function newWaitingCommands(): string[] {
    // One the owner has just decided is announced only if it still waits after that.
    const waiting = waitingCommands(screen.messages).filter(({ id }) => !screen.decisions[id]);
    const hasNew = waiting.some(({ id }) => !announcedCommandIds.has(id));
    for (const { id } of waiting) announcedCommandIds.add(id);
    return hasNew ? [waitingAnnouncement(waiting.length)] : [];
  }

  function showDecisionsUnknown() {
    for (const [commandId, { answer }] of answeredDecisions) {
      // It arrived for sure, or a read before the answer showed the command as decided.
      if (answer.ok || isConflict(answer) || !screen.decisions[commandId]) continue;
      change({ commandNotices: { ...screen.commandNotices, [commandId]: DECISION_UNKNOWN } });
    }
  }

  /** An ended login stops every other look at the chat, but would leave a decision or act unknown. */
  function keepCheckingUnknowns() {
    if (answeredDecisions.size > 0 || screen.unknownAct) loadLater();
  }

  /** No event tells that a reply used an allowed command. */
  function mayUseCommand() {
    if (Object.values(screen.decisions).some((decision) => decision !== 'deny')) return true;
    return screen.messages.some(({ commands }) =>
      commands.some(({ status }) => status === 'allowed'),
    );
  }

  // Explanations of commands

  /** Without the commands just decided, because nobody waits for their explanations. */
  function showToLine() {
    const commands = screen.messages.flatMap((message) => message.commands);
    const undecided = commands.filter(({ id }) => !screen.decisions[id]);
    explanationLine.show(chatId, undecided);
  }

  function askExplanation(commandId: string) {
    if (!isOnScreen || shownCommand(commandId)?.status !== 'waiting') return;
    // Emptied, so that the same words are announced anew.
    change({ announcement: '' });
    explanationLine.askAgain(commandId);
  }

  /** The command may be of a chat that was left, and then only an ended login matters here. */
  function handleExplanation(commandId: string, answer: Answer<string>) {
    const command = shownCommand(commandId);
    if (answer.ok) change({ messages: explanationLine.withTexts(screen.messages) });
    // A read may have shown a decision, or the text itself, before this answer.
    if (command?.status === 'waiting' && !hasWords(command.explanation)) {
      const hasCome = answer.ok && hasWords(answer.value);
      announceExplanation(hasCome ? EXPLANATION_READY : NO_EXPLANATION);
    }
    if (answer.ok) return;
    if (answer.failure.kind === 'login-ended') latestOptions.current.onLoginEnded();
    if (command && isNotFound(answer.failure)) readAgain();
  }

  function announceExplanation(words: string) {
    change({ announcement: words });
    clearTimeout(explanationAnnouncedTimer);
    explanationAnnouncedTimer = setTimeout(
      endExplanationAnnouncement,
      EXPLANATION_ANNOUNCED_MILLISECONDS,
    );
  }

  /** The next card may get the same words, which are heard again only when they were gone. */
  function endExplanationAnnouncement() {
    clearTimeout(explanationAnnouncedTimer);
    const isOfExplanation = [EXPLANATION_READY, NO_EXPLANATION].includes(screen.announcement);
    if (isOfExplanation) change({ announcement: '' });
  }

  // Steps the owner opens

  function openStepExplanation(stepId: string) {
    if (isOnScreen && isStepShown(stepId)) stepExplanations.open(chatId, stepId);
  }

  function askStepExplanation(stepId: string) {
    if (isOnScreen && isStepShown(stepId)) stepExplanations.askAgain(chatId, stepId);
  }

  function isStepShown(stepId: string) {
    return screen.messages.some(({ toolCalls }) => toolCalls.some(({ id }) => id === stepId));
  }

  /** The step may be of a chat that was left, and then only an ended login matters here. */
  function handleStepExplanation(stepId: string, answer: Answer<string>) {
    if (answer.ok) return;
    if (answer.failure.kind === 'login-ended') latestOptions.current.onLoginEnded();
    if (isNotFound(answer.failure) && isStepShown(stepId)) readAgain();
  }

  /** Nothing of it is kept here: what was read belongs to the details that show it. */
  async function readStep(stepId: string): Promise<Answer<WholeToolCall>> {
    const answer = await api.readToolCall(stepId);
    if (!answer.ok && answer.failure.kind === 'login-ended') latestOptions.current.onLoginEnded();
    return answer;
  }

  // The text in the box

  function saveDraft(changed: Draft) {
    draft = changed;
    hasOwnText = false;
    draftClearedElsewhere = undefined;
    store(draftKey, draft);
  }

  function store(key: string, kept: Draft) {
    if (isEmptyDraft(kept)) drafts.clear(key);
    else drafts.write(key, kept);
  }

  function setText(text: string) {
    // The box is empty while its text stands in the chat, and the draft still holds that text.
    if (screen.phase === 'sending' || takeInIfGone()) return;
    // What is written in an emptied box is not what was put back there.
    const putBackFrom = holdsNothing(draft) ? undefined : putBackIds(draft)[0];
    saveDraft(asTried({ text, files: draft.files, chatId: draft.chatId, putBackFrom }));
    change({ text, notice: undefined });
  }

  /** A message tried before, unchanged or written again, is still the same one. */
  function asTried(written: Draft): Draft {
    const tried = triedMessages.get(messageKeyAsSent(written));
    // The one it was put back from has arrived, and would only give its old reply again.
    if (!tried || tried.sendId === written.putBackFrom) return written;
    return { ...written, sendId: tried.sendId, choice: tried.choice };
  }

  function noteTriedMessage(tried: TriedText) {
    triedMessages.set(messageKeyAsSent(tried), tried);
  }

  function noteTried() {
    for (const { text, sendId, choice, files } of [draft, ...(draft.parts ?? [])]) {
      if (sendId === undefined) continue;
      noteTriedMessage({ text, sendId, choice, files });
      // Another visit or tab may have tried it.
      mayMissChange = true;
    }
    // Another visit or tab made the new chat's chat for a text.
    if (draft.chatId !== undefined) mayMissChange = true;
    const triedInChatId = draftKey === NEW_CHAT ? draft.chatId : draftKey;
    if (triedInChatId === undefined) return;
    for (const tried of drafts.textsTriedIn(triedInChatId)) {
      const mayHaveArrivedWithFiles = tried.files !== undefined && tried.choice !== undefined;
      if (draftKey === NEW_CHAT || mayHaveArrivedWithFiles) noteTriedMessage(tried);
    }
  }

  /** From now on a message that arrived is no longer one that was only tried. */
  function takeArrived(sendIds: Set<string | null>, filesInChat?: SentFile[]): Arrived {
    const tried = [...triedMessages.values()].filter(({ sendId }) => sendIds.has(sendId));
    // The new chat's draft may hold words tried in this chat, and finds out only when it is opened.
    const isNewChatTiedHere = draftKey !== NEW_CHAT && drafts.read(NEW_CHAT).chatId === draftKey;
    for (const [key, { sendId }] of triedMessages) {
      if (!sendIds.has(sendId)) continue;
      triedMessages.delete(key);
      if (!isNewChatTiedHere) drafts.forgetTriedText(sendId);
    }
    return { sendIds, files: filesInChat ?? tried.flatMap(({ files = [] }) => files), tried };
  }

  /** For a message that was surely not stored: it goes with what is chosen at the next press. */
  function forgetChoice(sendId: string) {
    draft = withoutChoice(draft, sendId);
    const stored = drafts.read(draftKey);
    if (holdsMessage(stored, sendId)) drafts.write(draftKey, withoutChoice(stored, sendId));
    const madeChatId = drafts.madeChat(sendId);
    for (const [key, tried] of triedMessages) {
      if (tried.sendId !== sendId) continue;
      const refused = { ...tried, choice: undefined };
      triedMessages.set(key, refused);
      if (madeChatId !== undefined) drafts.keepMadeChat(madeChatId, refused);
    }
  }

  /** For a message that another tab had refused, while the try from here may have arrived. */
  function keepChoiceInMadeChat(sendId: string, choice: Choice) {
    const madeChatId = drafts.madeChat(sendId);
    if (madeChatId === undefined) return;
    const { text, files } = draft;
    drafts.keepMadeChat(madeChatId, { text, sendId, choice, files });
  }

  function followDraft() {
    letDraftGo();
    const letUploadsGo = uploads?.follow(draftKey, handleUploads);
    const letStoredDraftGo = drafts.follow(draftKey, {
      onChanged(before, now) {
        // What it says of a message on its way is read once the answer is there.
        if (screen.phase === 'sending') hasMissedDraftChange = true;
        else if (sameMessage(before, draft)) takeDraftOver(now);
        else hasOwnText = !sameMessage(drafts.read(draftKey), draft);
        uploads?.look(draftKey);
      },
      onAllCleared: () => saveDraft(draft),
    });
    letDraftGo = () => {
      letStoredDraftGo();
      letUploadsGo?.();
    };
  }

  function takeDraftOver(changed: Draft) {
    const draftBefore = draft;
    const isSent = isEmptyDraft(changed);
    if (draftKey === NEW_CHAT && !isSent && changed.chatId !== chatId) {
      cancelLoad();
      chatId = changed.chatId;
    }
    draft = changed.sendId ? changed : asTried(changed);
    hasOwnText = false;
    draftClearedElsewhere = isSent ? draftBefore : undefined;
    noteTried();
    // What was joined above the message that was not sent may have gone out of the box.
    const isSameMessage = draft.sendId !== undefined && draft.sendId === lastSendIdTried;
    const isNoticeTrue = sameMessage(draft, draftBefore) || isSameMessage;
    change({ text: draft.text, notice: isNoticeTrue ? screen.notice : undefined });
    forgetBytesOf(draftBefore);
    if (!isSent) return;
    // Another tab clears a draft when its message has arrived.
    mayMissChange = true;
    load();
  }

  function takeMissedChangeOver() {
    if (!hasMissedDraftChange) return;
    hasMissedDraftChange = false;
    const stored = drafts.read(draftKey);
    const isSame = sameMessage(stored, draft) && stored.chatId === draft.chatId;
    if (!isSame) takeDraftOver(stored);
  }

  /** The browser may tell late, or not at all, that another tab changed or sent the text. */
  function isChangedElsewhere(stored: Draft) {
    if (hasOwnText) return false;
    if (sameMessage(stored, draft)) {
      if (stored.sendId !== undefined && stored.sendId !== draft.sendId) return true;
      // Refused here, and tried once more there.
      return stored.choice !== undefined && !isSameChoice(stored.choice, draft.choice);
    }
    return !isEmptyDraft(stored) || !drafts.isStorageLost();
  }

  function forgetSentText(sendId: string) {
    forgetArrived(takeArrived(new Set([sendId])));
  }

  function forgetArrived(arrived: Arrived) {
    const draftBefore = draft;
    draft = leftOf(draft, arrived);
    forgetBytesOf(draftBefore);
    forgetStored(draftKey, arrived);
  }

  /** Of the files that went out of the box. */
  function forgetBytesOf(draftBefore: Draft) {
    const kept = new Set(draft.files?.map(({ id }) => id));
    for (const { id } of draftBefore.files ?? []) {
      if (!kept.has(id)) uploads?.forget(id);
    }
  }

  /** The words that a file leaves behind may have been tried alone before, and arrive late. */
  function leftOf(kept: Draft, arrived: Arrived) {
    const left = withoutSent(kept, arrived);
    if (left === kept || left.sendId !== undefined) return left;
    return asTried(left);
  }

  /** Another tab may have kept a newer text there, or joined its own with one that arrived. */
  function forgetStored(key: string, arrived: Arrived) {
    const stored = drafts.read(key);
    const left = leftOf(stored, arrived);
    if (left !== stored) store(key, left);
  }

  function moveDraftToMadeChat(madeChatId: string) {
    const stored = drafts.read(NEW_CHAT);
    const isAllMoved = sameMessage(stored, draft) || holdsNothing(stored);
    draftKey = madeChatId;
    followDraft();
    // The owner may have opened the made chat before, and left another text there.
    const kept = drafts.read(draftKey);
    if (holdsNothing(draft)) draft = kept;
    else if (holdsNothing(kept)) saveDraft({ ...draft, chatId: undefined });
    else saveDraft(joinDrafts(kept, draft));
    // Another tab may have written a newer message there. No file stands in two boxes.
    const left = isAllMoved ? { text: '' } : withoutFiles(stored, draft.files);
    if (holdsNothing(left)) drafts.clear(NEW_CHAT);
    else drafts.write(NEW_CHAT, left);
    noteTried();
    uploads?.moveNewTo(madeChatId);
  }

  /** A sendId, of a part too, leads to the chat made for it, so only words and files stay. */
  function untieNewChatFrom(goneChatId: string) {
    // A later stay or another tab may have kept another text there.
    const stored = drafts.read(NEW_CHAT);
    if (stored.chatId === goneChatId) {
      if (holdsNothing(stored)) drafts.clear(NEW_CHAT);
      else drafts.write(NEW_CHAT, untiedFromGoneChat(stored));
    }
    if (chatId !== goneChatId) return;
    // A read from before the chat went would lead the page to it.
    cancelLoad();
    triedMessages.clear();
    mayMissChange = false;
    draft = untiedFromGoneChat(draft);
    chatId = draft.chatId;
    noteTried();
    change({ text: draft.text });
    if (isOnScreen) latestOptions.current.onMadeChatGone?.(goneChatId);
  }

  /** What another tab tried in a chat of its own is still known as that message. */
  function untiedFromGoneChat(kept: Draft): Draft {
    const [otherChatId] = madeChatsOf(kept);
    return { ...withoutUnknownSends(kept), chatId: otherChatId };
  }

  function withoutUnknownSends(part: DraftPart): DraftPart {
    if (part.sendId !== undefined && drafts.madeChat(part.sendId) !== undefined) return part;
    const { text, files } = part;
    if (madeChatsOf(part).length === 0) return { text, files };
    return { text, files, parts: part.parts?.map(withoutUnknownSends) };
  }

  /** Two tabs at the new chat can each make one, and a joined text holds the messages of both. */
  function madeChatsOf({ sendId, parts = [] }: DraftPart): string[] {
    const madeChatId = sendId === undefined ? undefined : drafts.madeChat(sendId);
    const chatIdsOfParts = parts.flatMap(madeChatsOf);
    return madeChatId === undefined ? chatIdsOfParts : [madeChatId, ...chatIdsOfParts];
  }

  // The files in the box

  function addFiles(files: File[]): { added: number; notAdded: number } {
    if (!uploads || takeInIfGone()) return { added: 0, notAdded: files.length };
    const result = uploads.add(draftKey, files, MOST_FILES - screen.files.length);
    if (result.added > 0) change({ notice: undefined });
    return result;
  }

  function removeFile(key: string) {
    const row = screen.files.find((each) => each.key === key);
    if (!row) return;
    if (row.file) takeOutOfDrafts(row.file.id);
    else uploads?.remove(draftKey, key);
    change({ notice: undefined });
  }

  /** Out of the stored draft too, which may hold other words than the box. */
  function takeOutOfDrafts(fileId: string) {
    const stored = drafts.read(draftKey);
    const left = withoutFile(stored, fileId);
    if (left !== stored) store(draftKey, asTried(left));
    draft = asTried(withoutFile(draft, fileId));
    uploads?.forget(fileId);
    handleUploads();
  }

  function tryFileAgain(key: string) {
    uploads?.tryAgain(draftKey, key);
  }

  /**
   * The refusal is the same for a file that is gone and for one that another message holds, which
   * the server still gives. Nothing when an answer does not tell.
   */
  async function filesGoneFromServer(refused: SentFile[]): Promise<SentFile[] | undefined> {
    const gone: SentFile[] = [];
    for (const file of refused) {
      const answer = await api.readFile(file.id);
      if (answer.ok) continue;
      if (answer.failure.kind === 'login-ended' && isOnScreen) latestOptions.current.onLoginEnded();
      if (!isFileGone(answer.failure)) return undefined;
      gone.push(file);
    }
    return gone;
  }

  /**
   * Uploads anew what is gone of the refused files. Gives the notice that tells it, or that all are
   * held elsewhere. Nothing when the message no longer stands in the box with these files: a
   * message of this chat holds one, or another tab has uploaded them.
   */
  function answerRefusedFiles(
    sendId: string,
    refused: SentFile[],
    gone: SentFile[],
  ): Notice | undefined {
    const parts = [draft, ...(draft.parts ?? [])];
    const inBox = parts.find((part) => part.sendId === sendId)?.files ?? [];
    const isInBox = ({ id }: SentFile) => inBox.some((file) => file.id === id);
    if (!uploads || !refused.some(isInBox)) return undefined;
    if (gone.length === 0) return { text: FILES_HELD_ELSEWHERE };
    const again = gone.filter(isInBox);
    if (again.length === 0) return undefined;
    uploads.addAgain(draftKey, again, true);
    upAgain = { notice: { text: FILES_UP_AGAIN }, keys: again.map(({ id }) => fileKeyOf(id)) };
    return upAgain.notice;
  }

  function tellWhyNotSent() {
    const text = whyFilesWait(screen.files);
    if (text === undefined) return;
    filesWaitNotice = { text, tone: 'plain' };
    change({ notice: filesWaitNotice });
  }

  /**
   * Puts the message whose reply failed in the empty box, as a new one whose files go up again. With
   * something in the box it only tells. Answers whether the message is in the box.
   */
  function editAgain(): boolean {
    const message = takeInIfGone() ? undefined : messageToEditAgain(screen);
    if (!message) return false;
    takeUnheardDraftOver();
    if (!isBoxEmpty()) {
      change({ notice: BOX_NOT_EMPTY });
      return false;
    }
    settleInNewChat(message);
    // Another tab may have brought the first try to mind again after this one saw it arrive.
    takeArrived(new Set([message.key]));
    const { text, key: putBackFrom } = message;
    saveDraft(asTried({ text, chatId: draft.chatId, putBackFrom }));
    // A sent file belongs to its message for good.
    uploads?.addAgain(draftKey, message.files, false);
    change({ text: draft.text, notice: undefined, announcement: IN_BOX_AGAIN });
    return true;
  }

  /** What another tab put in the box, when the browser did not tell yet. */
  function takeUnheardDraftOver() {
    uploads?.look(draftKey);
    const stored = drafts.read(draftKey);
    if (isBoxEmpty() && hasSomethingToSend(stored)) takeDraftOver(stored);
  }

  function isBoxEmpty() {
    return screen.text.trim() === '' && screen.files.length === 0;
  }

  /**
   * The new chat may still hold a message that arrived here. Left there, the first try would take the
   * same words out of this box after a reload.
   */
  function settleInNewChat({ key, text, files }: ShownMessage) {
    if (drafts.read(NEW_CHAT).chatId !== draftKey) return;
    const tried = { text, sendId: key, files };
    forgetStored(NEW_CHAT, { sendIds: new Set([key]), files, tried: [tried] });
    drafts.forgetTriedText(key);
  }

  /**
   * The uploads write into the stored draft only. The one here may hold other words, or a message on
   * its way, so each file that got there or was removed changes it by itself.
   */
  function handleUploads() {
    if (!uploads) return;
    const stored = drafts.read(draftKey);
    const keysLeft = uploadRows().map(({ key }) => key);
    for (const key of keysNotThere) {
      if (!keysLeft.includes(key)) settleFile(key, stored);
    }
    if (screen.phase !== 'sending' && isChangedElsewhere(stored)) takeDraftOver(stored);
    else change({});
  }

  function settleFile(key: string, stored: Draft) {
    const landed = stored.files?.find(({ id }) => uploads?.keyOf(id) === key);
    const replaced = draft.files?.find(({ id }) => fileKeys.get(id) === key);
    if (landed && replaced) {
      draft = withFileAgain(draft, replaced.id, landed);
      noteTried();
    } else if (landed) {
      draft = withFile(draft, landed);
    } else if (replaced) {
      draft = asTried(withoutFile(draft, replaced.id));
    }
  }

  // Sending

  /** `given` is what is chosen now. A message that may have arrived keeps what it was tried with. */
  async function send(given: Choice) {
    if (takeInIfGone() || !canSend(screen)) return;
    const stored = drafts.read(draftKey);
    if (isChangedElsewhere(stored)) {
      takeDraftOver(stored);
      // Taking over a draft that was sent loads by itself, when the chat is known.
      if (isEmptyDraft(stored)) {
        if (chatId === undefined) change({ notice: { text: GONE_ELSEWHERE } });
        return;
      }
      mayMissChange = true;
      load();
      return;
    }
    cancelLoad();
    const { files } = draft;
    const text = wordsToSend(draft);
    const sendId = draft.sendId ?? latestOptions.current.newSendId();
    const choice = draft.choice ?? given;
    // A choice that was kept tells of an earlier try, which may have arrived.
    const isFirstTry = draft.choice === undefined;
    lastSendIdTried = sendId;
    lastChoiceTried = choice;
    sendNumber += 1;
    const thisSend = sendNumber;
    // The server knows a repeated message only within its chat.
    if (draftKey === NEW_CHAT) {
      chatId = drafts.madeChat(sendId) ?? chatId;
      draft = { ...draft, chatId };
    }
    // Kept before the request leaves, so that a try after a reload is known as the same message.
    saveDraft({ ...draft, sendId, choice, notSentUntold: undefined });
    // A file that gets there meanwhile changes the draft, and is of the next message.
    const sentDraft = draft;
    noteTriedMessage({ text, sendId, choice, files });
    showSent({ text, sendId, choice, files }, choice);
    if (chatId === undefined) {
      const made = await api.createChat();
      if (!made.ok) {
        if (isSurelyNotSent(made.failure, isFirstTry)) forgetChoice(sendId);
        handleNotSent(made.failure, sendId);
        return;
      }
      // The same message may have been tried in another tab meanwhile, which made its chat first.
      chatId = drafts.madeChat(sendId) ?? made.value;
      const stored = drafts.read(draftKey);
      draft = { ...draft, chatId };
      // Another tab may have written a newer message there, and a file may have got there.
      if (sameMessage(stored, draft)) saveDraft(draft);
      // What it holds beside this message may be on its way to the chat it names. The chat of each
      // part is known from `drafts.madeChat`.
      else if (holdsMessage(stored, sendId)) {
        drafts.write(draftKey, { ...stored, chatId: stored.chatId ?? chatId });
      }
    }
    // Read before the chat of this message is noted below.
    const otherChatIds = new Set(madeChatsOf(sentDraft).filter((id) => id !== chatId));
    // Once a file is removed, only this tells later that the words may have arrived with it.
    if (draftKey === NEW_CHAT || files) {
      drafts.keepMadeChat(chatId, { text, sendId, choice, files });
    }
    // The server knows a joined text by its own sendId only, and would store that part twice.
    // Words tried with other files may have arrived with those, and would be stored twice too. One
    // without a choice was refused.
    const triedWithOtherFiles = [...triedMessages.values()].filter(
      (tried) => tried.choice && withoutWordsOf(sentDraft, tried, new Set()) !== sentDraft,
    );
    if (sentDraft.parts || triedWithOtherFiles.length > 0) {
      const read = await api.readChat(chatId);
      if (isSendOver(thisSend)) return;
      if (!read.ok) {
        if (isFirstTry) forgetChoice(sendId);
        handleNotSent(read.failure, sendId, chatId);
        return;
      }
      const sendIdsRead = sendIdsOf(read.value);
      if (triedWithOtherFiles.some((tried) => sendIdsRead.has(tried.sendId))) {
        // At once, because the owner may be at another chat, where no load follows.
        forgetArrived(takeArrived(sendIdsRead));
        tellMessageArrived();
        await handleConflict(chatId, { text: PART_ARRIVED }, sendId, thisSend);
        // Also when the reply to it runs.
        const isBoxEmpty = screen.text === '' && screen.files.length === 0;
        const notice = { text: isBoxEmpty ? ALL_ARRIVED : PART_ARRIVED };
        if (isOnScreen && !isSendOver(thisSend)) change({ notice });
        return;
      }
      if (withoutArrived(sentDraft, sendIdsRead) !== sentDraft) {
        await handleConflict(chatId, { text: PART_ARRIVED }, sendId, thisSend);
        return;
      }
    }
    for (const otherChatId of otherChatIds) {
      const read = await api.readChat(otherChatId);
      if (isSendOver(thisSend)) return;
      if (!read.ok) {
        if (isChatGone(read.failure)) continue;
        if (isFirstTry) forgetChoice(sendId);
        handleNotSent(read.failure, sendId, chatId);
        return;
      }
      const sendIdsRead = sendIdsOf(read.value);
      if (withoutArrived(sentDraft, sendIdsRead) === sentDraft) continue;
      forgetArrived(takeArrived(sendIdsRead));
      tellMessageArrived();
      await handleConflict(chatId, { text: PART_ARRIVED }, sendId, thisSend);
      return;
    }
    const answer = await api.sendMessage(chatId, text, sendId, choice, files ?? []);
    if (isSendOver(thisSend)) return;
    if (answer.ok) {
      handleAccepted(chatId, sendId, answer.value, choice);
      return;
    }
    const { failure } = answer;
    if (isSurelyNotSent(failure, isFirstTry)) forgetChoice(sendId);
    if (mayHaveArrived(failure)) latestOptions.current.onChoiceSpent?.(draftKey, choice);
    const hasConflict = failure.kind === 'refused' && failure.status === 409;
    const areFilesRefused = hasConflict && failure.sentence === FILES_NOT_FREE;
    // Files go up again also when the owner has left the chat meanwhile.
    if (hasConflict && (isOnScreen || areFilesRefused)) {
      const notice = refusalNotice(failure.sentence);
      const refused = areFilesRefused ? files : undefined;
      const hasArrived = await handleConflict(chatId, notice, sendId, thisSend, refused);
      if (hasArrived) latestOptions.current.onChoiceSpent?.(chatId, choice);
      return;
    }
    handleNotSent(failure, sendId, chatId);
  }

  /** During any request of a send its chat can turn out gone, or be deleted here. */
  function isSendOver(thisSend: number) {
    return takeInIfGone() || droppedSends.has(thisSend);
  }

  /** The message stands in the chat from the press. The draft keeps it until the server has it. */
  function showSent({ text, sendId, files = [] }: TriedText, choice: Choice) {
    clearTimeout(takenBackTimer);
    const sent: ShownMessage = {
      ...startedReply(sendId, sendId),
      role: 'user',
      text,
      status: null,
      files: inOrderOfIds(files),
    };
    const reply = startedReply(replyKey(sendId), replyKey(sendId));
    change({
      phase: 'sending',
      notice: undefined,
      text: '',
      messages: [...screen.messages, sent, reply],
      takenBack: [],
      arrivingKeys: [sent.key, reply.key],
      replyChoice: choice,
    });
    countSent();
  }

  /** The message was not sent: it leaves the chat, and its words and files are in the box again. */
  function takeBack(sendId: string) {
    const isOfSend = ({ key }: ShownMessage) => key === sendId || key === replyKey(sendId);
    const takenBack = isOnScreen ? screen.messages.filter(isOfSend) : [];
    putBackInBox(sendId);
    change({
      phase: 'idle',
      text: draft.text,
      messages: screen.messages.filter((message) => !isOfSend(message)),
      takenBack,
      arrivingKeys: [],
    });
    if (takenBack.length === 0) return;
    takenBackTimer = setTimeout(() => change({ takenBack: [] }), TAKEN_BACK_MILLISECONDS);
  }

  /** Another tab may have changed the draft meanwhile, also when the browser did not tell. */
  function putBackInBox(sendId: string) {
    const stored = drafts.read(draftKey);
    // Another tab has seen the message in the chat, and put it back since.
    if (putBackIds(stored).includes(sendId)) {
      takeDraftOver(stored);
      return;
    }
    if (sameMessage(stored, draft)) {
      if (stored.chatId !== draft.chatId) takeDraftOver(stored);
      else if (draft.choice && !stored.choice) {
        saveDraft(draft);
        keepChoiceInMadeChat(sendId, draft.choice);
      }
      return;
    }
    if (holdsNothing(stored)) {
      // Another tab clears a draft when its message has arrived, and this may be the same one.
      mayMissChange = true;
      saveDraft(draft);
      keepTriesAgain();
      return;
    }
    // The files of the message may have gone up again in another tab. It then stands there already,
    // under the same sendId and with other file ids.
    const isThereAlready = holdsMessage(stored, sendId);
    const notThere = isThereAlready ? withoutArrived(draft, new Set([sendId])) : draft;
    const joined = joinDrafts(stored, notThere);
    // Another tab may have put the same message back already.
    if (sameMessage(joined, stored)) {
      const { choice } = draft;
      if (choice) keepChoiceInMadeChat(sendId, choice);
      takeDraftOver({ ...withChoice(joined, sendId, choice), chatId: stored.chatId });
      saveDraft(draft);
      return;
    }
    chatId ??= stored.chatId;
    saveDraft({ ...joined, chatId: draft.chatId ?? stored.chatId });
    noteTried();
  }

  /** The owner is at another chat. The draft tells it when this one is opened again. */
  function noteNotSentUntold(sendId: string) {
    const stored = drafts.read(draftKey);
    // Another tab has seen the message in the chat, and put it back since.
    if (holdsNothing(stored) || putBackIds(stored).includes(sendId)) return;
    drafts.write(draftKey, { ...stored, notSentUntold: true });
  }

  /** Another tab that found a message in the chat has forgotten its try for this tab too. */
  function keepTriesAgain() {
    if (chatId === undefined) return;
    for (const tried of triedMessages.values()) {
      if (!tried.files || !tried.choice) continue;
      // The chat of this visit may have become that of another tab's message since.
      drafts.keepMadeChat(drafts.madeChat(tried.sendId) ?? chatId, tried);
    }
  }

  /** A new chat on screen tells it by its address instead. */
  function tellMessageArrived() {
    if (draftKey === NEW_CHAT && isOnScreen) return;
    latestOptions.current.onChatListChanged?.();
  }

  function handleAccepted(sentTo: string, sendId: string, replyId: string, choice: Choice) {
    forgetSentText(sendId);
    tellMessageArrived();
    const isNewChat = draftKey === NEW_CHAT;
    if (isNewChat) latestOptions.current.onNewChatMade?.(sentTo);
    latestOptions.current.onChoiceSpent?.(sentTo, choice);
    if (!isOnScreen) {
      change({ phase: 'idle' });
      return;
    }
    if (isNewChat) moveDraftToMadeChat(sentTo);
    else takeMissedChangeOver();
    change({
      state: 'loaded',
      messages: screen.messages.map((message) =>
        message.key === replyKey(sendId) ? { ...message, id: replyId } : message,
      ),
      text: draft.text,
    });
    follow(replyId, 0);
    // Another message that was tried may have arrived after a look that found nothing.
    if (triedMessages.size > 0) mayMissChange = true;
    if (mayMissChange) load();
    // Last, because the page answers it by changing the chat's address.
    if (isNewChat) latestOptions.current.onChatCreated(sentTo);
  }

  /** `sentTo` is missing when no chat could be made for the message. */
  function handleNotSent(failure: Failure, sendId: string, sentTo?: string) {
    takeBack(sendId);
    if (sentTo !== undefined && isChatGone(failure)) handleChatGone(sentTo);
    if (isGone(screen)) return;
    if (!isOnScreen) {
      noteNotSentUntold(sendId);
      return;
    }
    if (failure.kind === 'login-ended') {
      giveUpCommandRead();
      keepCheckingUnknowns();
      latestOptions.current.onLoginEnded();
      return;
    }
    if (failure.kind === 'no-connection') {
      change({ notice: { text: NO_CONNECTION } });
      // The message may have arrived and only its answer was lost.
      mayMissChange = chatId !== undefined;
      load();
      return;
    }
    change({ notice: refusalNotice(failure.sentence) });
    if (mayHaveArrived(failure) && chatId !== undefined) mayMissChange = true;
    // Sending also ended the look for a message tried before.
    if (mayMissChange) load();
  }

  /**
   * Only the loaded chat tells whether a running reply is the cause, and whether files the server
   * refused may go up again. Answers whether the message had arrived after all.
   */
  async function handleConflict(
    sentTo: string,
    notice: Notice,
    sendId: string,
    thisSend: number,
    refusedFiles?: SentFile[],
  ) {
    const thisLoad = loadNumber;
    const answer = await api.readChat(sentTo);
    if (isSendOver(thisSend)) return false;
    if (!answer.ok && isChatGone(answer.failure)) {
      handleNotSent(answer.failure, sendId, sentTo);
      return false;
    }
    const hasArrived = answer.ok && hasMessage(answer.value, sendId);
    const refused = answer.ok && !hasArrived ? refusedFiles : undefined;
    const gone = refused && (await filesGoneFromServer(refused));
    if (isSendOver(thisSend)) return false;
    if (hasArrived) {
      forgetSentText(sendId);
      change({ phase: 'idle', text: '' });
      tellMessageArrived();
    } else {
      takeBack(sendId);
      if (!isOnScreen) noteNotSentUntold(sendId);
    }
    if (!isOnScreen) {
      if (hasArrived && draftKey === NEW_CHAT) latestOptions.current.onNewChatMade?.(sentTo);
      if (answer.ok && refused && gone) {
        // No load follows here that would take out the files another message holds.
        const filesInChat = answer.value.flatMap(({ files }) => files);
        forgetArrived(takeArrived(sendIdsOf(answer.value), filesInChat));
        answerRefusedFiles(sendId, refused, gone);
      }
      return hasArrived;
    }
    // The owner left or the page was hidden meanwhile, or files were asked for after it, which can
    // take long. So the answer may be old.
    const isOutdated = thisLoad !== loadNumber || refused !== undefined;
    if (hasArrived) takeMissedChangeOver();
    if (answer.ok) {
      showLoaded(sentTo, answer.value);
      if (isOutdated) readAgain();
      else handleActsRead(answer.value);
    } else {
      handleNotLoaded(answer.failure);
    }
    if (hasArrived || holdsNothing(draft)) return hasArrived;
    if (refused && gone) {
      const filesNotice = answerRefusedFiles(sendId, refused, gone);
      if (filesNotice) {
        change({ notice: filesNotice });
        return false;
      }
    }
    const isReplyRunning = runningReplyId !== undefined;
    change({ notice: isReplyRunning ? { text: REPLY_RUNNING } : notice });
    return false;
  }

  return {
    chatKey,
    read: () => screen,
    subscribe,
    start,
    leave,
    isFor,
    isSending: () => screen.phase === 'sending',
    setText,
    addFiles,
    removeFile,
    tryFileAgain,
    tellWhyNotSent,
    editAgain,
    send,
    stop,
    refuseAct,
    clear: () => askFor('clear'),
    compact: () => askFor('compact'),
    followReply,
    retryLoad,
    readAgain,
    dropDeletedChat,
    retryCommandRead,
    decide,
    askExplanation,
    openStepExplanation,
    askStepExplanation,
    readStep,
    readToldSaves,
    undoSave,
    setPinned,
    setCovered,
  };
}

/** Each stay at the new chat has a key of its own, so that its message list starts anew. */
function nextNewChatKey() {
  newChatStays += 1;
  return `new-${newChatStays}`;
}

function isEmptyDraft(draft: Draft) {
  return holdsNothing(draft) && draft.chatId === undefined;
}

function holdsNothing({ text, files = [] }: DraftPart) {
  return text === '' && files.length === 0;
}

function hasSomethingToSend({ text, files }: DraftPart) {
  return !holdsNothing({ text: text.trim(), files });
}

function rowOfFileThere(key: string, file: SentFile, drawing?: HTMLCanvasElement): ChosenFile {
  return { key, name: file.name, state: 'there', canTryAgain: false, isNews: false, file, drawing };
}

function statesOf(files: ChosenFile[]) {
  return files.map(({ key, state }) => `${key} ${state}`).join('\n');
}

/** Why a message cannot go with these files, or nothing when it can. A failed one goes first. */
function whyFilesWait(files: ChosenFile[]): string | undefined {
  const failed = files.filter(({ state }) => state === 'failed').length;
  if (failed === 1) return 'Not sent: 1 file did not get there. Its row says why.';
  if (failed > 1) return `Not sent: ${failed} files did not get there. Their rows say why.`;
  const onTheirWay = files.filter(({ state }) => state !== 'there').length;
  if (onTheirWay === 1) return 'Not sent: 1 file is still on its way.';
  if (onTheirWay > 1) return `Not sent: ${onTheirWay} files are still on their way.`;
  const tooMany = files.length - MOST_FILES;
  if (tooMany <= 0) return undefined;
  return `Not sent: a message takes ${MOST_FILES} files, and here are ${files.length}. Remove ${tooMany}.`;
}

/** Blanks beside files are no words, and would show as an empty line under them. */
function wordsToSend({ text, files = [] }: DraftPart) {
  return files.length > 0 && text.trim() === '' ? '' : text;
}

/** Files with blanks and files alone go as the same message. */
function messageKeyAsSent(part: DraftPart) {
  return messageKey({ text: wordsToSend(part), files: part.files });
}

/** As the server gives them back. An id can be longer than a number holds exactly. */
function inOrderOfIds(files: SentFile[]) {
  return files.toSorted((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
}

function isGone({ state }: Screen) {
  return state === 'missing' || state === 'deleted';
}

function canSend(screen: Screen) {
  const { state, phase, text, files, unknownAct } = screen;
  if (state !== 'new' && state !== 'loaded') return false;
  // A message sent now would be told what the chat held, or not, by chance.
  if (unknownAct) return false;
  if (whyFilesWait(files) !== undefined || charactersTooMany(text) > 0) return false;
  return phase === 'idle' && (text.trim() !== '' || files.length > 0);
}

/** The last one of the chat, when its reply failed or was cut off and nothing runs. */
function messageToEditAgain({ phase, unknownAct, messages }: Screen): ShownMessage | undefined {
  // An act that is not known to be done may be a compaction that runs.
  if (phase !== 'idle' || unknownAct) return undefined;
  const [message, reply] = messages.slice(-2);
  const hasFailed = reply?.status === 'failed' || reply?.status === 'interrupted';
  return hasFailed && message?.role === 'user' ? message : undefined;
}

function noticeToShow(screen: Screen): Notice | undefined {
  // It answers a press, and goes with the next change of the box.
  if (screen.notice === BOX_NOT_EMPTY) return BOX_NOT_EMPTY;
  return tooLongNotice(screen.text) ?? unknownActNotice(screen) ?? screen.notice;
}

// The server counts characters, of which an emoji is one with a length of two.
function charactersTooMany(text: string) {
  if (text.length <= LONGEST_TEXT) return 0;
  return Math.max(0, [...text].length - LONGEST_TEXT);
}

function tooLongNotice(text: string): Notice | undefined {
  const tooMany = charactersTooMany(text);
  if (tooMany === 0) return undefined;
  return {
    text: `Too long by ${tooMany.toLocaleString('en-US')} characters. Shorten it to send.`,
  };
}

function refusalNotice(sentence: string): Notice {
  return { text: `Not sent. ${sentence}. Your message is still here.` };
}

function commandText(name: ActName) {
  return `/${name}`;
}

function refusedActNotice(name: ActName, sentence: string): Notice {
  return { text: `${ACT_WORDS[name].notDone}. ${sentence}.` };
}

function unknownActNotice({ unknownAct }: Screen): Notice | undefined {
  return unknownAct && ACT_WORDS[unknownAct].unknown;
}

/** For an act that a read did not show. With other words in the box Send would send those. */
function lostActNotice({ name, failure }: LostAct, isNameInBox: boolean): Notice {
  const hasSentence = failure.kind === 'refused' && failure.status >= 500;
  const { text } = hasSentence
    ? refusedActNotice(name, failure.sentence)
    : { text: `${ACT_WORDS[name].notDone}: no connection to the server.` };
  return { text: isNameInBox ? `${text} Press Send to try again.` : text };
}

/** Only a status from 400 to 499 refuses. A gateway's failure may hide an act that was done. */
function mayActBeDone(failure: Failure) {
  if (failure.kind !== 'refused') return failure.kind === 'no-connection';
  return failure.status < 400 || failure.status >= 500;
}

/** The marker of the clear or the reply of the compaction, among the messages since the press. */
function messageOfAct(act: LostAct, messages: ChatMessage[]) {
  const lastKnown = messages.findIndex(({ id }) => id === act.lastMessageId);
  // The reply to a command allowed since, here or on another device, answers no message either. A
  // command of a later message did not wait yet at the press.
  const hasAllowed = messages.some(({ commands }, at) => {
    const wasAllowed = (command: Command) =>
      isAllowed(command) && (at > lastKnown || act.waitingCommandIds.includes(command.id));
    return commands.some(wasAllowed);
  });
  return messages.find((message, at) => {
    if (at <= lastKnown) return false;
    if (act.name === 'clear') return message.role === 'clear';
    if (hasAllowed && !hasCompacted(message)) return false;
    return isCompactionReply(message, messages[at - 1]);
  });
}

/** It answers no message, and once it has ended it holds nothing but its step. */
function isCompactionReply(message: ChatMessage, previous: ChatMessage | undefined) {
  if (message.role !== 'assistant' || previous?.role === 'user') return false;
  if (message.status === 'running' || hasCompacted(message)) return true;
  // One that was stopped or failed has nothing to show.
  return message.status !== 'done' && message.text === '' && message.toolCalls.length === 0;
}

/** The server ends a compaction as done only with its step, and one never has a text. */
function hasCompacted({ text, toolCalls }: Pick<ShownMessage, 'text' | 'toolCalls'>) {
  return text === '' && toolCalls.length > 0 && toolCalls.every(isCompaction);
}

/** The message is the draft itself, or one of its parts. */
function holdsMessage(draft: Draft, sendId: string) {
  return withoutArrived(draft, new Set([sendId])) !== draft;
}

/**
 * A file belongs to one message for good. Words that were changed after the try would be refused
 * with it each time, so it goes from them too.
 */
function withoutSent(draft: Draft, { sendIds, files, tried }: Arrived) {
  let left = withoutFiles(withoutArrived(draft, sendIds), files);
  for (const message of tried) left = withoutWordsOf(left, message, sendIds);
  return left;
}

function withoutFiles(draft: Draft, files: SentFile[] = []) {
  let left = draft;
  for (const { id } of files) left = withoutFile(left, id);
  return left;
}

/**
 * Takes out the words of a message that was tried with other files: one of them was removed since,
 * or another added. Words put back from that message, or from one below it in the chat, stay. The
 * draft itself comes back when it holds no such words.
 */
function withoutWordsOf(draft: Draft, tried: TriedText, inChat: Arrived['sendIds']): Draft {
  if (draft.sendId === tried.sendId) return draft;
  // A part of files alone gives the whole draft the same words as the part that was put back.
  const isPutBack = isPutBackSince(draft, tried.sendId, inChat);
  if (!isPutBack && isTriedWithOtherFiles(draft, tried)) return withoutWords(draft);
  const parts = draft.parts ?? [];
  const left = parts.map((part) => withoutWordsOf(part, tried, inChat));
  if (left.every((part, index) => part === parts[index])) return draft;

  let joined: Draft = { text: '' };
  for (const part of left) joined = joinDrafts(joined, part);
  return holdsNothing(joined) ? joined : { ...joined, chatId: draft.chatId };
}

/**
 * What was put back twice names the second message only. The first one stands above that in the
 * chat, and a tab may find it only now.
 */
function isPutBackSince(draft: Draft, sendId: string, inChat: Arrived['sendIds']) {
  const order = [...inChat];
  return putBackIds(draft).some(
    (putBackFrom) => putBackFrom === sendId || order.indexOf(sendId) < order.indexOf(putBackFrom),
  );
}

/** The messages in the chat that the draft or its parts were put back from. */
function putBackIds({ putBackFrom, parts = [] }: DraftPart): string[] {
  const inParts = parts.flatMap(putBackIds);
  return putBackFrom === undefined ? inParts : [putBackFrom, ...inParts];
}

function withoutWords({ files = [], chatId }: Draft): Draft {
  return files.length > 0 ? { text: '', files, chatId } : { text: '' };
}

/** Files alone have no words in common, so one of the files has to be the same. */
function isTriedWithOtherFiles(part: DraftPart, tried: TriedText) {
  if (wordsToSend(part) !== tried.text) return false;
  if (messageKeyAsSent(part) === messageKeyAsSent(tried)) return false;
  if (tried.text !== '') return true;
  const triedIds = tried.files?.map(({ id }) => id) ?? [];
  return part.files?.some(({ id }) => triedIds.includes(id)) ?? false;
}

/** A part that another tab had refused gets the choice of the try from here. */
function withChoice(part: DraftPart, sendId: string, choice: Choice | undefined): DraftPart {
  if (part.sendId === sendId) return { ...part, choice: part.choice ?? choice };
  if (!part.parts) return part;
  return { ...part, parts: part.parts.map((inner) => withChoice(inner, sendId, choice)) };
}

function sendIdsOf(messages: ChatMessage[]) {
  return new Set(messages.map(({ sendId }) => sendId));
}

function hasMessage(messages: ChatMessage[], sendId: string | undefined) {
  return messages.some((message) => message.sendId === sendId);
}

/** Also a decided one can change: whether it runs without asking is the owner's to take back. */
function hasCommand(messages: ShownMessage[]) {
  return messages.some(({ commands }) => commands.length > 0);
}

/** The owner reads what a command does before allowing it, and one reply runs at a time. */
function canAllow(command: Command, { phase, decisions }: Screen) {
  if (!hasWords(command.explanation) || cardKind(command) !== 'waiting') return false;
  return phase === 'idle' && Object.keys(decisions).length === 0;
}

/**
 * A conflict may come from a decision stored before. A gateway's failure, or a success with an
 * answer that cannot be read, may hide one that was stored.
 */
function isSurelyNotStored(failure: Failure) {
  if (failure.kind !== 'refused') return failure.kind === 'login-ended';
  return failure.status >= 400 && failure.status < 500 && failure.status !== 409;
}

/** A gateway or the page can give up on a request that the server still carries out. */
function mayStillBeStored(answer: DecisionAnswer) {
  if (answer.ok) return false;
  const { failure } = answer;
  return failure.kind === 'no-connection' || (failure.kind === 'refused' && failure.status >= 500);
}

/**
 * A 404 or a status from 500 may be a gateway's, behind which the message arrived. The server looks
 * for an earlier try before it refuses with 402 or 409. Any other refusal, as an ended login, comes
 * before that look and tells only of this try.
 */
function isSurelyNotSent(failure: Failure, isFirstTry: boolean) {
  if (failure.kind === 'login-ended') return isFirstTry;
  if (failure.kind === 'no-connection' || failure.status === 404) return false;
  if (failure.status === 402 || failure.status === 409) return true;
  return isFirstTry && failure.status >= 400 && failure.status < 500;
}

/**
 * A gateway may have lost the server's answer to a message that arrived: behind a 404, a status from
 * 500, or a success that cannot be read.
 */
function mayHaveArrived(failure: Failure) {
  if (isChatGone(failure)) return false;
  if (failure.kind !== 'refused') return failure.kind === 'no-connection';
  return failure.status < 400 || failure.status === 404 || failure.status >= 500;
}

/** A 404 with any other sentence comes from something in front of the server and proves nothing. */
function isFileGone(failure: Failure) {
  return isNotFound(failure) && failure.kind === 'refused' && failure.sentence === NO_SUCH_FILE;
}

function isNotFound(failure: Failure) {
  return failure.kind === 'refused' && failure.status === 404;
}

function isConflict(answer: DecisionAnswer) {
  return !answer.ok && answer.failure.kind === 'refused' && answer.failure.status === 409;
}

function isStored(command: Command, decision: Decision) {
  if (decision === 'deny') return command.status === 'denied';
  if (decision === 'always-allow') return isAllowed(command) && command.isAlwaysAllowed;
  return isAllowed(command);
}

/** The words for a decision that the command shows. Undefined when it shows another one. */
function storedWords(command: Command, decision: Decision): string | undefined {
  if (isStored(command, decision)) return DECISION_WORDS[decision].stored;
  // That it was allowed is known, and only the list tells whether its text got onto it.
  if (decision === 'always-allow' && hidesTheList(command)) return DECISION_WORDS.allow.stored;
  return undefined;
}

function isAllowed({ status }: Command) {
  return status === 'allowed' || status === 'used';
}

/** Less than was asked: another tab allowed it for one run, or took its text off the list. */
function isAllowedOnce(command: Command, decision: Decision) {
  if (decision !== 'always-allow' || hidesTheList(command)) return false;
  return isAllowed(command) && !command.isAlwaysAllowed;
}

/**
 * A command that can never be always allowed, as each one of a chat that read code, comes with
 * `isAlwaysAllowed` false also when its text is on the list.
 */
function hidesTheList(command: Command) {
  return isAllowed(command) && !command.canAlwaysAllow;
}

/** The decision whose button the waiting command has. */
function buttonOf(decision: Decision, command: Command): Decision {
  return decision === 'always-allow' && !command.canAlwaysAllow ? 'allow' : decision;
}

function notArrivedNotice(decision: Decision, button: Decision) {
  const { refused } = DECISION_WORDS[decision];
  return `${refused}: your decision did not arrive. Press ${DECISION_WORDS[button].button} to try again.`;
}

/** An ended login has a notice of its own, on the ledge. */
function stillWaitsNotice(
  decision: Decision,
  read: { answer: DecisionAnswer; button: Decision; isReplyRunning: boolean },
) {
  const { answer, button, isReplyRunning } = read;
  const { refused } = DECISION_WORDS[decision];
  if (answer.ok || answer.failure.kind === 'no-connection') {
    return notArrivedNotice(decision, button);
  }
  if (answer.failure.kind === 'login-ended') return undefined;
  const sentence = isConflict(answer) && isReplyRunning ? CHAT_BUSY : answer.failure.sentence;
  return `${refused}. ${sentence}. The command still waits.`;
}

function waitingAnnouncement(count: number) {
  if (count === 1) return 'A command waits for your decision';
  return `${count} commands wait for your decision`;
}

function without<Value>(record: Record<string, Value>, key: string): Record<string, Value> {
  const { [key]: _left, ...others } = record;
  return others;
}

/** A step keeps its place when it changes. */
function withToolCall(toolCalls: ToolCall[], changed: ToolCall): ToolCall[] {
  if (!toolCalls.some(({ id }) => id === changed.id)) return [...toolCalls, changed];
  return toolCalls.map((toolCall) => (toolCall.id === changed.id ? changed : toolCall));
}

/** No event tells of a step that its reply's end cut off. */
function cutOffIfRunning(toolCall: ToolCall): ToolCall {
  return toolCall.status === 'running' ? { ...toolCall, status: 'interrupted' } : toolCall;
}

/** The steps that saved a memory, or tried to, and have ended. */
function endedStepsOf(messages: Pick<ShownMessage, 'toolCalls'>[]) {
  return endedRememberSteps(messages.flatMap(({ toolCalls }) => toolCalls));
}

function hasReplyEnded(failure: Failure) {
  return failure.kind === 'refused' && (failure.status === 409 || failure.status === 404);
}

/** A reply that is gone from its chat has no status, and nothing to tell. */
function endAnnouncement(
  status: ReplyStatus | null | undefined,
  reply: Pick<ShownMessage, 'text' | 'toolCalls'> | undefined,
) {
  if (!status) return '';
  if (status !== 'done') return REPLY_STOPPED;
  return reply && hasCompacted(reply) ? COMPACTED : REPLY_FINISHED;
}

/** A reply is known by the message it answers, which has its sendId before the server answers. */
function replyKey(sendId: string) {
  return `reply-${sendId}`;
}

function startedReply(id: string, key: string): ShownMessage {
  return {
    id,
    key,
    role: 'assistant',
    text: '',
    readLength: 0,
    status: 'running',
    error: null,
    files: [],
    toolCalls: [],
    commands: [],
  };
}

/**
 * `before` is what the page showed. A text that the load only repeats came from the stream, and its
 * words may still flow.
 */
function shownMessages(messages: ChatMessage[], before: ShownMessage[]): ShownMessage[] {
  return messages.map((message, at) => {
    const { id, role, text, status, error, files, toolCalls, commands } = message;
    const key = keyOf(message, messages[at - 1]);
    const known = before.find((shown) => shown.key === key);
    const readLength = known?.text === text ? known.readLength : text.length;
    return { id, key, role, text, readLength, status, error, files, toolCalls, commands };
  });
}

/** What follows a sent message at once is its reply. */
function keyOf({ id, sendId }: ChatMessage, previous: ChatMessage | undefined) {
  if (sendId !== null) return sendId;
  return previous?.sendId ? replyKey(previous.sendId) : id;
}
