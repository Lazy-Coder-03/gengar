import { REMEMBER, type ReadMemories, type UndoPress } from './reply-parts.ts';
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

type SentUndo = { chatId: string; save: MemorySave; answer: Promise<Answer<undefined>> };

/**
 * By the ids of the saves, until the answers. Kept outside the stays at the chats, so that coming
 * back to a chat finds them.
 */
export type SentUndos = Map<string, SentUndo>;

type Page = {
  showMemories(memories: ReadMemories): void;
  /** Says in the status line what a press has brought. */
  say(words: string): void;
  tellLoginEnded(): void;
  /** The chat may be gone. */
  readChatAgain(): void;
};

/**
 * What one stay at a chat has read of the memories it saved, and the undoing of a save. Only the
 * answer to the newest read sent is shown, or a slow one could bring back what was true before an
 * undo.
 */
export function createMemorySaves(
  api: Pick<Api, 'readMemorySaves' | 'undoMemorySave'>,
  sentUndos: SentUndos,
  page: Page,
) {
  let memories = NO_MEMORIES;
  let newestRead = 0;
  // Whoever waits for the newest read, also those whose own read it has overtaken.
  let waitingForRead: ((isRead: boolean) => void)[] = [];
  let readAgainTimer: ReturnType<typeof setTimeout> | undefined;
  // Goes up each time the owner leaves the chat.
  let stayNumber = 0;

  function show(changed: ReadMemories) {
    memories = changed;
    page.showMemories(changed);
  }

  /**
   * For steps that have ended. Until the newest read has answered or failed, they are not known to
   * have saved nothing. Whoever saw a step end sends that read right after this.
   */
  function awaitSteps(stepIds: string[]) {
    if (stepIds.length === 0) return;
    show({ ...memories, unreadStepIds: new Set([...memories.unreadStepIds, ...stepIds]) });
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

  async function takeIn(thisRead: number, chatId: string, isSecondTry: boolean) {
    const answer = await api.readMemorySaves(chatId);
    if (thisRead !== newestRead) return;
    // After a failed read the lines stay.
    const saves = answer.ok ? withKnownObjects(answer.value, memories.saves) : memories.saves;
    const { said, ...changed } = afterRead({ ...memories, saves }, answer.ok);
    show({ ...changed, unreadStepIds: NO_MEMORIES.unreadStepIds });
    for (const words of said) page.say(words);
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
    const answer = api.undoMemorySave(save.memoryId, save.id);
    const sent = { chatId, save, answer };
    sentUndos.set(save.id, sent);
    void answer.then(() => sentUndos.delete(save.id));
    void waitForUndo(sent);
  }

  /** The owner may come back to a chat before the answer to an undo sent there. */
  function waitForSentUndos(chatId: string) {
    for (const sent of sentUndos.values()) if (sent.chatId === chatId) void waitForUndo(sent);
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
    show({ ...memories, undoPresses: undefined });
  }

  return { awaitSteps, noteEndedAtOpening, read, undo, waitForSentUndos, leave };
}

/** While it is, Undo says Undoing and takes no press. */
export function isUnderWay(press: UndoPress | undefined): boolean {
  return press?.step === 'sent' || press?.step === 'lost' || press?.step === 'refused';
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
  return { ...memories, saves, undoPresses, said };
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
