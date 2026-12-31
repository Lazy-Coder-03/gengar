import {
  type PinOfLine,
  type PinPress,
  REMEMBER,
  type ReadMemories,
  type UndoPress,
} from './reply-parts.ts';
import { withCodes } from './shown-characters.ts';
import type { Answer, Api, Failure, MemorySave, ToolCall } from './types.ts';

const READ_AGAIN_MILLISECONDS = 3_000;

export const NO_MEMORIES: ReadMemories = { saves: [], unreadStepIds: new Set() };
export const WORDS_NOT_STORED = 'a memory whose words are no longer stored';

const NOT_UNDONE = 'Not undone. Press Undo to try again.';
const NOT_KNOWN =
  'The server’s answer did not come. The memory may already be undone. Press Undo to try again.';
// The server's words. A 404 with any others comes from something in front of it and proves nothing.
const NO_SUCH_SAVE = 'Not undone: this memory or this save of it does not exist.';
const NO_SUCH_MEMORY = 'Not changed: this memory does not exist or was replaced.';

type SentUndo = { chatId: string; save: MemorySave; answer: Promise<Answer<undefined>> };
type SentPin = {
  chatId: string;
  memoryId: string;
  isPinned: boolean;
  answer: Promise<Answer<undefined>>;
};

/**
 * What was pressed, until its answer. Kept outside the stays at the chats, so that coming back to a
 * chat finds it.
 */
export type SentMemoryPresses = { undos: Set<SentUndo>; pins: Set<SentPin> };

type Page = {
  showMemories(memories: ReadMemories): void;
  /** Says in the status line what a press has brought. */
  say(words: string): void;
  tellLoginEnded(): void;
  /** The chat may be gone. */
  readChatAgain(): void;
  /** Tells what `takeNews` gives, after these words, or says nothing where that has to wait. */
  tellNews(wordsBefore: string[]): boolean;
};

/**
 * What one stay at a chat has read of the memories it saved, the undoing of a save and the answers
 * on a suggested pin. Only the answer to the newest read sent is shown, or a slow one could bring
 * back what was true before a press.
 */
export function createMemorySaves(
  api: Pick<Api, 'readMemorySaves' | 'undoMemorySave' | 'setMemoryPinned'>,
  sentPresses: SentMemoryPresses,
  page: Page,
  isNewChat = false,
) {
  let memories = NO_MEMORIES;
  let newestRead = 0;
  // Whoever waits for the newest read, also those whose own read it has overtaken.
  let waitingForRead: ((isRead: boolean) => void)[] = [];
  let readAgainTimer: ReturnType<typeof setTimeout> | undefined;
  // Goes up each time the owner leaves the chat.
  let stayNumber = 0;
  // The saves that are not told any more: those of the first read of this stay, and those that were
  // told or could have been. Missing until that read. A new chat has nothing from before.
  let passedSaveIds: Set<string> | undefined = isNewChat ? new Set() : undefined;
  // The page has said itself what the next read brings, which is then no news.
  let isNextReadTold = false;
  // What this stay saw end.
  const endedStepIds = new Set<string>();
  const endedReplyIds = new Set<string>();

  function show(changed: ReadMemories) {
    memories = { ...changed, pins: pinsOfLines(changed) };
    page.showMemories(memories);
  }

  /**
   * For steps that have ended. Until the newest read has answered or failed, they are not known to
   * have saved nothing. Whoever saw a step end sends that read right after this.
   */
  function awaitSteps(stepIds: string[]) {
    if (stepIds.length === 0) return;
    show({ ...memories, unreadStepIds: new Set([...memories.unreadStepIds, ...stepIds]) });
  }

  /** For steps that this stay saw end. Their saves are news, also when the first read has them. */
  function noteStepsEnded(stepIds: string[]) {
    for (const id of stepIds) endedStepIds.add(id);
    awaitSteps(stepIds);
  }

  /** For a reply that this stay saw run and end. What it saved can be told from now on. */
  function noteReplyEnded(replyId: string) {
    endedReplyIds.add(replyId);
  }

  /** The words for what the ended replies saved and nobody was told of, or none. Given out once. */
  function takeNews(): string {
    const passed = passedSaveIds;
    if (!passed) return '';
    const news = memories.saves.filter(
      ({ id, replyId }) => endedReplyIds.has(replyId) && !passed.has(id),
    );
    for (const { id } of news) passed.add(id);
    return newsWords(news, memories.pinPresses);
  }

  /** For an opened chat. In these replies nothing is being saved any more. */
  function noteEndedAtOpening(replyIds: string[]) {
    show({ ...memories, endedAtOpening: new Set(replyIds) });
  }

  /**
   * Tells whether the saves are known now, as soon as the newest read has ended. A read that failed
   * goes out once more by itself.
   */
  function read(chatId: string, isSecondTry = false): Promise<boolean> {
    clearTimeout(readAgainTimer);
    newestRead += 1;
    void takeIn(newestRead, chatId, isSecondTry);
    return new Promise((resolve) => waitingForRead.push(resolve));
  }

  /** For saves that a press of the owner's made, whose answer the page has told. */
  function readToldSaves(chatId: string): Promise<boolean> {
    isNextReadTold = true;
    return read(chatId);
  }

  async function takeIn(thisRead: number, chatId: string, isSecondTry: boolean) {
    const answer = await api.readMemorySaves(chatId);
    if (thisRead !== newestRead) return;
    if (answer.ok && !passedSaveIds) {
      const isFromBefore = ({ toolCallId }: MemorySave) =>
        toolCallId === null || !endedStepIds.has(toolCallId);
      passedSaveIds = new Set(answer.value.filter(isFromBefore).map(({ id }) => id));
    }
    if (answer.ok && isNextReadTold) {
      isNextReadTold = false;
      for (const { id } of answer.value) passedSaveIds?.add(id);
    }
    // After a failed read the lines stay.
    const saves = answer.ok ? withKnownObjects(answer.value, memories.saves) : memories.saves;
    const { said, ...changed } = afterRead({ ...memories, saves }, answer.ok);
    show({ ...changed, unreadStepIds: NO_MEMORIES.unreadStepIds });
    // At once, since a second line would replace the first unheard.
    if (!page.tellNews(said) && said.length > 0) page.say(joinSentences(said));
    if (!answer.ok && !isSecondTry) {
      readAgainTimer = setTimeout(read, READ_AGAIN_MILLISECONDS, chatId, true);
    }
    tellWaiting(answer.ok);
  }

  function tellWaiting(isRead: boolean) {
    const waiting = waitingForRead;
    waitingForRead = [];
    for (const tell of waiting) tell(isRead);
  }

  /** Sends one press of Undo. Nothing sends it again but another press. */
  function undo(chatId: string, save: MemorySave) {
    if (isUnderWay(memories.undoPresses?.get(save.id))) return;
    const pinPress = memories.pinPresses?.get(save.memoryId);
    // A line has one notice, and a press takes away what the last one left.
    if (pinPress && !isPinUnderWay(pinPress)) showPinPress(save.memoryId, { step: 'answered' });
    const answer = api.undoMemorySave(save.memoryId, save.id);
    const sent = { chatId, save, answer };
    sentPresses.undos.add(sent);
    void answer.then(() => sentPresses.undos.delete(sent));
    void waitForUndo(sent);
  }

  /** Sends the owner's answer on the pin of a memory. Nothing sends it again but another press. */
  function setPinned(chatId: string, { id, memoryId }: MemorySave, isPinned: boolean) {
    if (isPinUnderWay(memories.pinPresses?.get(memoryId))) return;
    if (!isUnderWay(memories.undoPresses?.get(id))) showPress(id, undefined);
    const answer = api.setMemoryPinned(memoryId, isPinned);
    const sent = { chatId, memoryId, isPinned, answer };
    sentPresses.pins.add(sent);
    void answer.then(() => sentPresses.pins.delete(sent));
    void waitForPin(sent);
  }

  /** The owner may come back to a chat before the answer to a press there. */
  function waitForSentPresses(chatId: string) {
    for (const sent of sentPresses.undos) if (sent.chatId === chatId) void waitForUndo(sent);
    for (const sent of sentPresses.pins) if (sent.chatId === chatId) void waitForPin(sent);
  }

  async function waitForUndo({ chatId, save: pressed, answer: sentAnswer }: SentUndo) {
    const thisStay = stayNumber;
    const { id } = pressed;
    showPress(id, { step: 'sent' });
    const answer = await sentAnswer;
    if (thisStay !== stayNumber) return;
    const save = memories.saves.find((one) => one.id === id) ?? pressed;

    if (answer.ok) {
      const undone = save.state === 'undone' ? save : undoneNow(save);
      showPress(id, undefined, undone);
      page.say(undoneWords(undone));
      void read(chatId);
      return;
    }
    const { failure } = answer;
    if (failure.kind === 'login-ended') {
      showPress(id, undefined);
      page.tellLoginEnded();
      return;
    }
    if (isSaveUnknown(failure)) {
      showPress(id, undefined, { state: 'gone', canUndo: false });
      page.say(goneWords(save));
      const isRead = await read(chatId);
      if (!isRead && thisStay === stayNumber) page.readChatAgain();
      return;
    }
    // What came of any other press is shown and said with the read.
    showPress(id, refusalOf(failure) ?? { step: 'lost' });
    void read(chatId);
  }

  async function waitForPin({ chatId, memoryId, isPinned, answer: sentAnswer }: SentPin) {
    const thisStay = stayNumber;
    showPinPress(memoryId, { step: 'sent', isPinned });
    const answer = await sentAnswer;
    if (thisStay !== stayNumber) return;

    if (answer.ok) {
      showPinPress(memoryId, { step: 'answered' }, { isPinned, isPinSuggested: false });
      // An undo at another line can have taken the memory away meanwhile.
      const { state = 'current' } = latestSaveOf(memoryId, memories.saves) ?? {};
      if (state === 'current') page.say(pinWords(isPinned));
      void read(chatId);
      return;
    }
    const { failure } = answer;
    if (failure.kind === 'login-ended') {
      showPinPress(memoryId, { step: 'answered' });
      page.tellLoginEnded();
      return;
    }
    // What came of any other press is shown and said with the read.
    if (!isMemoryUnknown(failure)) {
      showPinPress(memoryId, { step: 'lost', isPinned });
      void read(chatId);
      return;
    }
    showPinPress(memoryId, { step: 'refused', isPinned, sentence: failure.sentence });
    const isRead = await read(chatId);
    if (!isRead && thisStay === stayNumber) page.readChatAgain();
  }

  /** What an answer tells of a memory shows at once, in all its lines. */
  function showPinPress(memoryId: string, press: PinPress, changes?: Partial<MemorySave>) {
    const pinPresses = new Map(memories.pinPresses).set(memoryId, press);
    const saves = changes
      ? memories.saves.map((save) => (save.memoryId === memoryId ? { ...save, ...changes } : save))
      : memories.saves;
    show({ ...memories, saves, pinPresses });
  }

  /** What an answer tells of a save shows at once. The other saves wait for the read after it. */
  function showPress(id: string, press: UndoPress | undefined, changes?: Partial<MemorySave>) {
    const undoPresses = new Map(memories.undoPresses);
    if (press) undoPresses.set(id, press);
    else undoPresses.delete(id);
    const saves = changes
      ? memories.saves.map((save) => (save.id === id ? { ...save, ...changes } : save))
      : memories.saves;
    show({ ...memories, saves, undoPresses });
  }

  /** The answers still to come are for a chat that is not open any more. */
  function leave() {
    clearTimeout(readAgainTimer);
    newestRead += 1;
    tellWaiting(false);
    stayNumber += 1;
    passedSaveIds = undefined;
    isNextReadTold = false;
    endedStepIds.clear();
    endedReplyIds.clear();
    show({ ...memories, undoPresses: undefined, pinPresses: undefined });
  }

  return {
    awaitSteps,
    noteStepsEnded,
    noteReplyEnded,
    takeNews,
    noteEndedAtOpening,
    read,
    readToldSaves,
    undo,
    setPinned,
    waitForSentPresses,
    leave,
  };
}

/** While it is, Undo says Undoing and takes no press. */
export function isUnderWay(press: UndoPress | undefined): boolean {
  return press?.step === 'sent' || press?.step === 'lost' || press?.step === 'refused';
}

type PinPressUnderWay = Extract<PinPress, { step: 'sent' | 'lost' | 'refused' }>;

function isPinUnderWay(press: PinPress | undefined): press is PinPressUnderWay {
  return press?.step === 'sent' || press?.step === 'lost' || press?.step === 'refused';
}

/** The pin of a memory stands at the last of its lines that is not undone. */
function pinsOfLines({ saves, pinPresses }: ReadMemories): Map<string, PinOfLine> {
  const lastSaves = new Map<string, MemorySave>();
  const inheritedPins = new Set<string>();
  for (const save of saves) {
    if (save.state !== 'current') continue;
    lastSaves.set(save.memoryId, save);
    // Its line says that it has the pin now.
    if (save.tookOverPin) inheritedPins.add(save.memoryId);
  }
  const pins = new Map<string, PinOfLine>();
  for (const [memoryId, save] of lastSaves) {
    const press = pinPresses?.get(memoryId);
    const notice = press && 'notice' in press ? press.notice : undefined;
    if (isPinUnderWay(press)) {
      const saving = press.isPinned ? 'pinned' : 'not pinned';
      pins.set(save.id, { shows: isPinOffered(save) ? 'offer' : 'answer', saving });
    } else if (press?.step === 'refused-unread') pins.set(save.id, { shows: 'nothing', notice });
    else if (isPinOffered(save)) pins.set(save.id, { shows: 'offer', notice });
    else if (press) pins.set(save.id, { shows: 'answer', notice });
    else if (save.isPinned && !inheritedPins.has(memoryId)) pins.set(save.id, { shows: 'pinned' });
  }
  return pins;
}

function isPinOffered({ isPinSuggested, isPinned }: MemorySave) {
  return isPinSuggested && !isPinned;
}

type PressAfterRead = {
  press?: UndoPress;
  changes?: Partial<MemorySave>;
  // For the status line.
  words?: string;
};

/** What the newest read, or its failure, makes of the presses. */
function afterRead(memories: ReadMemories, isRead: boolean) {
  const undoPresses = new Map<string, UndoPress>();
  const said: string[] = [];
  let { saves } = memories;
  for (const [id, before] of memories.undoPresses ?? []) {
    const save = saves.find((one) => one.id === id);
    const { press, changes, words } = isRead
      ? pressAfterRead(before, save)
      : pressAfterFailedRead(before, save);
    if (press) undoPresses.set(id, press);
    if (changes) saves = saves.map((one) => (one === save ? { ...one, ...changes } : one));
    if (words) said.push(words);
  }
  const pinPresses = new Map<string, PinPress>();
  for (const [memoryId, before] of memories.pinPresses ?? []) {
    const { press, words } = pinPressAfterRead(before, latestSaveOf(memoryId, saves), isRead);
    if (press) pinPresses.set(memoryId, press);
    if (words) said.push(words);
  }
  return { ...memories, saves, undoPresses, pinPresses, said };
}

/** The last one that is not undone tells how the memory stands. */
function latestSaveOf(memoryId: string, saves: MemorySave[]) {
  const ofMemory = saves.filter((save) => save.memoryId === memoryId);
  return ofMemory.findLast(({ state }) => state !== 'undone') ?? ofMemory.at(-1);
}

function pinPressAfterRead(
  before: PinPress,
  save: MemorySave | undefined,
  isRead: boolean,
): { press?: PinPress; words?: string } {
  if (before.step === 'sent') return { press: before };
  if (before.step === 'answered') return { press: isRead ? { step: 'answered' } : before };
  if (before.step === 'refused-unread') return { press: isRead ? { step: 'answered' } : before };
  if (!isRead && before.step === 'lost-unread') return { press: before };

  // The read has no save of it any more, so there is no line to say it at.
  if (isRead && !save) return {};
  // Also a read from before the answer was lost can have shown what came of it.
  const isTold = before.step === 'lost-unread';
  if (save && save.state !== 'current') return { words: isTold ? undefined : stateWords(save) };
  if (save && save.isPinned === before.isPinned && !save.isPinSuggested) {
    return { press: { step: 'answered' }, words: isTold ? undefined : pinWords(before.isPinned) };
  }
  if (isRead) {
    const notice = `Not saved. ${pressAgainWords(before.isPinned, save)}`;
    return { press: { step: 'answered', notice }, words: isTold ? undefined : notice };
  }
  if (before.step === 'refused') {
    const { sentence } = before;
    return { press: { step: 'refused-unread', notice: sentence }, words: sentence };
  }
  const { isPinned } = before;
  const notice = `The server’s answer did not come. ${pressAgainWords(isPinned, save)}`;
  return { press: { step: 'lost-unread', isPinned, notice }, words: notice };
}

/** Names the button that is there now, which another tab can have changed since the press. */
function pressAgainWords(isPinned: boolean, save: MemorySave | undefined): string {
  if (isPinned) return 'Press Pin to try again.';
  return `Press ${save?.isPinned ? 'Remove pin' : 'Do not pin'} to try again.`;
}

function pinWords(isPinned: boolean): string {
  return isPinned ? 'Pinned' : 'Not pinned';
}

function pressAfterRead(press: UndoPress, save: MemorySave | undefined): PressAfterRead {
  const isAsBefore = save?.canUndo === true;
  switch (press.step) {
    case 'sent':
      return { press };
    case 'refused':
      if (press.isUndone) return { words: press.sentence };
      return { press: { step: 'told', notice: press.sentence }, words: press.sentence };
    case 'lost':
      if (isAsBefore) return { press: { step: 'told', notice: NOT_UNDONE }, words: NOT_UNDONE };
      return { words: changedWords(save) };
    case 'lost-unread':
      return isAsBefore ? { press: { step: 'told', notice: NOT_UNDONE } } : {};
    case 'refused-unread':
      return { press: { step: 'told', notice: press.notice } };
    case 'told':
      return {};
  }
}

function pressAfterFailedRead(press: UndoPress, save: MemorySave | undefined): PressAfterRead {
  if (press.step === 'lost') {
    // An earlier read has shown that it cannot be undone any more.
    if (save?.canUndo === false) return { words: changedWords(save) };
    return { press: { step: 'lost-unread', notice: NOT_KNOWN }, words: NOT_KNOWN };
  }
  if (press.step !== 'refused') return { press };
  const { sentence, isUndone } = press;
  if (isUndone) return { changes: { state: 'undone', canUndo: false }, words: sentence };
  return {
    press: { step: 'refused-unread', notice: sentence },
    changes: { canUndo: false },
    words: sentence,
  };
}

function isSaveUnknown(failure: Failure): boolean {
  if (failure.kind !== 'refused') return false;
  return failure.status === 404 && failure.sentence === NO_SUCH_SAVE;
}

function isMemoryUnknown(failure: Failure): failure is Extract<Failure, { kind: 'refused' }> {
  if (failure.kind !== 'refused') return false;
  return failure.status === 404 && failure.sentence === NO_SUCH_MEMORY;
}

/** Undefined when the save may be undone all the same, as behind the failure of a gateway. */
function refusalOf(failure: Failure): UndoPress | undefined {
  if (failure.kind !== 'refused') return undefined;
  const refused = (failure.body as { refused?: unknown } | undefined)?.refused;
  if (refused !== 'already_undone' && refused !== 'not_latest') return undefined;
  return { step: 'refused', sentence: failure.sentence, isUndone: refused === 'already_undone' };
}

/** The server brings back all that the save had replaced, or refuses. */
function undoneNow(save: MemorySave): MemorySave {
  const replaced = save.replaced.map((memory) => ({ ...memory, isCurrent: true }));
  return { ...save, state: 'undone', canUndo: false, replaced };
}

function undoneWords({ text, replaced }: MemorySave): string {
  const undone = `Undone: ${withCodes(text ?? WORDS_NOT_STORED)}`;
  const again = replaced.filter(({ isCurrent }) => isCurrent);
  const [first, second] = again;
  if (!first) return undone;
  const words = second ? `${again.length} memories` : withCodes(first.text ?? WORDS_NOT_STORED);
  return `${undone}. Remembered again: ${words}`;
}

/** After a lost answer to an undo, when the save cannot be undone any more. */
function changedWords(save: MemorySave | undefined): string {
  if (save?.state === 'undone') return undoneWords(save);
  return save?.state === 'gone' ? goneWords(save) : 'Not undone.';
}

/** How a memory stands that is not current any more, as its line says it. */
function stateWords(save: MemorySave): string {
  if (save.state === 'undone') return undoneWords(save);
  if (save.state === 'gone') return goneWords(save);
  if (save.replacedByText === null) return 'Replaced since.';
  return `Replaced since by: ${withCodes(save.replacedByText)}`;
}

/** For the status line. A memory or a notice can end with a full stop of its own. */
export function joinSentences(sentences: string[]): string {
  return sentences
    .filter((words) => words !== '')
    .reduce((before, words) => `${before}${before.endsWith('.') ? '' : '.'} ${words}`);
}

/** Saves that are not current are not told, nor is a repeat that changed nothing. */
function newsWords(saves: MemorySave[], pinPresses: ReadMemories['pinPresses']): string {
  const told = saves.filter(
    ({ state, isRepeat, replaced }) => state === 'current' && !(isRepeat && replaced.length === 0),
  );
  const [first] = told;
  if (!first) return '';
  const count = new Set(told.map(({ memoryId }) => memoryId)).size;
  const hasReplacedPin = told.some(({ replaced }) => replaced.some(({ wasPinned }) => wasPinned));
  const isPinAsked = told.some(
    (save) => isPinOffered(save) && !isPinUnderWay(pinPresses?.get(save.memoryId)),
  );
  const offer = isPinAsked ? 'A pin is suggested' : '';
  if (count > 1) {
    const replaced = hasReplacedPin ? 'A pinned memory was replaced' : '';
    return joinSentences([`Remembered ${count} memories`, replaced, offer]);
  }
  const words = `Remembered: ${withCodes(first.text ?? WORDS_NOT_STORED)}`;
  return joinSentences([words, hasReplacedPin ? 'In place of a pinned memory' : '', offer]);
}

function goneWords({ text }: MemorySave): string {
  return `Deleted since: ${withCodes(text ?? WORDS_NOT_STORED)}`;
}

/** A save that did not change stays the same object, so that its line is not drawn again. */
function withKnownObjects(saves: MemorySave[], known: MemorySave[]): MemorySave[] {
  return saves.map((save) => {
    const before = known.find(({ id }) => id === save.id);
    return before && JSON.stringify(before) === JSON.stringify(save) ? before : save;
  });
}

/** By their ids. One that failed or was cut off may have stored its memory all the same. */
export function endedRememberSteps(toolCalls: ToolCall[]): string[] {
  const ended = toolCalls.filter(({ name, status }) => name === REMEMBER && status !== 'running');
  return ended.map(({ id }) => id);
}
