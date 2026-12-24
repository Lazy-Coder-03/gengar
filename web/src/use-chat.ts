import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type {
  Api,
  ChatMessage,
  Draft,
  Drafts,
  Failure,
  LedgePhase,
  Notice,
  OpenReplyStream,
  ReplyEnd,
  ReplyStatus,
  ShownMessage,
  ToolCall,
} from './types.ts';

const NEW_CHAT = 'new';
const LONGEST_TEXT = 100_000;
const LOAD_AGAIN_MILLISECONDS = 3_000;

const NO_CONNECTION =
  'Not sent: no connection to the server. Your message is still here. Press Send to try again.';
const REPLY_RUNNING = 'Not sent: this chat has a reply running. Your message is still here.';
const GONE_ELSEWHERE = 'This text was sent or cleared in another tab.';
const NOT_STOPPED = 'Not stopped: no connection to the server. Press Stop to try again.';

type ChatOptions = {
  api: Api;
  openReplyStream: OpenReplyStream;
  drafts: Drafts;
  newSendId(): string;
  onChatCreated(chatId: string): void;
  // A chat was made while the owner is at another one.
  onChatListChanged?(): void;
  onLoginEnded(): void;
};

type Announcement = '' | 'Replying' | 'Reply finished' | 'Reply stopped' | 'Connection lost';

type Screen = {
  state: 'new' | 'loading' | 'loaded' | 'failed' | 'missing';
  messages: ShownMessage[];
  connectionLost: boolean;
  text: string;
  phase: LedgePhase;
  notice: Notice | undefined;
  announcement: Announcement;
  // The look for a command the running reply told of, which no load has shown yet.
  commandRead: 'none' | 'reading' | 'failed';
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

  const [open, setOpen] = useState(() => ({
    chatId,
    visit: createChatVisit(chatId, latestOptions, countSent),
    // Visits whose message was still on its way when the owner left. Coming back goes on with them.
    sending: [] as ChatVisit[],
  }));
  // Changed while rendering, so that no chat is ever drawn with the messages of the one before.
  if (open.chatId !== chatId) {
    const sending = [open.visit, ...open.sending].filter((visit) => visit.isSending());
    const known = [open.visit, ...sending].find((visit) => visit.isFor(chatId));
    const visit = known ?? createChatVisit(chatId, latestOptions, countSent);
    setOpen({ chatId, visit, sending });
  }

  const { visit } = open;
  const screen = useSyncExternalStore(visit.subscribe, visit.read);
  useEffect(() => {
    visit.start();
    return visit.leave;
  }, [visit]);

  return {
    ...screen,
    chatKey: visit.chatKey,
    canSend: canSend(screen),
    notice: tooLongNotice(screen.text) ?? screen.notice,
    sentCount,
    setText: visit.setText,
    send: visit.send,
    stop: visit.stop,
    retryLoad: visit.retryLoad,
    retryCommandRead: visit.retryCommandRead,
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
) {
  const { api, drafts } = latestOptions.current;
  const chatKey = openedChatId ?? nextNewChatKey();
  // The new chat's text moves to the made chat once that chat holds a message.
  let draftKey = openedChatId ?? NEW_CHAT;
  let draft: Draft = drafts.read(draftKey);
  let chatId = openedChatId ?? draft.chatId;
  let screen: Screen = {
    state: openedChatId === undefined ? 'new' : 'loading',
    messages: [],
    connectionLost: false,
    text: draft.text,
    phase: 'idle',
    notice: undefined,
    announcement: '',
    commandRead: 'none',
  };
  let isOnScreen = false;
  let showChange = () => {};
  let runningReplyId: string | undefined;
  let closeStream = () => {};
  let loadTimer: ReturnType<typeof setTimeout> | undefined;
  // An answer counts only for the last load asked for.
  let loadNumber = 0;
  let lastSendIdTried: string | undefined;
  // Each text tried and not known to have arrived. Typed again, it is still the same message.
  const triedSendIds = new Map<string, string>();
  // A message may have arrived, or a command changed, that no load has shown yet.
  let mayMissChange = false;
  let letDraftGo = () => {};
  let hasMissedDraftChange = false;
  // Another tab keeps another text under the same key, and the browser told so.
  let hasOwnText = false;
  noteTried();

  function change(changes: Partial<Screen>) {
    screen = { ...screen, ...changes };
    showChange();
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
    document.addEventListener('visibilitychange', handleVisibility);
    // The answer to a message on its way tells more than a load would.
    if (screen.phase !== 'sending') {
      load();
      return;
    }
    // Nobody told of changes made while the owner was at another chat.
    hasMissedDraftChange = true;
    if (hasWaitingCommand(screen.messages)) mayMissChange = true;
  }

  function leave() {
    isOnScreen = false;
    document.removeEventListener('visibilitychange', handleVisibility);
    letDraftGo();
    cancelLoad();
    stopFollowing();
  }

  function isFor(otherChatId: string | undefined) {
    if (otherChatId === undefined) return draftKey === NEW_CHAT;
    return otherChatId === chatId;
  }

  // Loading

  async function load() {
    cancelLoad();
    if (chatId === undefined) return;
    const thisLoad = loadNumber;
    const loadedChatId = chatId;
    const answer = await api.readChat(loadedChatId);
    if (thisLoad !== loadNumber) return;
    if (answer.ok) showLoaded(loadedChatId, answer.value);
    else handleNotLoaded(answer.failure);
  }

  function cancelLoad() {
    clearTimeout(loadTimer);
    loadNumber += 1;
  }

  function loadLater() {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(load, LOAD_AGAIN_MILLISECONDS);
  }

  function retryLoad() {
    if (screen.state !== 'failed') return;
    change({ state: 'loading' });
    load();
  }

  /** Loads what may have changed, also when the reply ends or a message is sent meanwhile. */
  function readAgain() {
    mayMissChange = true;
    // A load would end the sending on the page. The answer to the message asks for one instead.
    if (screen.phase === 'sending') cancelLoad();
    else load();
  }

  // Another tab or device may have decided the command, and no event tells of that.
  function handleVisibility() {
    if (document.visibilityState !== 'visible') return;
    if (hasWaitingCommand(screen.messages)) readAgain();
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
    if (failure.kind === 'refused' && failure.status === 404) {
      handleChatGone();
      return;
    }
    if (screen.state === 'loading') change({ state: 'failed' });
    giveUpCommandRead();
    if (failure.kind === 'login-ended') {
      latestOptions.current.onLoginEnded();
      return;
    }
    if (screen.state !== 'failed') loadLater();
  }

  function handleChatGone() {
    if (draftKey === NEW_CHAT) {
      forgetMadeChat();
      return;
    }
    stopFollowing();
    change({
      state: 'missing',
      messages: [],
      phase: 'idle',
      connectionLost: false,
      announcement: '',
      commandRead: 'none',
    });
  }

  function showLoaded(loadedChatId: string, messages: ChatMessage[]) {
    mayMissChange = false;
    for (const { sendId } of messages) forgetTried(sendId);
    const { sendId } = draft;
    const hasArrived = hasMessage(messages, sendId);
    if (sendId !== undefined && hasArrived) forgetSentText(sendId);
    const wasFollowing = runningReplyId !== undefined;
    const followed = messages.find(({ id }) => id === runningReplyId);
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
      // The text that waits in the made chat may have arrived too.
      if (hasMessage(messages, drafts.read(loadedChatId).sendId)) drafts.clear(loadedChatId);
      moveDraftToMadeChat(loadedChatId);
    }
    change({
      state: 'loaded',
      messages: messages.map(shownMessage),
      connectionLost: false,
      text: draft.text,
      phase: 'idle',
      notice: hasArrived ? undefined : withoutStopNotice(),
      announcement: wasFollowing ? endAnnouncement(followed?.status) : screen.announcement,
      commandRead: 'none',
    });
    const running = messages.find(({ status }) => status === 'running');
    if (running) follow(running.id, running.lastEventNumber ?? 0);

    if (hasArrived && sendId === lastSendIdTried) countSent();
    if (isNewChat) latestOptions.current.onChatCreated(loadedChatId);
  }

  function showMessagesBefore(followed: ChatMessage, messages: ChatMessage[]) {
    const before = messages.slice(0, messages.indexOf(followed)).map(shownMessage);
    // The stream may have given more of the text and steps than the load, but it gives no commands.
    const shownReply = screen.messages
      .filter(({ id }) => id === followed.id)
      .map((reply) => ({ ...reply, commands: followed.commands }));
    change({ messages: [...before, ...shownReply], text: draft.text, commandRead: 'none' });
  }

  // The running reply

  function follow(replyId: string, afterEventNumber: number) {
    runningReplyId = replyId;
    change({ phase: 'running', announcement: 'Replying' });
    closeStream = latestOptions.current.openReplyStream(replyId, afterEventNumber, {
      onText: (text) => changeReply(replyId, (reply) => ({ ...reply, text: reply.text + text })),
      onToolCall: (toolCall) =>
        changeReply(replyId, (reply) => ({
          ...reply,
          toolCalls: withToolCall(reply.toolCalls, toolCall),
        })),
      onCommandWaiting: readNewCommand,
      onFinished: (end) => finishReply(replyId, end),
      onConnection: handleConnection,
      onLoginEnded() {
        cancelLoad();
        giveUpCommandRead();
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
    changeReply(replyId, (reply) => ({
      ...reply,
      status: saved ? status : 'end-not-saved',
      error: error ?? null,
      toolCalls: reply.toolCalls.map(cutOffIfRunning),
    }));
    change({
      phase: 'idle',
      connectionLost: false,
      notice: withoutStopNotice(),
      announcement: endAnnouncement(status),
    });
    if (mayMissChange) load();
  }

  function handleConnection(isConnected: boolean) {
    change({
      connectionLost: !isConnected,
      announcement: isConnected ? 'Replying' : 'Connection lost',
    });
    // A stream refused for good never tells that the reply ended, but the loaded chat does.
    if (isConnected && !mayMissChange) cancelLoad();
    else load();
  }

  async function stop() {
    const replyId = runningReplyId;
    if (screen.phase !== 'running' || replyId === undefined) return;
    change({ phase: 'stopping', notice: withoutStopNotice() });
    const answer = await api.stopReply(replyId);
    if (runningReplyId !== replyId) return;

    if (answer.ok || hasReplyEnded(answer.failure)) {
      // The stream tells the end at once, unless it is dead without having noticed.
      loadLater();
      return;
    }
    change({ phase: 'running' });
    if (answer.failure.kind === 'login-ended') latestOptions.current.onLoginEnded();
    else change({ notice: { text: NOT_STOPPED } });
  }

  // It says to press Stop, which is wrong once the reply has ended.
  function withoutStopNotice() {
    return screen.notice?.text === NOT_STOPPED ? undefined : screen.notice;
  }

  // The text in the box

  function saveDraft(changed: Draft) {
    draft = changed;
    hasOwnText = false;
    if (isEmptyDraft(draft)) drafts.clear(draftKey);
    else drafts.write(draftKey, draft);
  }

  function setText(text: string) {
    // A text tried before, unchanged or typed again, is still the same message.
    saveDraft({ text, sendId: triedSendIds.get(text), chatId: draft.chatId });
    change({ text, notice: undefined });
  }

  function noteTried() {
    if (draft.sendId !== undefined) triedSendIds.set(draft.text, draft.sendId);
    // Another visit or tab tried a text, or made the new chat's chat for one.
    if (draft.sendId !== undefined || draft.chatId !== undefined) mayMissChange = true;
    if (draftKey !== NEW_CHAT || draft.chatId === undefined) return;
    for (const { text, sendId } of drafts.textsTriedIn(draft.chatId))
      triedSendIds.set(text, sendId);
  }

  function forgetTried(sendId: string | null) {
    for (const [text, tried] of triedSendIds) {
      if (tried !== sendId) continue;
      triedSendIds.delete(text);
      drafts.forgetTriedText(sendId);
    }
  }

  function followDraft() {
    letDraftGo();
    letDraftGo = drafts.follow(draftKey, {
      onChanged(before, now) {
        // What it says of a message on its way is read once the answer is there.
        if (screen.phase === 'sending') hasMissedDraftChange = true;
        else if (before.text === draft.text) takeDraftOver(now);
        else hasOwnText = drafts.read(draftKey).text !== draft.text;
      },
      onAllCleared: () => saveDraft(draft),
    });
  }

  function takeDraftOver(changed: Draft) {
    const { text } = draft;
    const isSent = isEmptyDraft(changed);
    if (draftKey === NEW_CHAT && !isSent && changed.chatId !== chatId) {
      cancelLoad();
      chatId = changed.chatId;
    }
    draft = { ...changed, sendId: changed.sendId ?? triedSendIds.get(changed.text) };
    hasOwnText = false;
    noteTried();
    change({ text: draft.text, notice: draft.text === text ? screen.notice : undefined });
    if (!isSent) return;
    // Another tab clears a draft when its message has arrived.
    mayMissChange = true;
    load();
  }

  function takeMissedChangeOver(sendId: string) {
    if (!hasMissedDraftChange) return;
    hasMissedDraftChange = false;
    hasOwnText = draft.text !== '' && draft.sendId !== sendId;
    const stored = drafts.read(draftKey);
    const isSame = stored.text === draft.text && stored.chatId === draft.chatId;
    if (!hasOwnText && !isSame) takeDraftOver(stored);
  }

  /** The browser may tell late, or not at all, that another tab changed or sent the text. */
  function isChangedElsewhere(stored: Draft) {
    if (hasOwnText) return false;
    if (stored.text === draft.text) {
      return stored.sendId !== undefined && stored.sendId !== draft.sendId;
    }
    return !isEmptyDraft(stored) || !drafts.isStorageLost();
  }

  function forgetSentText(sendId: string) {
    forgetTried(sendId);
    if (draft.sendId === sendId) draft = { text: '' };
    // Another tab may have kept a newer text there.
    if (drafts.read(draftKey).sendId === sendId) drafts.clear(draftKey);
  }

  function moveDraftToMadeChat(madeChatId: string) {
    const { text, sendId } = draft;
    const stored = drafts.read(NEW_CHAT).text;
    // Another tab may have written a newer text there.
    if (stored === text || stored === '') drafts.clear(NEW_CHAT);
    draftKey = madeChatId;
    followDraft();
    // The owner may have opened the made chat before, and left another text there.
    const kept = drafts.read(draftKey);
    if (text === '') draft = kept;
    else if (kept.text === '') saveDraft({ text, sendId });
    else saveDraft({ text: `${kept.text}\n${text}` });
    noteTried();
  }

  function forgetMadeChat() {
    if (chatId !== undefined) drafts.forgetMadeChat(chatId);
    chatId = undefined;
    // A sendId leads to the chat made for it, which is gone.
    triedSendIds.clear();
    mayMissChange = false;
    saveDraft({ text: draft.text });
  }

  // Sending

  async function send() {
    if (!canSend(screen)) return;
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
    const { text } = draft;
    const sendId = draft.sendId ?? latestOptions.current.newSendId();
    lastSendIdTried = sendId;
    // The server knows a repeated message only within its chat.
    if (draftKey === NEW_CHAT) {
      chatId = drafts.madeChat(sendId) ?? chatId;
      draft = { ...draft, chatId };
    }
    // Kept before the request leaves, so that a try after a reload is known as the same message.
    saveDraft({ ...draft, sendId });
    triedSendIds.set(text, sendId);
    change({ phase: 'sending', notice: undefined });
    if (chatId === undefined) {
      const made = await api.createChat();
      if (!made.ok) {
        handleNotSent(made.failure, sendId);
        return;
      }
      // The same message may have been tried in another tab meanwhile, which made its chat first.
      chatId = drafts.madeChat(sendId) ?? made.value;
      const isStoredTextUnchanged = drafts.read(draftKey).text === draft.text;
      draft = { ...draft, chatId };
      // Another tab may have written a newer text there.
      if (isStoredTextUnchanged) saveDraft(draft);
    }
    if (draftKey === NEW_CHAT) drafts.keepMadeChat(chatId, { text, sendId });
    const answer = await api.sendMessage(chatId, text, sendId);
    if (answer.ok) {
      handleAccepted(chatId, text, sendId, answer.value);
      return;
    }
    const { failure } = answer;
    if (failure.kind === 'refused' && failure.status === 409 && isOnScreen) {
      await handleConflict(chatId, failure.sentence, sendId);
      return;
    }
    handleNotSent(failure, sendId);
  }

  function handleAccepted(sentTo: string, text: string, sendId: string, replyId: string) {
    forgetSentText(sendId);
    const isNewChat = draftKey === NEW_CHAT;
    if (!isOnScreen) {
      change({ phase: 'idle' });
      if (isNewChat) latestOptions.current.onChatListChanged?.();
      return;
    }
    if (isNewChat) moveDraftToMadeChat(sentTo);
    else takeMissedChangeOver(sendId);
    change({
      state: 'loaded',
      messages: [
        ...screen.messages,
        { id: sendId, role: 'user', text, status: null, error: null, toolCalls: [], commands: [] },
        {
          id: replyId,
          role: 'assistant',
          text: '',
          status: 'running',
          error: null,
          toolCalls: [],
          commands: [],
        },
      ],
      text: draft.text,
    });
    follow(replyId, 0);
    countSent();
    // Another text that was tried may have arrived after a look that found nothing.
    if (triedSendIds.size > 0) mayMissChange = true;
    if (mayMissChange) load();
    // Last, because the page answers it by changing the chat's address.
    if (isNewChat) latestOptions.current.onChatCreated(sentTo);
  }

  function handleNotSent(failure: Failure, sendId: string) {
    change({ phase: 'idle' });
    // The draft is kept with its sendId, and is looked at when its chat opens again.
    if (!isOnScreen) return;
    takeMissedChangeOver(sendId);
    const isStillHere = draft.sendId === sendId;
    if (failure.kind === 'login-ended') {
      giveUpCommandRead();
      latestOptions.current.onLoginEnded();
      return;
    }
    if (failure.kind === 'no-connection') {
      if (isStillHere) change({ notice: { text: NO_CONNECTION } });
      // The message may have arrived and only its answer was lost.
      mayMissChange = chatId !== undefined;
      load();
      return;
    }
    if (failure.status === 404 && draftKey === NEW_CHAT) forgetMadeChat();
    if (isStillHere) change({ notice: refusalNotice(failure.sentence) });
    // A gateway may have lost the server's answer to a message that arrived.
    if (failure.status >= 500 && chatId !== undefined) mayMissChange = true;
    // Sending also ended the look for a message tried before.
    if (mayMissChange) load();
  }

  /** Only the loaded chat tells whether a running reply is the cause. */
  async function handleConflict(sentTo: string, sentence: string, sendId: string) {
    const thisLoad = loadNumber;
    const answer = await api.readChat(sentTo);
    change({ phase: 'idle' });
    if (!isOnScreen) return;
    // The owner left or the page was hidden meanwhile, so the answer may be old.
    const isOutdated = thisLoad !== loadNumber;
    takeMissedChangeOver(sendId);
    if (answer.ok) {
      showLoaded(sentTo, answer.value);
      if (isOutdated) readAgain();
    } else {
      handleNotLoaded(answer.failure);
    }
    if (draft.sendId !== sendId) return;
    const isReplyRunning = runningReplyId !== undefined;
    change({ notice: isReplyRunning ? { text: REPLY_RUNNING } : refusalNotice(sentence) });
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
    send,
    stop,
    retryLoad,
    retryCommandRead,
  };
}

/** Each stay at the new chat has a key of its own, so that its message list starts anew. */
function nextNewChatKey() {
  newChatStays += 1;
  return `new-${newChatStays}`;
}

function isEmptyDraft({ text, chatId }: Draft) {
  return text === '' && chatId === undefined;
}

function canSend({ state, phase, text }: Screen) {
  if (state !== 'new' && state !== 'loaded') return false;
  return phase === 'idle' && text.trim() !== '' && charactersTooMany(text) === 0;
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

function hasMessage(messages: ChatMessage[], sendId: string | undefined) {
  return messages.some((message) => message.sendId === sendId);
}

function hasWaitingCommand(messages: ShownMessage[]) {
  return messages.some(({ commands }) => commands.some(({ status }) => status === 'waiting'));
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

function hasReplyEnded(failure: Failure) {
  return failure.kind === 'refused' && (failure.status === 409 || failure.status === 404);
}

/** A reply that is gone from its chat has no status, and nothing to tell. */
function endAnnouncement(status: ReplyStatus | null | undefined): Announcement {
  if (!status) return '';
  return status === 'done' ? 'Reply finished' : 'Reply stopped';
}

function shownMessage(message: ChatMessage): ShownMessage {
  const { id, sendId, role, text, status, error, toolCalls, commands } = message;
  // A message just sent is known only by its sendId, and must stay the same one after a load.
  return { id: sendId ?? id, role, text, status, error, toolCalls, commands };
}
