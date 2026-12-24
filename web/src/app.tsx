import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useChatAddress } from './chat-address.ts';
import { ChatList, ChatListDrawer, type ChatListView } from './chat-list.tsx';
import { firstWordsOf, ownName } from './chat-name.ts';
import { Frame } from './frame.tsx';
import { Ledge } from './ledge.tsx';
import { type Move, useLoadedChats } from './loaded-chats.ts';
import { reloadOnceForLogin } from './login-ended.ts';
import { MessageList } from './message-list.tsx';
import { ChatState, Message, ReplyStatus } from './messages.tsx';
import { ReplyMarkdown } from './reply-markdown.tsx';
import type {
  Api,
  ChatSummary,
  Drafts,
  Failure,
  Notice,
  OpenReplyStream,
  ShownMessage,
} from './types.ts';
import { useChat } from './use-chat.ts';

// From this width the page has its desktop layout.
const WIDE = '(min-width: 900px)';

// Within this time after a reply's end all its words are on screen.
const LAST_WORDS_MILLISECONDS = 500;

const LOGIN_ENDED: Notice = {
  text: 'Your login has ended.',
  action: { label: 'Log in again', onPress: () => location.reload() },
};

const ARCHIVED = 'This chat is archived. A new message puts it back in the list.';

type AppProps = { api: Api; openReplyStream: OpenReplyStream; drafts: Drafts };

export function App({ api, openReplyStream, drafts }: AppProps) {
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  // Held here, because the column and the drawer show the same view.
  const [listView, setListView] = useState<ChatListView>('chats');
  const login = useEndedLogin();
  const { hideNotice } = login;
  const { chatId, openChat, openNewChat, replaceWithChat, forgetLastChat } = useChatAddress();
  const list = useLoadedChats(api, login.handleEnded);
  const chat = useChat(chatId, {
    api,
    openReplyStream,
    drafts,
    newSendId: () => crypto.randomUUID(),
    onChatCreated(createdChatId) {
      replaceWithChat(createdChatId);
      list.reload();
    },
    onChatListChanged: list.reload,
    onLoginEnded: login.handleEnded,
  });
  const { settleMoves } = list;
  // An archived chat is in no row of the main list, but it still opens by its address.
  const everyListedChat = [...list.chats, ...list.archivedChats];
  const listedChat = everyListedChat.find(({ id }) => id === chatId);
  const statusLine = useStatusLine(chat.chatKey, chat.announcement);

  // The chat whose Put back was pressed, until that has ended.
  const [putBackId, setPutBackId] = useState<string>();
  const putBackEnd = endOfPutBack(
    everyListedChat.find(({ id }) => id === putBackId),
    putBackId ? list.moves[putBackId] : undefined,
  );
  const { say } = statusLine;
  useEffect(() => {
    if (!putBackId || !putBackEnd) return;
    setPutBackId(undefined);
    if (putBackEnd === 'given-up') return;
    if (putBackEnd === 'back') settleMoves();
    if (putBackId !== chatId) return;
    if (putBackEnd === 'back') say('Put back');
    // The button had the focus and is gone. Whoever writes meanwhile keeps the focus.
    if (document.activeElement === document.body) focusMessageList();
  }, [putBackEnd, putBackId, chatId, settleMoves, say]);

  // On a phone the keyboard would cover a reply that is being read.
  useEffect(() => {
    if (window.matchMedia(WIDE).matches) focusMessageField();
  }, []);

  // Back can change the chat while the drawer is open.
  useEffect(() => {
    function leaveChat() {
      setIsDrawerOpen(false);
      hideNotice();
      settleMoves();
    }
    window.addEventListener('popstate', leaveChat);
    return () => window.removeEventListener('popstate', leaveChat);
  }, [hideNotice, settleMoves]);

  useEffect(() => {
    if (chat.state === 'missing') forgetLastChat();
  }, [chat.state, forgetLastChat]);

  // Whatever asks the server again hides the notice of an ended login. A login that is still refused
  // brings it back.
  function reloadList() {
    hideNotice();
    list.reload();
  }

  function openDrawer() {
    setListView('chats');
    setIsDrawerOpen(true);
    reloadList();
  }

  function openListedChat(id: string) {
    hideNotice();
    settleMoves();
    openChat(id);
  }

  function startNewChat() {
    // The drawer gives the focus back as it closes, so it closes first. All of it happens within
    // the press, because an iPhone opens its keyboard only then.
    flushSync(() => {
      setIsDrawerOpen(false);
      hideNotice();
      settleMoves();
      openNewChat();
    });
    focusMessageField();
  }

  function changeText(text: string) {
    hideNotice();
    chat.setText(text);
  }

  function send() {
    hideNotice();
    chat.send();
  }

  function stop() {
    hideNotice();
    chat.stop();
  }

  function retryLoad() {
    hideNotice();
    chat.retryLoad();
  }

  function drawMessage(message: ShownMessage, isLeaving: boolean) {
    return (
      <Message
        key={message.key}
        role={message.role}
        isArriving={chat.arrivingKeys.includes(message.key)}
        isLeaving={isLeaving}
      >
        {message.role === 'user' ? (
          message.text
        ) : (
          <Reply
            message={message}
            connectionLost={chat.connectionLost}
            isStopping={chat.phase === 'stopping'}
            onNewChat={startNewChat}
          />
        )}
      </Message>
    );
  }

  // One list for all of them, so that a message taken back fades out as the element it was.
  function messagesOrState() {
    const drawn = [
      ...chat.messages.map((message) => drawMessage(message, false)),
      ...chat.takenBack.map((message) => drawMessage(message, true)),
    ];
    // A new chat's first message stands there before the server has the chat.
    if (chat.state === 'loaded' || chat.messages.length > 0) return drawn;
    if (chat.state !== 'failed') return [...drawn, emptyChat(chat.state)];
    // The page is about to load anew, so it does not say that the chat failed to.
    return [...drawn, emptyChat(login.isReloading ? 'loading' : 'not-loaded')];
  }

  function emptyChat(state: ComponentProps<typeof ChatState>['state']) {
    return <ChatState key="state" state={state} onRetry={retryLoad} onNewChat={startNewChat} />;
  }

  // Until the list has the chat, its first message names it.
  const firstMessage = chat.messages.find(({ role }) => role === 'user');
  const namedBy = listedChat ?? { title: null, firstWords: firstWordsOf(firstMessage?.text ?? '') };
  // While the page reloads for a new login, no failure is shown.
  let listStatus = list.status;
  if (login.isReloading && listStatus === 'failed') listStatus = 'loading';
  const chatList = (
    <ChatList
      status={listStatus}
      chats={list.chats}
      archivedChats={list.archivedChats}
      view={listView}
      onViewChange={setListView}
      refreshFailed={list.refreshFailed && !login.isReloading}
      openChatId={chatId}
      onOpenChat={openListedChat}
      onNewChat={startNewChat}
      onRetry={reloadList}
    />
  );

  const { putBack } = list;
  const move = listedChat && list.moves[listedChat.id];
  const isArchived = listedChat !== undefined && listedChat.archivedAt !== null;
  // Kept until its words change, because the message box moves for each new notice.
  const archivedNotice = useMemo(() => {
    if (chatId === undefined) return undefined;
    return noticeOfArchivedChat(isArchived, move, login.isReloading, () => {
      hideNotice();
      say('');
      setPutBackId(chatId);
      putBack(chatId);
    });
  }, [chatId, isArchived, move, login.isReloading, hideNotice, say, putBack]);

  return (
    <>
      <Frame
        title={ownName(namedBy)}
        isNewChat={chatId === undefined}
        announcement={statusLine.words}
        chatListColumn={chatList}
        ledge={
          <Ledge
            text={chat.text}
            onTextChange={changeText}
            phase={chat.phase}
            connectionLost={chat.connectionLost}
            canSend={chat.canSend}
            notice={login.notice ?? chat.notice ?? archivedNotice}
            onSend={send}
            onStop={stop}
          />
        }
        onOpenChatList={openDrawer}
        onNewChat={startNewChat}
      >
        <MessageList chatKey={chat.chatKey} sentCount={chat.sentCount}>
          {messagesOrState()}
        </MessageList>
      </Frame>
      <ChatListDrawer open={isDrawerOpen} onClose={() => setIsDrawerOpen(false)}>
        {chatList}
      </ChatListDrawer>
    </>
  );
}

type ReplyProps = {
  message: ShownMessage;
  connectionLost: boolean;
  isStopping: boolean;
  onNewChat(): void;
};

function Reply({ message, connectionLost, isStopping, onNewChat }: ReplyProps) {
  const { text, readLength, status } = message;
  const [hasWords, setHasWords] = useState(false);
  const isRunning = status === 'running';
  const isCutShort = isRunning && (connectionLost || isStopping);
  // Only a reply that ends by itself lets its last words flow.
  const endsAtOnce = isCutShort || (!isRunning && status !== 'done');
  const isEnding = useIsEnding(status === 'done' && !hasWords && readLength < text.length);

  return (
    <>
      {text !== '' && (
        <ReplyMarkdown
          text={text}
          readLength={readLength}
          isArriving={isRunning}
          endsAtOnce={endsAtOnce}
          onShown={setHasWords}
        />
      )}
      <ReplyStatus
        message={message}
        awaitsFirstWord={!hasWords && (isRunning || isEnding)}
        connectionLost={connectionLost}
        onNewChat={onNewChat}
      />
    </>
  );
}

/** A short reply can end before its first word is on screen. One of marks alone never shows a word. */
function useIsEnding(hasEndedUnseen: boolean) {
  const [isOver, setIsOver] = useState(false);
  useEffect(() => {
    if (!hasEndedUnseen) return;
    const timer = setTimeout(() => setIsOver(true), LAST_WORDS_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [hasEndedUnseen]);
  return hasEndedUnseen && !isOver;
}

/** The first refused request reloads the page. Only a login refused after that is told. */
function useEndedLogin() {
  const [state, setState] = useState<'unknown' | 'reloading' | 'ended'>('unknown');
  // Several requests can be refused at once, before the page goes and before it renders.
  const isReloading = useRef(false);

  function handleEnded() {
    if (isReloading.current) return;
    isReloading.current = reloadOnceForLogin();
    setState(isReloading.current ? 'reloading' : 'ended');
  }

  const hideNotice = useCallback(() => {
    setState((before) => (before === 'ended' ? 'unknown' : before));
  }, []);

  return {
    notice: state === 'ended' ? LOGIN_ENDED : undefined,
    isReloading: state === 'reloading',
    handleEnded,
    hideNotice,
  };
}

/** The page has one status line. What the page says stands in it until the chat says something else. */
function useStatusLine(chatKey: string, announcement: string) {
  const [line, setLine] = useState({ chatKey, announcement, words: announcement });
  if (line.chatKey !== chatKey || line.announcement !== announcement) {
    setLine({ chatKey, announcement, words: announcement });
  }
  const say = useCallback((words: string) => setLine((before) => ({ ...before, words })), []);
  return { words: line.words, say };
}

/** How a put back ended, and nothing while it is asked or its failure is shown. */
function endOfPutBack(chat: ChatSummary | undefined, move: Move | undefined) {
  if (move?.step === 'gone') return 'gone';
  if (move?.step === 'asking') return undefined;
  if (chat?.archivedAt === null) return 'back';
  // The owner went on after a failure.
  return move ? undefined : 'given-up';
}

function noticeOfArchivedChat(
  isArchived: boolean,
  move: Move | undefined,
  isReloading: boolean,
  onPutBack: () => void,
): Notice | undefined {
  if (move?.step === 'gone') return { text: 'This chat was already deleted.', tone: 'plain' };
  // The page is about to load anew, so it does not say that the put back failed.
  const isAsked = move?.step === 'asking' || (move?.step === 'failed' && isReloading);
  if (move?.act === 'put-back' && isAsked) {
    const action = { label: 'Put back', onPress: onPutBack, busyWord: 'Putting back' };
    return { text: ARCHIVED, tone: 'plain', action };
  }
  if (!isArchived) return undefined;
  if (move?.act === 'put-back' && move.failure) return notPutBackNotice(move.failure, onPutBack);
  return { text: ARCHIVED, tone: 'plain', action: { label: 'Put back', onPress: onPutBack } };
}

function notPutBackNotice(failure: Failure, onPutBack: () => void): Notice {
  if (failure.kind === 'login-ended') return { text: 'Not put back. Your login has ended.' };
  const action = { label: 'Try again', onPress: onPutBack };
  if (failure.kind === 'no-connection') {
    return { text: 'Not put back: no connection to the server.', action };
  }
  return { text: `Not put back. ${failure.sentence}.`, action };
}

function focusMessageList() {
  document.querySelector<HTMLElement>('.message-list')?.focus();
}

function focusMessageField() {
  document.querySelector<HTMLElement>('.ledge-field')?.focus();
}
