import { type ComponentProps, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useChatAddress } from './chat-address.ts';
import { ChatList, ChatListDrawer } from './chat-list.tsx';
import { Frame } from './frame.tsx';
import { Ledge } from './ledge.tsx';
import { useLoadedChats } from './loaded-chats.ts';
import { reloadOnceForLogin } from './login-ended.ts';
import { MessageList } from './message-list.tsx';
import { ChatState, Message, ReplyStatus } from './messages.tsx';
import { ReplyMarkdown } from './reply-markdown.tsx';
import type { Api, Drafts, Notice, OpenReplyStream, ShownMessage } from './types.ts';
import { useChat } from './use-chat.ts';

// From this width the page has its desktop layout.
const WIDE = '(min-width: 900px)';

// The server cuts the first words of the chat list to this length.
const LONGEST_FIRST_WORDS = 80;

// Within this time after a reply's end all its words are on screen.
const LAST_WORDS_MILLISECONDS = 500;

const LOGIN_ENDED: Notice = {
  text: 'Your login has ended.',
  action: { label: 'Log in again', onPress: () => location.reload() },
};

type AppProps = { api: Api; openReplyStream: OpenReplyStream; drafts: Drafts };

export function App({ api, openReplyStream, drafts }: AppProps) {
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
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

  // On a phone the keyboard would cover a reply that is being read.
  useEffect(() => {
    if (window.matchMedia(WIDE).matches) focusMessageField();
  }, []);

  // Back can change the chat while the drawer is open.
  useEffect(() => {
    function leaveChat() {
      setIsDrawerOpen(false);
      hideNotice();
    }
    window.addEventListener('popstate', leaveChat);
    return () => window.removeEventListener('popstate', leaveChat);
  }, [hideNotice]);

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
    setIsDrawerOpen(true);
    reloadList();
  }

  function openListedChat(id: string) {
    hideNotice();
    openChat(id);
  }

  function startNewChat() {
    // The drawer gives the focus back as it closes, so it closes first. All of it happens within
    // the press, because an iPhone opens its keyboard only then.
    flushSync(() => {
      setIsDrawerOpen(false);
      hideNotice();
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

  const listedChat = list.chats.find(({ id }) => id === chatId);
  // While the page reloads for a new login, no failure is shown.
  let listStatus = list.status;
  if (login.isReloading && listStatus === 'failed') listStatus = 'loading';
  const chatList = (
    <ChatList
      status={listStatus}
      chats={list.chats}
      refreshFailed={list.refreshFailed && !login.isReloading}
      openChatId={chatId}
      onOpenChat={openListedChat}
      onNewChat={startNewChat}
      onRetry={reloadList}
    />
  );

  return (
    <>
      <Frame
        title={listedChat?.firstWords ?? firstWords(chat.messages)}
        isNewChat={chatId === undefined}
        announcement={chat.announcement}
        chatListColumn={chatList}
        ledge={
          <Ledge
            text={chat.text}
            onTextChange={changeText}
            phase={chat.phase}
            connectionLost={chat.connectionLost}
            canSend={chat.canSend}
            notice={login.notice ?? chat.notice}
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

/** The title until the list has the chat, cut as the list does it, so that it does not change then. */
function firstWords(messages: ShownMessage[]) {
  const first = messages.find(({ role }) => role === 'user');
  if (!first) return undefined;
  // The server counts characters, of which an emoji is one with a length of two.
  const characters = [...first.text.slice(0, 2 * LONGEST_FIRST_WORDS)];
  return characters.slice(0, LONGEST_FIRST_WORDS).join('');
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

function focusMessageField() {
  document.querySelector<HTMLElement>('.ledge-field')?.focus();
}
