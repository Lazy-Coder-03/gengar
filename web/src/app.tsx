import { type ComponentProps, useEffect, useRef, useState } from 'react';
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

const LOGIN_ENDED: Notice = {
  text: 'Your login has ended.',
  action: { label: 'Log in again', onPress: () => location.reload() },
};

type AppProps = { api: Api; openReplyStream: OpenReplyStream; drafts: Drafts };

export function App({ api, openReplyStream, drafts }: AppProps) {
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const login = useEndedLogin();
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
    onLoginEnded: login.handleEnded,
  });

  // On a phone the keyboard would cover a reply that is being read.
  useEffect(() => {
    if (window.matchMedia(WIDE).matches) focusMessageField();
  }, []);

  // Back can change the chat while the drawer is open.
  useEffect(() => {
    const closeDrawer = () => setIsDrawerOpen(false);
    window.addEventListener('popstate', closeDrawer);
    return () => window.removeEventListener('popstate', closeDrawer);
  }, []);

  useEffect(() => {
    if (chat.state === 'missing') forgetLastChat();
  }, [chat.state, forgetLastChat]);

  function openDrawer() {
    setIsDrawerOpen(true);
    list.reload();
  }

  function startNewChat() {
    // The drawer gives the focus back as it closes, so it closes first. All of it happens within
    // the press, because an iPhone opens its keyboard only then.
    flushSync(() => {
      setIsDrawerOpen(false);
      openNewChat();
    });
    focusMessageField();
  }

  function changeText(text: string) {
    login.hideNotice();
    chat.setText(text);
  }

  function send() {
    login.hideNotice();
    chat.send();
  }

  function stop() {
    login.hideNotice();
    chat.stop();
  }

  function retryLoad() {
    login.hideNotice();
    chat.retryLoad();
  }

  function messagesOrState() {
    if (chat.state === 'loaded') {
      return chat.messages.map((message) => (
        <Message key={message.id} role={message.role}>
          {message.role === 'user' ? (
            message.text
          ) : (
            <Reply
              message={message}
              connectionLost={chat.connectionLost}
              onNewChat={startNewChat}
            />
          )}
        </Message>
      ));
    }
    if (chat.state !== 'failed') return emptyChat(chat.state);
    // The page is about to load anew, so it does not say that the chat failed to.
    return emptyChat(login.isReloading ? 'loading' : 'not-loaded');
  }

  function emptyChat(state: ComponentProps<typeof ChatState>['state']) {
    return <ChatState state={state} onRetry={retryLoad} onNewChat={startNewChat} />;
  }

  const chatList = (
    <ChatList
      status={list.status}
      chats={list.chats}
      refreshFailed={list.refreshFailed}
      openChatId={chatId}
      onOpenChat={openChat}
      onNewChat={startNewChat}
      onRetry={list.reload}
    />
  );

  return (
    <>
      <Frame
        title={list.chats.find(({ id }) => id === chatId)?.firstWords}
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

type ReplyProps = { message: ShownMessage; connectionLost: boolean; onNewChat(): void };

function Reply({ message, connectionLost, onNewChat }: ReplyProps) {
  return (
    <>
      {message.text !== '' && <ReplyMarkdown text={message.text} />}
      <ReplyStatus message={message} connectionLost={connectionLost} onNewChat={onNewChat} />
    </>
  );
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

  function hideNotice() {
    setState((before) => (before === 'ended' ? 'unknown' : before));
  }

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
