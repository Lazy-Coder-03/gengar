import {
  type ComponentProps,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { focusMessageList, useArchivedNotice, useMovesUnderWay } from './archived-notice.ts';
import { useChatAddress } from './chat-address.ts';
import { ChatList, ChatListDrawer } from './chat-list.tsx';
import { ChatMenu, ChatMenuButton } from './chat-menu.tsx';
import { chatName, firstWordsOf, ownName } from './chat-name.ts';
import { Frame } from './frame.tsx';
import { Ledge } from './ledge.tsx';
import { type Act, type ChatListView, useLoadedChats } from './loaded-chats.ts';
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
  const { listApi, listsReadRef } = useCountedLists(api);
  const list = useLoadedChats(listApi, login.handleEnded);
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
  const { settleMove, reload: reloadChats } = list;
  const { isGone } = chat;
  const isCovered = isDrawerOpen || menu?.isOpen === true;
  const announcement = useHeldBackWhileCovered(chat.announcement, isGone, isCovered);
  const statusLine = useStatusLine(chat.chatKey, announcement);
  // The message box shows one notice, and these come before the archived one.
  const otherNotice = login.notice ?? chat.notice;
  const isOtherNoticeShown = otherNotice !== undefined;
  const pageMoves = useMovesUnderWay(chatId, list, statusLine, isOtherNoticeShown);
  const archivedNotice = useArchivedNotice(
    chatId,
    list,
    pageMoves,
    statusLine.words,
    login.isReloading,
  );

  const { takeOverFromList, begunInList } = pageMoves;
  const { settleViewLeft, settleShownView, settleOnLeavingChat } = useSettledRows(list, {
    listView,
    isDrawerOpen,
    chatId,
    begunInList,
    isOtherNoticeShown,
  });

  const isNoticeUnheard = isOtherNoticeShown || isCovered;
  useDeletedElsewhere(chatId, chat, list, listsReadRef, begunInList, isNoticeUnheard);
  const isGoneSaidByPage = isGone && chat.announcement !== '';
  const spokenByPage = useMemo(() => {
    if (chatId === undefined || !isGoneSaidByPage) return pageMoves.underWay;
    // The page says that this chat is gone, so a list does not say it of a press made there.
    return new Map<string, unknown>(pageMoves.underWay).set(chatId, undefined);
  }, [chatId, isGoneSaidByPage, pageMoves.underWay]);

  // On a phone the keyboard would cover a reply that is being read.
  useEffect(() => {
    if (window.matchMedia(WIDE).matches) focusMessageField();
  }, []);

  // Back can change the chat while the drawer is open.
  useEffect(() => {
    function leaveChat() {
      setIsDrawerOpen(false);
      closeMenu();
      hideNotice();
      settleOnLeavingChat();
      // The column stays in view, and its list is still heard.
      if (isDrawerOpen) takeOverFromList();
    }
    window.addEventListener('popstate', leaveChat);
    return () => window.removeEventListener('popstate', leaveChat);
  }, [closeMenu, hideNotice, settleOnLeavingChat, isDrawerOpen, takeOverFromList]);

  useEffect(() => {
    if (isGone) forgetLastChat();
  }, [isGone, forgetLastChat]);

  // A gone chat that is not announced leaves the line as it was, which may still point to its Undo.
  const { say } = statusLine;
  useEffect(() => {
    if (isGone && !isGoneSaidByPage) say('');
  }, [isGone, isGoneSaidByPage, say]);

  // The list may still have the chat's row.
  useEffect(() => {
    if (isGone) reloadChats();
  }, [isGone, reloadChats]);

  useEffect(() => {
    if (!isGone) return;
    setMenu((before) => {
      const isOfThisChat = before !== undefined && before.chat.id === chatId;
      return isOfThisChat ? { ...before, isOpen: false } : before;
    });
  }, [isGone, chatId]);

  const barFocusRef = useRef<BarFocus>(undefined);
  useEffect(() => {
    const lost = barFocusRef.current;
    if (isGone && lost) focusMessageList(lost.showedRing);
  }, [isGone]);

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
    settleShownView();
    takeOverFromList();
  }

  function showListView(view: ChatListView) {
    settleViewLeft();
    setListView(view);
  }

  function openListedChat(id: string) {
    hideNotice();
    settleOnLeavingChat();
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
      settleOnLeavingChat();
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
    return (
      <ChatState
        key="state"
        state={state}
        isTextGone={chat.isTextGone}
        onRetry={retryLoad}
        onNewChat={startNewChat}
      />
    );
  }

  // An archived chat is in no row of the main list, but it still opens by its address.
  const listedNow = [...list.chats, ...list.archivedChats].find(({ id }) => id === chatId);
  const listedChat = useLastListed(chatId, listedNow);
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
      spokenByPage={spokenByPage}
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
        // The list may still have a chat that is gone.
        title={chat.isGone ? undefined : ownName(namedBy)}
        isNewChat={chatId === undefined}
        announcement={statusLine.words}
        menuButton={
          chatId !== undefined &&
          !chat.isGone && (
            <BarMenuButton
              focusRef={barFocusRef}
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
            takesNothing={chat.isGone}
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

type BarFocus = { showedRing: boolean } | undefined;

type BarMenuButtonProps = ComponentProps<typeof ChatMenuButton> & {
  focusRef: RefObject<BarFocus>;
};

/** A gone chat takes this button away. What it had of the focus is kept, to give to the messages. */
function BarMenuButton({ focusRef, ...button }: BarMenuButtonProps) {
  // React runs what this returns while the button is still in the page.
  useLayoutEffect(() => {
    return () => {
      const focused = document.activeElement;
      focusRef.current = undefined;
      if (!focused?.matches('.frame-bar .chat-menu-button')) return;
      focusRef.current = { showedRing: focused.matches(':focus-visible') };
    };
  }, [focusRef]);
  return <ChatMenuButton {...button} />;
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

type PageState = {
  // The view the list is at, also while its drawer is shut.
  listView: ChatListView;
  isDrawerOpen: boolean;
  chatId: string | undefined;
  // The chats whose latest press was in a list, not on the page.
  begunInList: ReadonlySet<string>;
  // Another notice stands where the message box would tell of the chat's move.
  isOtherNoticeShown: boolean;
};

/**
 * A chat that was moved keeps its place, with an Undo or a failure in its row, until it is
 * settled: then it goes to the list it belongs in. A move without an answer is never settled.
 *
 * - Another view is chosen in the list: the view that is left settles (`settleViewLeft`).
 * - The drawer closes: the view in sight settles (`settleShownView`).
 * - With the list out of sight, `settleShownView` settles only the done moves of the main list. A
 *   failure there, and all of the Archived view, waits to be seen.
 * - The chat on screen is left, by another chat, New chat or the browser's Back: as above, and its
 *   own move settles if it was pressed on the page, because the message box has told how it ended
 *   (`settleOnLeavingChat`). A failure that another notice kept out of the message box stays.
 * - A move of the other view ends, and its chat belongs in the view the list is at: a done one
 *   settles, a failed one goes there with its failure.
 *
 * Two cases are elsewhere: a Put back pressed on the page settles as it ends
 * (`useMovesUnderWay`), and a press on a row's menu settles that row's failure (`openRowMenu`).
 */
function useSettledRows(list: ReturnType<typeof useLoadedChats>, page: PageState) {
  const { chats, archivedChats, moves, settleMoves, settleMove, releaseFailedMove } = list;
  const { listView, isDrawerOpen, chatId, begunInList, isOtherNoticeShown } = page;

  const settleViewLeft = useCallback(() => settleMoves(listView), [listView, settleMoves]);

  const settleShownView = useCallback(() => {
    if (isDrawerOpen || window.matchMedia(WIDE).matches) {
      settleMoves(listView);
      return;
    }
    for (const { id } of chats) {
      if (moves[id]?.step === 'done') settleMove(id);
    }
  }, [isDrawerOpen, listView, chats, moves, settleMoves, settleMove]);

  const settleOnLeavingChat = useCallback(() => {
    settleShownView();
    if (chatId === undefined || begunInList.has(chatId)) return;
    if (isOtherNoticeShown && moves[chatId]?.step === 'failed') return;
    settleMove(chatId);
  }, [settleShownView, chatId, begunInList, isOtherNoticeShown, moves, settleMove]);

  useEffect(() => {
    const isArchivedView = listView === 'archived';
    const otherViewChats = isArchivedView ? chats : archivedChats;
    for (const { id, archivedAt } of otherViewChats) {
      const belongsInThisView = (archivedAt !== null) === isArchivedView;
      if (!belongsInThisView) continue;
      if (moves[id]?.step === 'done') settleMove(id);
      if (moves[id]?.step === 'failed') releaseFailedMove(id);
    }
  }, [listView, chats, archivedChats, moves, settleMove, releaseFailedMove]);

  return { settleViewLeft, settleShownView, settleOnLeavingChat };
}

/** Counts the lists that were read. A move changes the list on screen too, and proves no new one. */
function useCountedLists(api: Api) {
  const listsReadRef = useRef(0);
  const listApi = useMemo<Api>(() => {
    async function listChats() {
      const answer = await api.listChats();
      if (answer.ok) listsReadRef.current += 1;
      return answer;
    }
    return { ...api, listChats };
  }, [api]);
  return { listApi, listsReadRef };
}

/**
 * Another tab can delete the open chat. A list without it, or a move that finds it deleted, makes
 * the page read the chat, and only the answer to that tells whether it is gone.
 */
function useDeletedElsewhere(
  chatId: string | undefined,
  { isGone, readAgain }: ReturnType<typeof useChat>,
  { chats, archivedChats, moves, settleMove }: ReturnType<typeof useLoadedChats>,
  listsReadRef: RefObject<number>,
  begunInList: ReadonlySet<string>,
  isNoticeUnheard: boolean, // another one stands there, or a menu or the drawer covers it
) {
  const step = chatId === undefined ? undefined : moves[chatId]?.step;
  const seen = useRef({ chatId, step, listsRead: 0 });

  useEffect(() => {
    const before = seen.current;
    const listsRead = listsReadRef.current;
    seen.current = { chatId, step, listsRead };
    if (chatId === undefined) return;

    const hasMoveJustGone = step === 'gone' && before.step !== 'gone' && before.chatId === chatId;
    if (hasMoveJustGone) {
      // A list says how a press ended only once, and has said so of a move that was done.
      const isToldByList = begunInList.has(chatId) && before.step !== 'done';
      const isToldByNotice = !begunInList.has(chatId) && !isNoticeUnheard;
      readAgain(isToldByList || isToldByNotice);
      return;
    }
    if (listsRead === before.listsRead) return;
    // A row whose move is gone stands in the list until it is settled.
    const isListed = [...chats, ...archivedChats].some(({ id }) => id === chatId);
    if (!isListed || step === 'gone') readAgain();
  }, [chatId, step, chats, archivedChats, begunInList, isNoticeUnheard, readAgain, listsReadRef]);

  // The word of the move has been said by now, and its row closes.
  useEffect(() => {
    if (isGone && chatId !== undefined && step === 'gone') settleMove(chatId);
  }, [isGone, chatId, step, settleMove]);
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

/**
 * A page behind a menu or the drawer is not heard, so the words of a gone chat wait until the last
 * of them has closed. After that they stand, or a drawer opened later would have them said again.
 */
function useHeldBackWhileCovered(words: string, isGone: boolean, isCovered: boolean) {
  const [isLetOut, setIsLetOut] = useState(false);
  // In an effect, because the drawer closes in one of its own, which runs before this.
  useEffect(() => {
    setIsLetOut((before) => isGone && (before || !isCovered));
  }, [isGone, isCovered]);
  return isGone && !isLetOut ? '' : words;
}

/** The open chat as a list last had it, so that its name stays until a read tells that it is gone. */
function useLastListed(chatId: string | undefined, listedNow: ChatSummary | undefined) {
  const [last, setLast] = useState({ chatId, chat: listedNow });
  const hasNews = listedNow !== undefined && listedNow !== last.chat;
  if (last.chatId !== chatId || hasNews) setLast({ chatId, chat: listedNow });
  return last.chat;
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
