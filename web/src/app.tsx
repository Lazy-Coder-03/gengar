import { type ComponentProps, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useArchivedNotice, useMovesUnderWay } from './archived-notice.ts';
import { useChatAddress } from './chat-address.ts';
import { ChatList, ChatListDrawer, type ChatListView } from './chat-list.tsx';
import { ChatMenu, ChatMenuButton } from './chat-menu.tsx';
import { chatName, firstWordsOf, ownName } from './chat-name.ts';
import { Frame } from './frame.tsx';
import { Ledge } from './ledge.tsx';
import { type Act, useLoadedChats } from './loaded-chats.ts';
import { reloadOnceForLogin } from './login-ended.ts';
import { MessageList } from './message-list.tsx';
import { ChatState, Message, ReplyStatus } from './messages.tsx';
import { ReplyMarkdown } from './reply-markdown.tsx';
import type { Api, ChatSummary, Drafts, Notice, OpenReplyStream, ShownMessage } from './types.ts';
import { useChat } from './use-chat.ts';

// From this width the page has its desktop layout.
const WIDE = '(min-width: 900px)';

// Within this time after a reply's end all its words are on screen.
const LAST_WORDS_MILLISECONDS = 500;

const LOGIN_ENDED: Notice = {
  text: 'Your login has ended.',
  action: { label: 'Log in again', onPress: () => location.reload() },
};

type ChatMenuState = {
  // As the chat was when the menu opened, so that a press does what the owner read.
  chat: ComponentProps<typeof ChatMenu>['chat'];
  isOpen: boolean;
  // Which button opened it: the bar's, or one row of one list.
  opener: string;
  // Archive or Put back, as whoever opened the menu does it.
  moveChat(act: Act): void;
};

// The opener of the bar's menu button. A row's names its list and its chat.
const BAR = 'bar';

type AppProps = { api: Api; openReplyStream: OpenReplyStream; drafts: Drafts };

export function App({ api, openReplyStream, drafts }: AppProps) {
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  // Held here, because the column and the drawer show the same view.
  const [listView, setListView] = useState<ChatListView>('chats');
  // One for the page. It stays after it closes, to be seen leaving.
  const [menu, setMenu] = useState<ChatMenuState>();
  const closeMenu = useCallback(() => {
    setMenu((before) => before && { ...before, isOpen: false });
  }, []);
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
  const { settleMoves, settleMove } = list;
  // A list that is not in view keeps what it has to tell for the next look at it.
  const settleRowsInView = useCallback(() => {
    if (listView === 'chats') settleMoves('chats');
    else if (isDrawerOpen || window.matchMedia(WIDE).matches) settleMoves('archived');
  }, [listView, isDrawerOpen, settleMoves]);
  const statusLine = useStatusLine(chat.chatKey, chat.announcement);
  // The message box shows one notice, and these come before the archived one.
  const otherNotice = login.notice ?? chat.notice;
  const pageMoves = useMovesUnderWay(chatId, list, statusLine, otherNotice !== undefined);
  const archivedNotice = useArchivedNotice(
    chatId,
    list,
    pageMoves,
    statusLine.words,
    login.isReloading,
  );

  // On a phone the keyboard would cover a reply that is being read.
  useEffect(() => {
    if (window.matchMedia(WIDE).matches) focusMessageField();
  }, []);

  const { takeOverFromList } = pageMoves;
  const { archivedChats, moves } = list;
  // The message box has told how a press on the page ended for a chat in the archive, so that is
  // over once the chat is left. A press in the list waits for its row to be seen.
  const { begunInList } = pageMoves;
  const settleOpenArchivedChat = useCallback(() => {
    if (chatId === undefined || begunInList.has(chatId)) return;
    if (archivedChats.some(({ id }) => id === chatId)) settleMove(chatId);
  }, [chatId, begunInList, archivedChats, settleMove]);

  // Back can change the chat while the drawer is open.
  useEffect(() => {
    function leaveChat() {
      setIsDrawerOpen(false);
      closeMenu();
      hideNotice();
      settleRowsInView();
      settleOpenArchivedChat();
      // The column stays in view, and its list is still heard.
      if (isDrawerOpen) takeOverFromList();
    }
    window.addEventListener('popstate', leaveChat);
    return () => window.removeEventListener('popstate', leaveChat);
  }, [
    closeMenu,
    hideNotice,
    settleRowsInView,
    settleOpenArchivedChat,
    isDrawerOpen,
    takeOverFromList,
  ]);

  // A chat that was put back after the Archived view was left has no row there to stay in.
  useEffect(() => {
    if (listView !== 'chats') return;
    for (const { id } of archivedChats) if (moves[id]?.step === 'done') settleMove(id);
  }, [listView, archivedChats, moves, settleMove]);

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

  // An Undo stays until the owner does something else, and closing the drawer is that.
  function closeDrawer() {
    setIsDrawerOpen(false);
    closeMenu();
    settleRowsInView();
    takeOverFromList();
  }

  // The view that is left settles. The other one's rows are yet to be seen.
  function showListView(view: ChatListView) {
    settleMoves(view === 'archived' ? 'chats' : 'archived');
    setListView(view);
  }

  function openListedChat(id: string) {
    hideNotice();
    settleRowsInView();
    settleOpenArchivedChat();
    openChat(id);
  }

  function openBarMenu(id: string) {
    const isArchived = Boolean(listedChat?.archivedAt);
    setMenu({
      chat: { id, name: chatName(namedBy), isArchived },
      isOpen: true,
      opener: BAR,
      moveChat(act) {
        hideNotice();
        pageMoves.press(id, { act });
      },
    });
  }

  function openRowMenu(row: ChatSummary, opener: string, moveChat: (id: string, act: Act) => void) {
    // A press on the row's menu takes its failure away.
    if (list.moves[row.id]?.step === 'failed') settleMove(row.id);
    setMenu({
      chat: { id: row.id, name: chatName(row), isArchived: Boolean(row.archivedAt) },
      isOpen: true,
      opener,
      moveChat: (act) => moveChat(row.id, act),
    });
  }

  function moveFromList(id: string, act: Act) {
    hideNotice();
    pageMoves.pressInList(id, act);
  }

  function startNewChat() {
    // The drawer gives the focus back as it closes, so it closes first. All of it happens within
    // the press, because an iPhone opens its keyboard only then.
    flushSync(() => {
      setIsDrawerOpen(false);
      hideNotice();
      settleRowsInView();
      settleOpenArchivedChat();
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

  // An archived chat is in no row of the main list, but it still opens by its address.
  const listedChat = [...list.chats, ...list.archivedChats].find(({ id }) => id === chatId);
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
      onViewChange={showListView}
      refreshFailed={list.refreshFailed && !login.isReloading}
      openChatId={chatId}
      moves={list.moves}
      spokenByPage={pageMoves.underWay}
      isReloading={login.isReloading}
      menuOpener={menu?.isOpen ? menu.opener : undefined}
      onMove={moveFromList}
      onOpenMenu={openRowMenu}
      onOpenChat={openListedChat}
      onNewChat={startNewChat}
      onRetry={reloadList}
    />
  );

  return (
    <>
      <Frame
        title={ownName(namedBy)}
        isNewChat={chatId === undefined}
        announcement={statusLine.words}
        menuButton={
          chatId !== undefined && (
            <ChatMenuButton
              label="Menu for this chat"
              isOpen={menu?.isOpen === true && menu.opener === BAR}
              onOpen={() => openBarMenu(chatId)}
            />
          )
        }
        chatListColumn={chatList}
        ledge={
          <Ledge
            chatKey={chat.chatKey}
            text={chat.text}
            onTextChange={changeText}
            phase={chat.phase}
            connectionLost={chat.connectionLost}
            canSend={chat.canSend}
            notice={otherNotice ?? archivedNotice}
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
      <ChatListDrawer open={isDrawerOpen} onClose={closeDrawer}>
        {chatList}
      </ChatListDrawer>
      {menu && (
        <ChatMenu
          open={menu.isOpen}
          chat={menu.chat}
          onArchive={() => menu.moveChat('archive')}
          onPutBack={() => menu.moveChat('put-back')}
          onClose={closeMenu}
        />
      )}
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

function focusMessageField() {
  document.querySelector<HTMLElement>('.ledge-field')?.focus();
}
