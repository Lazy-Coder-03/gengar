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
  ShownMessage,
} from './types.ts';

const NEW_CHAT = 'new';
const LONGEST_TEXT = 100_000;
const LOAD_AGAIN_MILLISECONDS = 3_000;

const NO_CONNECTION =
  'Not sent: no connection to the server. Your message is still here. Press Send to try again.';
const REPLY_RUNNING = 'Not sent: this chat has a reply running. Your message is still here.';
const NOT_STOPPED = 'Not stopped: no connection to the server. Press Stop to try again.';

type ChatOptions = {
  api: Api;
  openReplyStream: OpenReplyStream;
  drafts: Drafts;
  newSendId(): string;
  onChatCreated(chatId: string): void;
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
};

type ChatVisit = ReturnType<typeof createChatVisit>;

/** What the page shows of one chat, or of the new chat when there is no id, and what it can do. */
export function useChat(chatId: string | undefined, options: ChatOptions) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });

  const [sentCount, setSentCount] = useState(0);
  const countSent = () => setSentCount((count) => count + 1);

  const [open, setOpen] = useState(() => ({
    chatId,
    visit: createChatVisit(chatId, latest, countSent),
    // Visits to other chats whose message is still on its way.
    sendingElsewhere: [] as ChatVisit[],
  }));
  // Changed while rendering, so that no chat is ever drawn with the messages of the one before.
  if (open.chatId !== chatId) {
    const sending = open.sendingElsewhere.filter((visit) => visit.isSending());
    const known = [open.visit, ...sending].find((visit) => visit.isFor(chatId));
    const visit = known ?? createChatVisit(chatId, latest, countSent);
    if (open.visit !== visit && open.visit.isSending()) sending.push(open.visit);
    setOpen({ chatId, visit, sendingElsewhere: sending.filter((other) => other !== visit) });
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
  };
}

/**
 * One stay at a chat: its messages, the text in its box, and the reply it follows. The new chat's
 * stay goes on in the chat its first message makes. A message on its way when the owner leaves is
 * still sent.
 */
function createChatVisit(
  openedChatId: string | undefined,
  latest: { readonly current: ChatOptions },
  countSent: () => void,
) {
  const { api, drafts } = latest.current;
  const chatKey = openedChatId ?? NEW_CHAT;
  // The new chat's text moves to the made chat once that chat holds a message.
  let draftKey = chatKey;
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
  };
  let isOnScreen = false;
  let showChange = () => {};
  let runningReplyId: string | undefined;
  let closeStream = () => {};
  let loadTimer: ReturnType<typeof setTimeout> | undefined;
  // An answer counts only for the last load asked for.
  let loadNumber = 0;
  let lastSendIdTried: string | undefined;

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
    // The answer to a message on its way tells more than a load would.
    if (screen.phase !== 'sending') load();
  }

  function leave() {
    isOnScreen = false;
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

  function handleNotLoaded(failure: Failure) {
    if (failure.kind === 'refused' && failure.status === 404) {
      handleChatGone();
      return;
    }
    if (screen.state === 'loading') change({ state: 'failed' });
    else if (failure.kind !== 'login-ended') loadLater();
    if (failure.kind === 'login-ended') latest.current.onLoginEnded();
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
    });
  }

  function showLoaded(loadedChatId: string, messages: ChatMessage[]) {
    const followed = messages.find(({ id }) => id === runningReplyId);
    if (followed?.status === 'running') {
      // The stream gives the rest without a gap once it is back. Until then only a load can tell
      // that the reply ended.
      loadLater();
      return;
    }
    stopFollowing();

    const isNewChat = draftKey === NEW_CHAT;
    // The chat was made, but no message arrived in it.
    if (isNewChat && messages.length === 0) return;

    const { sendId } = draft;
    const hasArrived =
      sendId !== undefined && messages.some((message) => message.sendId === sendId);
    if (hasArrived) forgetSentText(sendId);
    if (isNewChat) moveDraftToMadeChat(loadedChatId);
    change({
      state: 'loaded',
      messages: messages.map(shownMessage),
      connectionLost: false,
      text: draft.text,
      phase: 'idle',
      notice: hasArrived ? undefined : withoutStopNotice(),
      announcement: followed?.status ? endAnnouncement(followed.status) : '',
    });
    const running = messages.find(({ status }) => status === 'running');
    if (running) follow(running.id, running.lastEventNumber ?? 0);

    if (hasArrived && sendId === lastSendIdTried) countSent();
    if (isNewChat) latest.current.onChatCreated(loadedChatId);
  }

  // The running reply

  function follow(replyId: string, afterEventNumber: number) {
    runningReplyId = replyId;
    change({ phase: 'running', announcement: 'Replying' });
    closeStream = latest.current.openReplyStream(replyId, afterEventNumber, {
      onText: (text) => changeReply(replyId, (reply) => ({ ...reply, text: reply.text + text })),
      onFinished: (end) => finishReply(replyId, end),
      onConnection: handleConnection,
      onLoginEnded() {
        cancelLoad();
        latest.current.onLoginEnded();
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
    }));
    change({
      phase: 'idle',
      connectionLost: false,
      notice: withoutStopNotice(),
      announcement: endAnnouncement(status),
    });
  }

  function handleConnection(isConnected: boolean) {
    change({
      connectionLost: !isConnected,
      announcement: isConnected ? 'Replying' : 'Connection lost',
    });
    // A stream refused for good never tells that the reply ended, but the loaded chat does.
    if (isConnected) cancelLoad();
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
    if (answer.failure.kind === 'login-ended') latest.current.onLoginEnded();
    else change({ notice: { text: NOT_STOPPED } });
  }

  // It says to press Stop, which is wrong once the reply has ended.
  function withoutStopNotice() {
    return screen.notice?.text === NOT_STOPPED ? undefined : screen.notice;
  }

  // The text in the box

  function saveDraft(changed: Draft) {
    draft = changed;
    if (draft.text === '' && draft.chatId === undefined) drafts.clear(draftKey);
    else drafts.write(draftKey, draft);
  }

  function setText(text: string) {
    // The same text keeps its sendId.
    if (text === draft.text) return;
    saveDraft({ text, chatId: draft.chatId });
    change({ text, notice: undefined });
  }

  function forgetSentText(sendId: string) {
    if (draft.sendId === sendId) draft = { text: '' };
    // Another tab may have kept a newer text there.
    if (drafts.read(draftKey).sendId === sendId) drafts.clear(draftKey);
  }

  function moveDraftToMadeChat(madeChatId: string) {
    const { text, sendId } = draft;
    if (text !== '') drafts.clear(NEW_CHAT);
    draftKey = madeChatId;
    // The owner may have opened the made chat before, and left another text there.
    const kept = drafts.read(draftKey);
    if (text === '') draft = kept;
    else if (kept.text === '') saveDraft({ text, sendId });
    else saveDraft({ text: `${kept.text}\n${text}` });
  }

  function forgetMadeChat() {
    chatId = undefined;
    saveDraft({ text: draft.text });
  }

  // Sending

  async function send() {
    if (!canSend(screen)) return;
    cancelLoad();
    const { text } = draft;
    const sendId = draft.sendId ?? latest.current.newSendId();
    lastSendIdTried = sendId;
    // Kept before the request leaves, so that a try after a reload is known as the same message.
    saveDraft({ ...draft, sendId });
    change({ phase: 'sending', notice: undefined });

    if (chatId === undefined) {
      const made = await api.createChat();
      if (!made.ok) {
        handleNotSent(made.failure);
        return;
      }
      chatId = made.value;
      saveDraft({ ...draft, chatId });
    }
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
    handleNotSent(failure);
  }

  function handleAccepted(sentTo: string, text: string, sendId: string, replyId: string) {
    forgetSentText(sendId);
    if (!isOnScreen) {
      change({ phase: 'idle' });
      return;
    }
    const isNewChat = draftKey === NEW_CHAT;
    if (isNewChat) moveDraftToMadeChat(sentTo);
    change({
      state: 'loaded',
      messages: [
        ...screen.messages,
        { id: sendId, role: 'user', text, status: null, error: null },
        { id: replyId, role: 'assistant', text: '', status: 'running', error: null },
      ],
      text: draft.text,
    });
    follow(replyId, 0);
    countSent();
    // Last, because the page answers it by changing the chat's address.
    if (isNewChat) latest.current.onChatCreated(sentTo);
  }

  function handleNotSent(failure: Failure) {
    change({ phase: 'idle' });
    // The draft is kept with its sendId, and is looked at when its chat opens again.
    if (!isOnScreen) return;
    if (failure.kind === 'login-ended') {
      latest.current.onLoginEnded();
      return;
    }
    if (failure.kind === 'no-connection') {
      change({ notice: { text: NO_CONNECTION } });
      // The message may have arrived and only its answer was lost.
      load();
      return;
    }
    if (failure.status === 404 && draftKey === NEW_CHAT) forgetMadeChat();
    change({ notice: refusalNotice(failure.sentence) });
  }

  /** Only the loaded chat tells whether a running reply is the cause. */
  async function handleConflict(sentTo: string, sentence: string, sendId: string) {
    const answer = await api.readChat(sentTo);
    change({ phase: 'idle' });
    if (!isOnScreen) return;
    if (answer.ok) showLoaded(sentTo, answer.value);
    else handleNotLoaded(answer.failure);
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
  };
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

function hasReplyEnded(failure: Failure) {
  return failure.kind === 'refused' && (failure.status === 409 || failure.status === 404);
}

function endAnnouncement(status: ReplyEnd['status']): Announcement {
  return status === 'done' ? 'Reply finished' : 'Reply stopped';
}

function shownMessage({ id, role, text, status, error, sendId }: ChatMessage): ShownMessage {
  // A message just sent is known only by its sendId, and must stay the same one after a load.
  return { id: sendId ?? id, role, text, status, error };
}
