import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import {
  DELETED_HERE,
  focusMessageList,
  useArchivedNotice,
  useMovesUnderWay,
} from './archived-notice.ts';
import { withBoundedLayout } from './bounded-layout.ts';
import { type RemindersPlace, useChatAddress } from './chat-address.ts';
import type { ChatFigures } from './chat-figures.ts';
import { ChatList, ChatListDrawer, type RowMenuActs } from './chat-list.tsx';
import { ChatMemories } from './chat-memories.tsx';
import { ChatMenu, ChatMenuButton, focusTargetWithoutButton } from './chat-menu.tsx';
import { chatName, firstWordsOf, madeName, nameKey, ownName } from './chat-name.ts';
import { ChosenFiles } from './chosen-files.tsx';
import { waitingCommands } from './command-card-state.ts';
import { CommandList, commandRowId } from './command-list.tsx';
import { COMMANDS, type CommandName, whatSendDoes } from './commands.ts';
import { contextRows } from './context-rows.ts';
import { ContextSheet } from './context-sheet.tsx';
import { DeleteQuestion } from './delete-question.tsx';
import { useFailedRemindersNotice } from './failed-reminders.ts';
import { tokensAbout } from './figure-words.ts';
import { Frame } from './frame.tsx';
import { Ledge } from './ledge.tsx';
import { ContextControl, ModelControl } from './ledge-controls.tsx';
import { useLinkOutOfChat } from './link-out-of-chat.ts';
import { type Act, type ChatListView, useLoadedChats, useReadAtEachLook } from './loaded-chats.ts';
import { reloadOnceForLogin } from './login-ended.ts';
import { loginEndedWords, type TextAtRisk, TextAtRiskNow } from './login-ended-line.tsx';
import { LoopsPage, useLoopsVisit } from './loops-page.tsx';
import type { LoopsApi } from './loops-types.ts';
import { Marker } from './marker.tsx';
import type { MeetingApi } from './meeting-types.ts';
import {
  createVisits,
  forgetMemories,
  forgetMemory,
  MemoriesPage,
  noteChatMade,
  returnToOpened,
  type Visits,
} from './memories-page.tsx';
import type { MemoriesApi } from './memories-types.ts';
import { joinSentences } from './memory-saves.ts';
import { MessageList } from './message-list.tsx';
import { ChatState, Message } from './messages.tsx';
import {
  choiceWords,
  isSameChoice,
  modelName,
  tokensReadAgain,
  useModelChoice,
} from './model-choice.ts';
import { ModelSheet } from './model-sheet.tsx';
import { OneLoop } from './one-loop.tsx';
import { useLoopVisit } from './one-loop-visit.ts';
import { type PageView, useViewSwitch } from './page-views-row.tsx';
import {
  PointList,
  PointsNotLoaded,
  pointListWords,
  SavedLine,
  savedWords,
  useFocusAfterSave,
} from './point-list.tsx';
import type { PushApi } from './push-api.ts';
import { usePush } from './push-device-state.ts';
import { Question } from './question.tsx';
import { useTapOnNotification } from './reminder-notifications-tap.ts';
import { RemindersPage } from './reminders-page.tsx';
import { notDrawnWhileUnseen } from './reminders-page-kept.ts';
import type { RemindersApi } from './reminders-types.ts';
import { Reply, type ReplyChat, type StepExplaining } from './reply.tsx';
import { RunPage } from './run-page.tsx';
import { useRun } from './run-page-read.ts';
import { SentFiles } from './sent-files.tsx';
import { withCodes } from './shown-characters.ts';
import { SKIP_WORDS, SkipQuestion } from './skip-question.tsx';
import { CLEARED_SENTENCE } from './step-words.ts';
import type {
  Api,
  ChatSummary,
  Choice,
  ChosenFile,
  Drafts,
  MemorySave,
  Model,
  Notice,
  OpenReplyStream,
  ShownMessage,
} from './types.ts';
import type { Uploads } from './uploads.ts';
import { useAlwaysAllowedCommands } from './use-always-allowed-commands.ts';
import { type ActName, BOX_NOT_EMPTY, IN_BOX_AGAIN, MOST_FILES, useChat } from './use-chat.ts';
import { useChatDeletion } from './use-chat-deletion.ts';
import { useCommandList } from './use-command-list.ts';
import { bringIntoView, UNCOVERED } from './use-counted-press.ts';
import { useCredit } from './use-credit.ts';
import { useFirstMeeting } from './use-first-meeting.ts';
import { useLateBackup } from './use-late-backup.ts';
import { useLoops } from './use-loops.ts';
import { forgetLeftOut, useMeeting } from './use-meeting.ts';
import { useReminders } from './use-reminders.ts';
import { useSteady } from './use-steady.ts';

// From this width the page has its desktop layout.
const WIDE = '(min-width: 56.25em)';

// Long enough for the browser to draw the empty line. The same words are not heard again without it.
const EMPTY_LINE_MILLISECONDS = 100;

const UPLOAD_LOGIN_ENDED = 'gengar-upload-login-ended';

const LOG_IN_AGAIN = { label: 'Log in again', onPress: () => location.reload() };

const MEETING_OPENED = 'The first meeting has opened. Your other chats are in the chat list.';
// For an owner who has not heard of the meeting yet.
const MEETING_NOT_OPENED =
  'Gengar would like to get to know you: see First meeting in the chat list.';
const MEETING_IN_LIST = 'The first meeting is in the chat list.';

const CLEAR_SENTENCES = [
  'Gengar will no longer know what was said here.',
  'This cannot be undone.',
];

// What `/` offers, the same array at every drawing, or the rows would be drawn anew.
const OFFERED = COMMANDS.map(({ name }) => name);

type ChatMenuState = {
  // As the chat was when the menu opened, so that a press does what the owner read. A menu that opened
  // before a list had the chat takes from it, once, what it could not say yet.
  chat: ComponentProps<typeof ChatMenu>['chat'];
  // Missing where the menu can only say Chat.
  ownName: string | undefined;
  // Missing unless the chat began with files alone.
  madeName: string | undefined;
  // Missing until a list has the chat.
  createdAt: string | undefined;
  isOpen: boolean;
  // Which button opened it: the bar's, or one row of one list.
  opener: string;
  // The bar's title when its own menu opened. Another one would move the button, and with it the menu
  // that stands at it, so it waits until the menu closes.
  barTitle?: string;
  // Archive or Put back, as whoever opened the menu does it.
  moveChat(act: Act): void;
  // Tells of a delete in the list whose row opened the menu. The bar has none.
  tellDeleted?: RowMenuActs['tellDeleted'];
};

// What the question keeps of the menu it was asked in, also after it has closed.
type AskedInMenu = Pick<ChatMenuState, 'ownName' | 'madeName' | 'createdAt' | 'tellDeleted'> & {
  // When the chat was started, where its name does not tell which chat it is.
  startSentence: string | undefined;
  wasDrawerOpen: boolean;
};

// A chat that was deleted here, and whether Delete showed the focus ring when it was pressed.
type DeletedChat = { chatId: string; keptCount: number; showedRing: boolean };

// The question before another model reads a long chat again. It stands as it was asked.
type AskedChange = {
  chatKey: string; // the stay at a chat in which it was asked
  choice: Choice;
  keptModel: Model;
  tokens: number;
  isAtSend: boolean; // the text in the box waits for the answer
  isByCommand: boolean; // as of the sheet it was chosen in
};

// The question before a clear or a compaction. It stands as it was asked.
type AskedAct = {
  chatKey: string; // the stay at a chat in which it was asked
  name: ActName;
  tokens: number | undefined; // what the model holds of the chat, where that is known
};

// The sheet of the message box, and the stay at a chat in which it was opened. `effort` is the sheet
// of the model, started at the effort.
type OpenSheet = {
  kind: 'model' | 'effort' | 'context';
  chatKey: string;
  // Opened from the field, which gets the focus back and does not name the choice as a control does.
  isByCommand: boolean;
};

// A notice that goes at the next change of the message box.
type BoxNotice = {
  chatKey: string; // the stay at a chat that it is for
  isForNewChat: boolean; // each stay at the new chat has a key of its own, and any of them shows it
  // The words and files it was first shown with. Missing until then, because the files that were
  // added at the same press are known only at the next drawing.
  shownWith?: string;
  notice: Notice;
};

// What the page's status line says, for the open chat.
type StatusLine = {
  chatKey: string;
  announcement: string;
  words: string;
  wordsAgain?: string; // the line is empty until it says these once more
  // While the chat is behind another page. What the chat says then waits: its announcement outside of
  // this line, and its other words in `waiting`.
  isHeld: boolean;
  waiting: string;
};

// What of a chat was not sent. Files count first, with or without words.
type Unsent = 'nothing' | 'text' | 'files';

const REMINDERS_AND_LOOPS = 'Reminders and loops';
// Where a chat or the memories are open, for the pages that are kept for a form.
const AWAY: RemindersPlace = {};
const KeptRemindersPage = notDrawnWhileUnseen(RemindersPage);
const KeptLoopsPage = notDrawnWhileUnseen(LoopsPage);
const KeptOneLoop = notDrawnWhileUnseen(OneLoop);
// The opener of the bar's menu button. A row's names its list and its chat.
const BAR = 'bar';

type AppProps = {
  api: Api;
  memoriesApi: MemoriesApi;
  remindersApi: RemindersApi;
  loopsApi: LoopsApi;
  pushApi: PushApi;
  meetingApi: MeetingApi;
  openReplyStream: OpenReplyStream;
  drafts: Drafts;
  // Tells of an ended login through `tellUploadLoginEnded`.
  uploads: Uploads;
};

/** For the uploads, which are made before the app and go on whatever chat is open. */
export function tellUploadLoginEnded() {
  document.dispatchEvent(new Event(UPLOAD_LOGIN_ENDED));
}

export function App(props: AppProps) {
  const { api, memoriesApi, remindersApi, loopsApi, pushApi, meetingApi } = props;
  const { openReplyStream, drafts, uploads } = props;
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  // Held here, because the column and the drawer show the same view.
  const [listView, setListView] = useState<ChatListView>('chats');
  // One for the page. It stays after it closes, to be seen leaving.
  const [menu, setMenu] = useState<ChatMenuState>();
  const closeMenu = useCallback(() => {
    setMenu((before) => before && { ...before, isOpen: false });
  }, []);
  const closeMenuOf = useCallback((id: string) => {
    setMenu((before) => (before?.chat.id === id ? { ...before, isOpen: false } : before));
  }, []);
  const [askedChange, setAskedChange] = useState<AskedChange>();
  const [askedAct, setAskedAct] = useState<AskedAct>();
  const [openSheet, setOpenSheet] = useState<OpenSheet>();
  const [memoriesVisits] = useState(createVisits);
  const holdsTypedText = () => memoriesVisits.keptTexts.size > 0;
  // Of reminders, loops and settings. Several of them can be open at once. The ref has the count as it
  // is at this moment, and the state the one that the words about an ended login are drawn with.
  const openForms = useRef(0);
  const [openFormCount, setOpenFormCount] = useState(0);
  const noteForm = useCallback((isOpen: boolean) => {
    openForms.current += isOpen ? 1 : -1;
    setOpenFormCount(openForms.current);
  }, []);
  const isTextAtRiskNow = () => holdsTypedText() || openForms.current > 0;
  const reminderForms = useFormsOfPage(noteForm);
  const newLoopForm = useFormsOfPage(noteForm);
  const loopForms = useFormsOfLoops(noteForm);
  // A form in sight says itself what a new login drops. Where these words are drawn instead, every form
  // is out of sight.
  const waitingFormCount =
    Number(reminderForms.isAny) + Number(newLoopForm.isAny) + loopForms.loopIds.length;
  const textAtRisk = (): TextAtRisk => ({
    isTyped: holdsTypedText() || openFormCount > waitingFormCount,
    isFormWaiting: waitingFormCount > 0,
  });
  const login = useEndedLogin(loginEndedWords(textAtRisk()), isTextAtRiskNow, () => {
    setAskedChange(undefined);
    setAskedAct(undefined);
    // The notice in the message box says what the sheet cannot, and the sheet would cover it.
    setOpenSheet((before) => (before?.kind === 'context' ? undefined : before));
  });
  const { hideNotice } = login;
  const address = useChatAddress(leaveByHistory);
  const { chatId, openChat, openNewChat, replaceWithChat, replaceWithNewChat } = address;
  const { memories: memoriesPlace, reminders: remindersPlace, forgetLastChat } = address;
  const { loopId, runId } = address.loops ?? {};
  const isAtRun = loopId !== undefined && runId !== undefined;
  const isAtLoop = loopId !== undefined && runId === undefined;
  const isAtLoops = address.loops !== undefined && loopId === undefined;
  let shownView: PageView | undefined;
  if (remindersPlace) shownView = 'reminders';
  if (isAtLoops) shownView = 'loops';
  const views = useViewSwitch(shownView);
  const placeOfLists = remindersPlace ?? address.loops;
  // The chat is still open behind each of them, but nothing of it shows or is heard.
  const isChatBehind =
    memoriesPlace !== undefined || remindersPlace !== undefined || address.loops !== undefined;
  const shownChatId = isChatBehind ? undefined : chatId;
  const chatApi = useMemo(() => forgetsWhatIsUndone(api, memoriesVisits), [api, memoriesVisits]);
  // Once the page is looked at again, the login can have come back in another tab.
  const list = useLoadedChats(api, login.handleEnded, hideNotice);
  const chat = useChat(chatId, {
    api: chatApi,
    openReplyStream,
    drafts,
    uploads,
    newSendId: () => crypto.randomUUID(),
    onChatCreated(createdChatId) {
      replaceWithChat(createdChatId);
      list.reload();
    },
    onNewChatMade(madeChatId) {
      modelChoice.moveNewTo(madeChatId);
      noteChatMade(memoriesVisits, madeChatId);
    },
    onChatListChanged: list.reload,
    onMadeChatGone(goneChatId) {
      if (goneChatId !== chatId) return;
      closeMenuOf(goneChatId);
      replaceWithNewChat();
      list.reload();
    },
    onLoginEnded: login.handleEnded,
    // The question would ask for it a second time.
    onLostActDone: (name) => setAskedAct((before) => (before?.name === name ? undefined : before)),
    onAlwaysAllowed: () => readAlwaysAllowedInView(),
    // A model has read the chat now, or may have, so the owner's yes to that is used up.
    onChoiceSpent: (spentIn, { model }) => modelChoice.endAnswer(spentIn, model),
    sayIn: (saidChatKey, words) => statusLine.sayIn(saidChatKey, words),
  });
  const meeting = useMeeting(chatId, chat.messages, {
    api: meetingApi,
    onLoginEnded: login.handleEnded,
    // The key of a stay at a chat that was opened is the chat's id.
    onNewList: (id, { points }) => statusLine.sayIn(id, pointListWords(points.length)),
    onSaved(id, saved) {
      statusLine.sayIn(id, savedWords(saved));
      chat.readToldSaves();
    },
    onSaveAnswered: () => void firstMeeting.read(),
    onNotSaved: (id, sentence) => statusLine.sayIn(id, sentence),
    onChatChanged: () => chat.readAgain(),
  });
  useFocusAfterSave(meeting.refused, meeting.saved);
  // The chat that a first message was tried in is still the new one, until the message is there.
  const isNewChat = chatId === undefined || chat.state === 'new';
  const modelChoice = useModelChoice(isNewChat ? 'new' : chatId, chat.figures, chat.retryChoice);
  const isBoxShown = !chat.isGone && !isChatBehind;
  const isSheetOpen = openSheet?.chatKey === chat.chatKey && isBoxShown;
  if (openSheet && !isSheetOpen) setOpenSheet(undefined);
  const isModelSheetOpen = isSheetOpen && openSheet.kind !== 'context';
  const isContextSheetOpen = isSheetOpen && openSheet.kind === 'context';
  const credit = useCredit({ api, onLoginEnded: login.handleEnded });
  const lateBackup = useLateBackup(api);
  const reminders = useReminders(remindersApi, remindersPlace, login.handleEnded);
  const run = useRun(loopsApi, address.loops, login.handleEnded);
  const loopVisit = useLoopVisit(loopId, runId);
  const loops = useLoops(loopsApi, address.loops, login.handleEnded);
  const loopsVisit = useLoopsVisit(address.loops !== undefined);
  const push = usePush(pushApi, shownView && placeOfLists, login.handleEnded);
  useCreditReads(credit.read, chat);
  const contextSheetRows = useContextSheetRows(chat.figures, credit, isContextSheetOpen);
  const lastReplyChoice = useLastReplyChoice(chat);
  const isChangeAsked = askedChange?.chatKey === chat.chatKey && isBoxShown;
  if (askedChange && !isChangeAsked) setAskedChange(undefined);
  const isActAsked = askedAct?.chatKey === chat.chatKey && isBoxShown;
  if (askedAct && !isActAsked) setAskedAct(undefined);
  const isFieldFocused = useSyncExternalStore(followFocus, isFocusInField);
  const { onUse } = useSteady({ onUse: runCommand });
  const commandListId = useId();
  const commandList = useCommandList({
    chatKey: chat.chatKey,
    text: chat.text,
    // Before the chat was read a sheet has nothing to show. The notice of an ended login comes first.
    hasFocus: isFieldFocused && chat.figures !== undefined && !chat.isGone && !login.notice,
    offered: OFFERED,
    onUse,
  });
  useWaitUnderCommandList(commandList.isOpen);
  const sendDoes = whatSendDoes(chat.text, commandList.isClosedByEscape, OFFERED);
  const boxNotice = useBoxNotice(chat);
  // One for the page, because the column and the drawer show the same list.
  const alwaysAllowed = useAlwaysAllowedCommands({
    api,
    onLoginEnded: login.handleEnded,
    onGone: () => chat.readAgain(),
  });
  const { read: readAlwaysAllowed } = alwaysAllowed;
  const readAlwaysAllowedInView = useCallback(() => {
    if (listView === 'always-allowed') void readAlwaysAllowed();
  }, [listView, readAlwaysAllowed]);
  useReadAtEachLook(readAlwaysAllowedInView);
  const deletion = useChatDeletion({
    api,
    reloadList,
    onDeleted: leaveDeletedChat,
    onLoginEnded: login.handleEnded,
  });
  const { askedChatId } = deletion;
  const { askedMemories, memoriesState } = deletion;
  const shownDeletionPhase =
    login.isReloading && deletion.phase === 'failed' ? 'deleting' : deletion.phase;
  // This and the sentences stay after the question has closed, as the menu does.
  const [asked, setAsked] = useState<AskedInMenu>();
  const isAskedChatOpen = askedChatId !== undefined && askedChatId === chatId;
  const askedInList = [...list.chats, ...list.archivedChats].find(({ id }) => id === askedChatId);
  const whatElseGoes = useWhatElseGoes(
    chat,
    askedChatId !== undefined && deletion.phase !== 'deleting',
    isAskedChatOpen ? 'open' : askedInList?.hasRunningReply,
  );
  const deleteShowedRingRef = useRef(false);
  const [deletedChat, setDeletedChat] = useState<DeletedChat>();
  const { settleMove, reload: reloadChats } = list;
  const { isGone } = chat;
  const isQuestionOpen = askedChatId !== undefined || isChangeAsked || isActAsked;
  const isDialogOpen = menu?.isOpen === true || isQuestionOpen || isSheetOpen;
  const isCovered = isDrawerOpen || isDialogOpen || isChatBehind;
  const isBoxEmpty = chat.text === '' && chat.files.length === 0;
  const firstMeeting = useFirstMeeting({
    api: meetingApi,
    // The key stays while a new chat gets the address of the chat that its first message makes.
    place: [
      chat.chatKey,
      isChatBehind,
      // A step from the memories to the reminders, a loop or a run leads to another place too.
      remindersPlace !== undefined,
      isAtLoops,
      loopId,
      runId,
      listView,
      isDrawerOpen,
      isDialogOpen,
    ].join(),
    isLoadedAtBareAddress: address.isLoadedAtBareAddress,
    isBoxEmpty,
    onOpen: openMeeting,
    onOpenByItself: openMeetingByItself,
    onNotOpened: (id) => tellWhereMeetingIs(id, MEETING_IN_LIST),
    onNotOpenedByItself: (id) => tellWhereMeetingIs(id, MEETING_NOT_OPENED),
    onLoginEnded: login.handleEnded,
  });
  const announcement = useHeldBackWhileCovered(chat.announcement, isGone, isCovered);
  const statusLine = useStatusLine(chat.chatKey, announcement, isChatBehind);
  const { setCovered } = chat;
  // In an effect, because a drawer or dialog closes in one of its own, which runs before this.
  useEffect(() => setCovered(isCovered), [isCovered, setCovered]);
  useSaidByCommandList(commandList.said, statusLine);
  useSaidOnceFilesAreThere(chat, statusLine);
  const goesAgainNotice = useGoesAgainNotice(
    // Until the chat was read the control names no choice either.
    chat.figures && chat.retryChoice,
    modelChoice.shown,
  );
  // The message box shows one notice, and these come before the archived one.
  // Why a press did nothing, or why files hold a message back, comes before how it goes again.
  const chatNotice =
    chat.blocksSend || chat.notice === BOX_NOT_EMPTY
      ? (chat.notice ?? goesAgainNotice)
      : (goesAgainNotice ?? chat.notice);
  const otherNotice = login.notice ?? boxNotice.shown ?? chatNotice;
  const isOtherNoticeShown = otherNotice !== undefined;
  const pageMoves = useMovesUnderWay(shownChatId, list, statusLine, isOtherNoticeShown);
  const archivedNotice = useArchivedNotice(
    chatId,
    list,
    pageMoves,
    statusLine.words,
    login.isReloading,
  );
  // What a press in this chat brought comes first, as what is told of its move to or from the archive.
  const hasMove = chatId !== undefined && list.moves[chatId] !== undefined;
  const isMoveTold = hasMove && archivedNotice !== undefined;
  const failedRemindersNotice = useFailedRemindersNotice(
    reminders,
    { isHeldBack: isOtherNoticeShown || isMoveTold, isCovered },
    openReminders,
  );

  const { takeOverFromList, begunInList } = pageMoves;
  const { settleViewLeft, settleShownView, settleOnLeavingPage } = useSettledRows(list, {
    listView,
    isDrawerOpen,
    chatId,
    isChatBehind,
    begunInList,
    isOtherNoticeShown,
  });

  const isNoticeUnheard = isOtherNoticeShown || isCovered;
  useDeletedElsewhere(chatId, chat, list, begunInList, isNoticeUnheard);
  const isGoneSaidByPage = isGone && chat.announcement !== '';
  const spokenByPage = useMemo(() => {
    const spoken = new Map<string, unknown>(pageMoves.underWay);
    // The page says that this chat is gone, so a list does not say it of a press made there.
    if (chatId !== undefined && isGoneSaidByPage) spoken.set(chatId, undefined);
    // It says also how a delete ends, and then no list tells of an earlier move of that chat.
    if (askedChatId !== undefined) spoken.set(askedChatId, undefined);
    return spoken;
  }, [chatId, isGoneSaidByPage, askedChatId, pageMoves.underWay]);

  // On a phone the keyboard would cover a reply that is being read.
  useEffect(() => {
    if (window.matchMedia(WIDE).matches) focusMessageField();
  }, []);

  useEffect(() => {
    if (isGone) forgetLastChat();
  }, [isGone, forgetLastChat]);

  // It can be gone without a delete on this device.
  useEffect(() => {
    if (isGone && chatId !== undefined) forgetLeftOut(chatId);
  }, [isGone, chatId]);

  // A gone chat that is not announced leaves the line as it was, which may still point to its Undo.
  const { say } = statusLine;
  useEffect(() => {
    if (isGone && !isGoneSaidByPage) say('');
  }, [isGone, isGoneSaidByPage, say]);

  // The list may still have the chat's row, and it may have been the meeting.
  const { read: readFirstMeeting } = firstMeeting;
  useEffect(() => {
    if (!isGone) return;
    reloadChats();
    void readFirstMeeting();
  }, [isGone, reloadChats, readFirstMeeting]);

  useEffect(() => {
    if (isGone && chatId !== undefined) closeMenuOf(chatId);
  }, [isGone, chatId, closeMenuOf]);

  // A run is a list of messages too, and none of its links is one of the chat behind it.
  const linkOut = useLinkOutOfChat(isAtRun ? `run ${runId}` : chat.chatKey);
  const returnShowsRing = useFocusOnReturn(isChatBehind, linkOut.find);
  const isPageLinkPressed = useRef(false);
  // After the frame has given the focus to what scrolls, and the drawer to what opened it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each step takes the focus once
  useEffect(() => {
    if (!isPageLinkPressed.current) return;
    isPageLinkPressed.current = false;
    document.querySelector<HTMLElement>('.memories-page')?.focus({ focusVisible: false });
  }, [memoriesPlace, remindersPlace]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each step takes the focus once
  useEffect(() => {
    returnToOpened(memoriesVisits);
  }, [memoriesPlace]);
  const lengthsBehind = useLengthsBehindPage(chat.messages, isChatBehind);

  const barFocusRef = useRef<LostFocus>(undefined);
  const controlFocusRef = useRef<LostFocus>(undefined);
  const fileRowFocusRef = useRef<LostFocus>(undefined);
  useEffect(() => {
    const lost = barFocusRef.current ?? controlFocusRef.current ?? fileRowFocusRef.current;
    if (isGone && lost) focusMessageList(lost.showedRing);
  }, [isGone]);

  const finishDelete = useEffectEvent((deleted: DeletedChat) => {
    chat.dropDeletedChat(deleted.chatId);
    const words = deletedWords(deleted.keptCount);
    // The list that it was asked in tells, unless that is out of sight by now.
    const isDrawerAsBefore = asked?.wasDrawerOpen === isDrawerOpen;
    const isListInSight = isDrawerOpen || window.matchMedia(WIDE).matches;
    if (asked?.tellDeleted && isDrawerAsBefore && isListInSight) {
      asked.tellDeleted(words, deleted.showedRing);
      return;
    }
    say(words);
    focusAfterDelete(deleted.showedRing);
  });
  // Once the question has closed: the page behind it takes no focus and is not heard.
  useEffect(() => {
    if (deletedChat) finishDelete(deletedChat);
  }, [deletedChat]);

  // Back can change the chat while the drawer is open.
  function leaveByHistory() {
    setIsDrawerOpen(false);
    closeMenu();
    hideNoticeOfLeftPage();
    settleOnLeavingPage();
    returnShowsRing.current = isRingInPane();
    // The column stays in view, and its list is still heard.
    if (isDrawerOpen) takeOverFromList();
  }

  /** Without a message box nothing can show it, so there it waits for the chat that opens next. */
  function hideNoticeOfLeftPage() {
    if (!isChatBehind) hideNotice();
  }

  // Whatever asks the server again hides the notice of an ended login. A login that is still refused
  // brings it back.
  function reloadList() {
    hideNotice();
    list.reload();
    void firstMeeting.read();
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
    firstMeeting.hideFailure();
    settleShownView();
    takeOverFromList();
  }

  function showListView(view: ChatListView) {
    settleViewLeft();
    setListView(view);
    if (view === 'always-allowed') void alwaysAllowedCommands.read();
  }

  function openListedChat(id: string) {
    linkOut.forget();
    hideNoticeOfLeftPage();
    settleOnLeavingPage();
    openChat(id);
  }

  function pressMeetingRow() {
    hideNotice();
    void firstMeeting.start();
  }

  function openMeeting(id: string) {
    openListedChat(id);
    if (isDrawerOpen) closeDrawer();
    // It can be new, and the list names it.
    list.reload();
  }

  function openMeetingByItself(id: string) {
    // The status line takes words only for the chat that is drawn.
    flushSync(() => openMeeting(id));
    statusLine.sayIn(id, MEETING_OPENED);
  }

  function tellWhereMeetingIs(id: string, text: string) {
    list.reload();
    if (id === shownChatId) return;
    boxNotice.tell({ text, tone: 'plain', isSaidByStatusLine: true });
    statusLine.sayIn(chat.chatKey, text);
  }

  function openMemories() {
    // Where all of them are open already, the press leads nowhere, and no later step is its own.
    isPageLinkPressed.current = !memoriesPlace || 'memoryId' in memoriesPlace;
    hideNoticeOfLeftPage();
    settleOnLeavingPage();
    address.openMemories();
  }

  /** All of them, or the row of one. */
  function openReminders(reminderId?: string) {
    hideNoticeOfLeftPage();
    settleOnLeavingPage();
    if (reminderId !== undefined) {
      // The same arrival as by a tap on its notification, which gives the focus to the row.
      address.openTapped(`/reminders/${reminderId}`);
      return;
    }
    // As at the memories.
    isPageLinkPressed.current = remindersPlace?.reminderId !== undefined || !remindersPlace;
    address.openReminders();
  }

  /** From a line in the chat: all of them, or one. */
  function openLoops(loopId?: string) {
    hideNoticeOfLeftPage();
    settleOnLeavingPage();
    if (loopId === undefined) address.openLoops();
    else address.openLoop(loopId);
  }

  /** From the row over the reminders and the loops. */
  function openView(view: PageView) {
    if (view !== shownView) views.notePress();
    settleOnLeavingPage();
    if (view === 'reminders') address.openReminders();
    else address.openLoops();
  }

  function openTappedPlace(tapped: string) {
    // What lies over the page gives the focus back as it closes, so it closes first.
    flushSync(() => {
      leaveByHistory();
      deletion.keep();
    });
    address.openTapped(tapped);
  }
  useTapOnNotification(openTappedPlace);

  function leaveForChat() {
    returnShowsRing.current = isRingInPane();
    // On the way back from the chat of a memory another chat is behind the memories than at first.
    const openedFrom = memoriesVisits.current?.chatBehind;
    const isListed = [...list.chats, ...list.archivedChats].some(({ id }) => id === openedFrom);
    let target = chatId;
    if (memoriesPlace && (openedFrom === undefined || isListed)) target = openedFrom;
    if (target === undefined) openNewChat();
    else openChat(target);
  }

  function leaveForLoops() {
    returnShowsRing.current = isRingInPane();
    settleOnLeavingPage();
    address.openLoops();
  }

  function leaveForLoop(id: string) {
    returnShowsRing.current = isRingInPane();
    settleOnLeavingPage();
    address.openLoop(id);
  }

  /** The new loop's page stands at the step of its form, so that Back leads to the list. */
  function openNewLoop(id: string) {
    // Back then leads to no row of a loop that was opened before this one.
    loopsVisit.current = undefined;
    settleOnLeavingPage();
    address.openTapped(`/loops/${id}`);
  }

  function openMemory(memoryId: string, options?: { replacesStep: boolean }) {
    if (options?.replacesStep) address.replaceMemories({ memoryId });
    else address.openMemory(memoryId);
  }

  function openChatOfMemory(id: string) {
    returnShowsRing.current = isRingInPane();
    openListedChat(id);
  }

  function openBarMenu(id: string) {
    const isArchived = Boolean(listedChat?.archivedAt);
    setMenu({
      chat: { id, name: chatName(namedBy), isArchived },
      ...namesOf(namedBy),
      createdAt: listedChat?.createdAt,
      isOpen: true,
      opener: BAR,
      barTitle,
      moveChat(act) {
        hideNotice();
        pageMoves.press(id, { act });
      },
    });
  }

  function openRowMenu(row: ChatSummary, opener: string, acts: RowMenuActs) {
    // A press on the row's menu takes its failure away.
    if (list.moves[row.id]?.step === 'failed') settleMove(row.id);
    setMenu({
      chat: { id: row.id, name: chatName(row), isArchived: Boolean(row.archivedAt) },
      ...namesOf(row),
      createdAt: row.createdAt,
      isOpen: true,
      opener,
      moveChat: (act) => acts.moveChat(row.id, act),
      tellDeleted: acts.tellDeleted,
    });
  }

  /**
   * Once, as the question opens or a list first has its chat, and not with each new list, so that the question
   * stands still.
   */
  function startSentenceToTell(id: string, named: Pick<ChatMenuState, 'ownName' | 'createdAt'>) {
    // A chat without a name of its own shares it with no other, and a made name says the start.
    if (named.ownName === undefined) return undefined;
    const everyChat = [...list.chats, ...list.archivedChats];
    const listed = everyChat.find((other) => other.id === id);
    // A list that came after the menu was opened can name the chat in another way.
    const keys = [nameKey(named.ownName)];
    if (listed) keys.push(nameKey(ownName(listed)));
    const otherChats = everyChat.filter((other) => other.id !== id);
    const isNameShared = otherChats.some((other) => keys.includes(nameKey(ownName(other))));
    // The list may have lost the chat since the menu was opened, or have it only since then.
    const createdAt = named.createdAt ?? listed?.createdAt;
    return isNameShared && createdAt ? startSentenceOf(createdAt) : undefined;
  }

  function askToDelete(openedMenu: ChatMenuState) {
    // The open question would go on under another chat's name.
    if (askedChatId !== undefined) return;
    const { chat: menuChat, tellDeleted } = openedMenu;
    setAsked({
      ownName: openedMenu.ownName,
      madeName: openedMenu.madeName,
      createdAt: openedMenu.createdAt,
      startSentence: startSentenceToTell(menuChat.id, openedMenu),
      tellDeleted,
      wasDrawerOpen: isDrawerOpen,
    });
    // The page's line may have told of the delete before, and the same words are not heard again.
    say('');
    setDeletedChat(undefined);
    const listed = [...list.chats, ...list.archivedChats].find(({ id }) => id === menuChat.id);
    // The chat may turn out to be gone before the question's own Delete is pressed.
    deleteShowedRingRef.current = document.querySelector('.chat-menu :focus-visible') !== null;
    whatElseGoes.startAnew(listed?.hasRunningReply === true, unsentIn(menuChat.id));
    deletion.ask(menuChat.id);
    // A reply in a chat that is not open can have begun or ended since the list was read.
    if (menuChat.id !== chatId) list.reload();
  }

  function unsentIn(id: string): Unsent {
    const { text, files = [] } = drafts.read(id);
    // Another tab may be uploading a file for that chat.
    uploads.look(id);
    return unsentOf(text, files.length + uploads.rows(id).length);
  }

  function confirmDelete() {
    hideNotice();
    const ring = '.delete-question-button[data-act="delete"]:focus-visible';
    deleteShowedRingRef.current = document.querySelector(ring) !== null;
    deletion.confirm();
  }

  function readMemoriesAgain() {
    hideNotice();
    deletion.readAgain();
  }

  /** The owner may be at another chat by now, and stays there. */
  function leaveDeletedChat(deletedChatId: string, keptCount: number) {
    list.markDeleted(deletedChatId);
    pageMoves.forget(deletedChatId);
    // Before the address changes, so that nothing finds them any more.
    drafts.clear(deletedChatId);
    drafts.forgetMadeChat(deletedChatId);
    modelChoice.forget(deletedChatId);
    forgetLeftOut(deletedChatId);
    forgetMemories(memoriesVisits);
    void firstMeeting.read();
    if (deletedChatId === chatId) replaceWithNewChat();
    const showedRing = deleteShowedRingRef.current;
    setDeletedChat({ chatId: deletedChatId, keptCount, showedRing });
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
      hideNoticeOfLeftPage();
      settleOnLeavingPage();
      openNewChat();
    });
    focusMessageField();
  }

  function changeText(text: string) {
    hideNotice();
    chat.setText(text);
  }

  function canPressSend() {
    if (sendDoes.kind === 'nothing') return false;
    if (sendDoes.kind === 'text') return chat.canSend;
    return chat.figures !== undefined;
  }

  function pressSend() {
    if (sendDoes.kind === 'command') runCommand(sendDoes.name);
    if (sendDoes.kind === 'words-after') tellWordsAfter(sendDoes.name);
    if (sendDoes.kind === 'text') send();
  }

  function runCommand(name: CommandName) {
    changeText('');
    if (name === 'clear' || name === 'compact') askForAct(name);
    else openSheetOf(name, true);
  }

  /** Nothing is asked where the act cannot be done now, and the message box says why. */
  function askForAct(name: ActName) {
    if (chat.refuseAct(name)) return;
    setAskedAct({ chatKey: chat.chatKey, name, tokens: chat.figures?.contextUse?.tokens });
  }

  function doAct({ name }: AskedAct) {
    setAskedAct(undefined);
    if (name === 'clear') chat.clear();
    else chat.compact();
  }

  function tellWordsAfter(name: CommandName) {
    hideNotice();
    const text = `Not sent. /${name} takes no words after it. To send this as text, start it with a space.`;
    boxNotice.tell({ text });
  }

  function mayAddFile() {
    if (chat.files.length < MOST_FILES) return true;
    hideNotice();
    const text = `Remove a file first. A message takes ${MOST_FILES}.`;
    boxNotice.tell({ text, tone: 'plain' });
    return false;
  }

  /** For the chat in which `Files` was pressed. Another one can be open by now. */
  function addFiles(files: File[]) {
    hideNotice();
    const { added, notAdded } = chat.addFiles(files);
    const addedWords = added === 1 ? '1 file added' : `${added} files added`;
    if (added > 0) statusLine.sayIn(chat.chatKey, addedWords);
    if (notAdded === 0) return;
    const text = `${notAdded} not added. A message takes ${MOST_FILES} files.`;
    boxNotice.tell({ text, tone: 'plain' });
  }

  function removeFile({ key, name }: ChosenFile) {
    hideNotice();
    chat.removeFile(key);
    statusLine.sayIn(chat.chatKey, `${withCodes(name)} removed`);
  }

  function tryFileAgain(key: string) {
    hideNotice();
    chat.tryFileAgain(key);
  }

  function tellWhyNotSent() {
    hideNotice();
    boxNotice.hide();
    chat.tellWhyNotSent();
    showFirstFailedFile();
  }

  function editAgain() {
    hideNotice();
    boxNotice.hide();
    if (!chat.editAgain()) return;
    // The chat's own announcement of the same words is no news the second time.
    statusLine.sayIn(chat.chatKey, IN_BOX_AGAIN);
    // Within the press, or a phone opens no keyboard.
    focusMessageField();
  }

  /** Through the box, so that words that are not sent stay there as those of any message. */
  function skipQuestion() {
    if (chatId === undefined) return;
    changeText(SKIP_WORDS);
    // The same words tried before go again with the choice they had then. When that is another one
    // than the control shows, the box says so, and they wait for Send.
    const { choice: triedChoice } = drafts.read(chatId);
    if (!triedChoice) send();
    else if (isSameChoice(triedChoice, modelChoice.shown)) sendWith(triedChoice);
  }

  function openSheetOf(kind: OpenSheet['kind'], isByCommand: boolean) {
    setOpenSheet({ kind, chatKey: chat.chatKey, isByCommand });
    if (kind === 'context') readCreditAgain();
  }

  function send() {
    const { shown, isAsked } = modelChoice;
    const heldModel = lastReplyChoice?.model ?? chat.figures?.heldModel;
    const tokens = tokensReadAgain(chat.figures, lastReplyChoice, shown.model);
    // The model of a message that goes again is settled.
    const isDue = !chat.retryChoice && !isAsked && tokens !== undefined;
    if (isDue && heldModel) {
      const { chatKey } = chat;
      setAskedChange({
        chatKey,
        choice: shown,
        keptModel: heldModel,
        tokens,
        isAtSend: true,
        isByCommand: false,
      });
      return;
    }
    sendWith(shown);
  }

  function sendWith(choice: Choice) {
    hideNotice();
    if (chat.retryChoice) modelChoice.keepShown();
    chat.send(choice);
  }

  function chooseInSheet(choice: Choice) {
    const { shown, isAsked } = modelChoice;
    const isByCommand = openSheet?.isByCommand === true;
    // Another effort never asks, and an answer given for the model still holds, also while its
    // message is being sent, which can be refused.
    if (choice.model === shown.model) {
      choose(choice, isAsked, isByCommand);
      return;
    }
    const tokens = tokensReadAgain(chat.figures, lastReplyChoice, choice.model);
    if (tokens === undefined) {
      choose(choice, false, isByCommand);
      return;
    }
    const { chatKey } = chat;
    const keptModel = shown.model;
    setAskedChange({ chatKey, choice, keptModel, tokens, isAtSend: false, isByCommand });
  }

  function choose(choice: Choice, isAsked: boolean, isByCommand: boolean) {
    modelChoice.choose(choice, isAsked);
    if (isByCommand) say(`Next message: ${choiceWords(choice)}`);
  }

  function keepModel({ choice, keptModel, isAtSend }: AskedChange) {
    setAskedChange(undefined);
    // At the choice nothing has changed yet.
    if (isAtSend) modelChoice.choose({ ...choice, model: keptModel });
  }

  function changeModel({ choice, isAtSend, isByCommand }: AskedChange) {
    setAskedChange(undefined);
    choose(choice, true, isByCommand);
    if (isAtSend) sendWith(choice);
  }

  function readCreditAgain() {
    hideNotice();
    void credit.read();
  }

  function stop() {
    hideNotice();
    boxNotice.hide();
    chat.stop();
  }

  function retryLoad() {
    hideNotice();
    chat.retryLoad();
  }

  // A press on a card takes the page's notice away before it asks the server, as a press on the
  // ledge does.
  const replyChat: ReplyChat = {
    ...chat,
    decide(commandId, decision) {
      hideNotice();
      chat.decide(commandId, decision);
    },
    askExplanation(commandId) {
      hideNotice();
      chat.askExplanation(commandId);
    },
    retryCommandRead() {
      hideNotice();
      chat.retryCommandRead();
    },
  };

  // Shared by the column and the drawer. Both of its presses ask the server again.
  const alwaysAllowedHandlers = useSteady({
    read() {
      hideNotice();
      return alwaysAllowed.read();
    },
    remove(id: string) {
      hideNotice();
      return alwaysAllowed.remove(id);
    },
  });
  const alwaysAllowedCommands = useMemo(
    () => ({ ...alwaysAllowed, ...alwaysAllowedHandlers }),
    [alwaysAllowed, alwaysAllowedHandlers],
  );
  const listHandlers = useSteady({
    onViewChange: showListView,
    onMove: moveFromList,
    onOpenMenu: openRowMenu,
    onOpenChat: openListedChat,
    onOpenMemories: openMemories,
    onOpenReminders: openReminders,
    onOpenMeeting: pressMeetingRow,
    onNewChat: startNewChat,
    onRetry: reloadList,
  });

  const sheetHandlers = useSteady({
    openModel: () => openSheetOf('model', false),
    openContext: () => openSheetOf('context', false),
    choose: chooseInSheet,
    readCreditAgain,
    close: () => setOpenSheet(undefined),
  });

  const latestGoneAt = useRef(Number.NEGATIVE_INFINITY);
  const linesChangedAt = useRef(Number.NEGATIVE_INFINITY);
  // The second tap of a double tap that closed the drawer is not meant for what was under it.
  useLayoutEffect(() => {
    if (!isDrawerOpen) return;
    return () => {
      linesChangedAt.current = performance.now();
    };
  }, [isDrawerOpen]);
  const { onUndo, onAnswerPin } = useSteady({
    onUndo(save: MemorySave) {
      hideNotice();
      forgetMemory(memoriesVisits, save.memoryId);
      chat.undoSave(save);
    },
    onAnswerPin(save: MemorySave, isPinned: boolean) {
      hideNotice();
      chat.setPinned(save, isPinned);
    },
  });
  const memories = { ...chat.memories, onUndo, onAnswerPin, linesChangedAt };

  const stepExplaining: StepExplaining = {
    ...chat,
    askStepExplanation(stepId) {
      hideNotice();
      chat.askStepExplanation(stepId);
    },
  };

  function drawMessage(message: ShownMessage, isLeaving: boolean) {
    const isLast = message === chat.messages.at(-1);
    const lengthBehind = lengthsBehind.get(message.key);
    const readLength = Math.max(message.readLength, lengthBehind ?? 0);
    if (message.role === 'clear') return <Marker key={message.key} sentence={CLEARED_SENTENCE} />;
    return (
      <Message
        key={message.key}
        role={message.role}
        isArriving={lengthBehind === undefined && chat.arrivingKeys.includes(message.key)}
        isLeaving={isLeaving}
      >
        {message.role === 'user' ? (
          <>
            {message.files.length > 0 && (
              <SentFiles files={message.files} drawingOf={uploads.drawingOf} />
            )}
            {/* Blanks beside files would show as an empty line. */}
            {message.text.trim() !== '' && (
              <p className="messages-words">{withBoundedLayout(message.text)}</p>
            )}
          </>
        ) : (
          <Reply
            message={{ ...message, readLength }}
            chat={replyChat}
            explanations={stepExplaining}
            memories={memories}
            onOpenReminders={openReminders}
            onOpenLoops={openLoops}
            onNewChat={startNewChat}
            onEditAgain={isLast && chat.canEditAgain ? editAgain : undefined}
          />
        )}
      </Message>
    );
  }

  const { onToggleLeftOut, onSavePoints, onRetryPoints } = useSteady({
    onToggleLeftOut: meeting.toggleLeftOut,
    onSavePoints() {
      hideNotice();
      meeting.save();
    },
    onRetryPoints() {
      hideNotice();
      meeting.retry();
    },
  });

  /**
   * The point list, its failure or the line of its save, for the place it has among the messages of a
   * loaded chat.
   */
  function pointListPart() {
    if (chat.messages.length === 0) return [];
    if (meeting.list) {
      const { leftOutIds, isSaving, isReplyUnderWay, refused, notSaved } = meeting;
      return [
        <PointList
          key="point-list"
          points={meeting.list.points}
          leftOutIds={leftOutIds}
          isSaving={isSaving}
          isReplyUnderWay={isReplyUnderWay}
          refused={refused}
          notSaved={notSaved}
          linesChangedAt={linesChangedAt}
          latestGoneAt={latestGoneAt}
          onToggle={onToggleLeftOut}
          onSave={onSavePoints}
        />,
      ];
    }
    if (meeting.saved) {
      return [<SavedLine key="saved" saved={meeting.saved} onOpenMemories={openMemories} />];
    }
    // The page is about to load anew, so it does not say that the points failed to.
    if (!meeting.hasFailed || login.isReloading) return [];
    return [<PointsNotLoaded key="points-not-loaded" onRetry={onRetryPoints} />];
  }

  /** While a chat loads, and once it is gone, there is nothing to skip. */
  function skipPart() {
    if (chat.state !== 'loaded' || !meeting.canSkip) return [];
    return [
      <SkipQuestion
        key="skip"
        // Until the list is read after a reply, it can have brought one that takes this place.
        isShown={isBoxEmpty && chat.phase === 'idle' && !meeting.isReadDue}
        linesChangedAt={linesChangedAt}
        latestGoneAt={latestGoneAt}
        onSkip={skipQuestion}
      />,
    ];
  }

  // One list for all of them, so that a message taken back fades out as the element it was.
  function messagesOrState() {
    const messages = chat.messages.map((message) => drawMessage(message, false));
    const drawn = [
      ...messages.slice(0, meeting.messagesAbove),
      ...pointListPart(),
      ...messages.slice(meeting.messagesAbove),
      ...chat.takenBack.map((message) => drawMessage(message, true)),
      ...skipPart(),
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

  // A chat that loads or is gone has no messages here.
  const waitingCommandIds = waitingCommands(chat.messages).map(({ id }) => id);

  const pointListPlace = meeting.standsUnder
    ? {
        key: meeting.standsUnder,
        points: meeting.list?.points,
        isNew: meeting.isNewList,
        isWaiting: meeting.isWaiting,
        afterPress: meeting.notSaved ?? meeting.refused ?? meeting.saved,
      }
    : undefined;

  // An archived chat is in no row of the main list, but it still opens by its address.
  const listedNow = [...list.chats, ...list.archivedChats].find(({ id }) => id === chatId);
  const listedChat = useLastListed(chatId, listedNow);
  // Until the list has the chat, its first message names it.
  const firstMessage = chat.messages.find(({ role }) => role === 'user');
  const namedBy = listedChat ?? namedByFirstMessage(firstMessage?.text ?? '');
  const barTitle = ownName(namedBy) ?? madeName(namedBy, 'short');
  const isBarMenuOpen = menu?.isOpen === true && menu.opener === BAR;
  if (menu?.isOpen && !menu.createdAt && listedChat?.id === menu.chat.id) {
    const isArchived = Boolean(listedChat.archivedAt);
    const name = isNameless(menu) ? chatName(listedChat) : menu.chat.name;
    setMenu({
      ...menu,
      ...addedByList(menu, listedChat),
      chat: { ...menu.chat, name, isArchived },
    });
  }
  if (asked && !asked.createdAt && askedInList) {
    const added = { ...asked, ...addedByList(asked, askedInList) };
    setAsked({ ...added, startSentence: startSentenceToTell(askedInList.id, added) });
  }
  // While the page reloads for a new login, no failure is shown.
  let listStatus = list.status;
  if (login.isReloading && listStatus === 'failed') listStatus = 'loading';
  const chatList = (
    <ChatList
      status={listStatus}
      chats={list.chats}
      archivedChats={list.archivedChats}
      view={listView}
      alwaysAllowedCommands={alwaysAllowedCommands}
      refreshFailed={list.refreshFailed && !login.isReloading}
      lateBackup={lateBackup}
      openChatId={shownChatId}
      isAtMemories={memoriesPlace !== undefined}
      isAtRemindersOrLoops={placeOfLists !== undefined}
      meetingWords={firstMeeting.words}
      isMeetingStarting={firstMeeting.isStarting}
      hasMeetingFailed={firstMeeting.hasFailed}
      moves={list.moves}
      spokenByPage={spokenByPage}
      isReloading={login.isReloading}
      menuOpener={menu?.isOpen ? menu.opener : undefined}
      {...listHandlers}
    />
  );

  const { markedName } = commandList;
  const commandListParts = {
    element: (
      <CommandList
        id={commandListId}
        rows={commandList.rows}
        markedName={markedName}
        onPressRow={commandList.pressRow}
      />
    ),
    listId: commandListId,
    markedId: markedName && commandRowId(commandListId, markedName),
    pressKey: commandList.pressKey,
  };

  const runPage = isAtRun
    ? {
        name: 'Run',
        heading: run.loopName === undefined ? 'Run' : withCodes(run.loopName),
        isNamedByOwner: true,
        backButton: (
          <button type="button" className="frame-back-to-chat" onClick={() => leaveForLoop(loopId)}>
            Back to loop
          </button>
        ),
      }
    : undefined;
  let listPage: { name: string; heading: string } | undefined;
  if (remindersPlace) listPage = { name: 'Reminders', heading: REMINDERS_AND_LOOPS };
  if (isAtLoops) listPage = { name: 'Loops', heading: REMINDERS_AND_LOOPS };
  if (isAtLoop) listPage = { name: 'Loop', heading: REMINDERS_AND_LOOPS };
  // With a form that is laid aside a page is kept, out of sight, wherever the owner goes.
  const placeOfForms = placeOfLists ?? AWAY;
  const drawsReminders = remindersPlace !== undefined || reminderForms.isAny;
  const drawsLoops = isAtLoops || newLoopForm.isAny;

  return (
    <>
      <Frame
        // The list may still have a chat that is gone.
        title={chat.isGone ? undefined : isBarMenuOpen ? menu.barTitle : barTitle}
        isNewChat={chatId === undefined}
        memories={memoriesPlace}
        page={listPage ?? runPage}
        announcement={statusLine.words}
        menuButton={
          chatId !== undefined &&
          !chat.isGone && (
            <BarMenuButton
              focusRef={barFocusRef}
              label="Menu for this chat"
              isOpen={isBarMenuOpen}
              // The server could answer a delete and a move of one chat in either order.
              isDisabled={list.moves[chatId]?.step === 'asking'}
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
            canSend={canPressSend()}
            notice={otherNotice ?? failedRemindersNotice ?? archivedNotice}
            takesNothing={chat.isGone}
            controls={
              !chat.isGone && (
                <LedgeControls focusRef={controlFocusRef}>
                  <ModelControl
                    choice={chat.figures && modelChoice.shown}
                    isOpen={isModelSheetOpen}
                    onOpen={sheetHandlers.openModel}
                  />
                  <ContextControl
                    figures={chat.figures}
                    isOpen={isContextSheetOpen}
                    onOpen={sheetHandlers.openContext}
                  />
                </LedgeControls>
              )
            }
            commandList={commandList.isOpen ? commandListParts : undefined}
            files={{
              chosen: chat.files,
              rows: (
                <FileRows
                  key={chat.chatKey}
                  focusRef={fileRowFocusRef}
                  files={chat.files}
                  onRemove={removeFile}
                  onTryAgain={tryFileAgain}
                />
              ),
              isLoaded: chat.figures !== undefined,
              // A command goes without the files and leaves them in the box.
              blocksSend: chat.blocksSend && sendDoes.kind === 'text',
              mayAdd: mayAddFile,
              add: addFiles,
              tellWhyNotSent,
            }}
            onSend={pressSend}
            onStop={stop}
          />
        }
        onOpenChatList={openDrawer}
        onNewChat={startNewChat}
        onBackToChat={leaveForChat}
      >
        {memoriesPlace && (
          <TextAtRiskNow value={textAtRisk}>
            <MemoriesPage
              place={memoriesPlace}
              visits={memoriesVisits}
              chatId={chatId}
              api={memoriesApi}
              chats={[...list.chats, ...list.archivedChats]}
              areChatsLoading={listStatus === 'loading'}
              isReloading={login.isReloading}
              hasLoginEnded={login.notice !== undefined}
              say={statusLine.say}
              takeBack={statusLine.takeBack}
              onLoginEnded={login.handleEnded}
              onOpenAll={(view) => address.replaceMemories({ view: view ?? 'auto' })}
              onOpenMemory={openMemory}
              onOpenChat={openChatOfMemory}
            />
          </TextAtRiskNow>
        )}
        {!isChatBehind && (
          <MessageList
            chatKey={chat.chatKey}
            sentCount={chat.sentCount}
            waitingCommandIds={waitingCommandIds}
            memories={chat.memories}
            linesChangedAt={linesChangedAt}
            latestGoneAt={latestGoneAt}
            pointList={pointListPlace}
            onPointListMove={meeting.moveToPlace}
          >
            {messagesOrState()}
          </MessageList>
        )}
        {/* Last, since one of them can be there out of sight while another page is open. */}
        <TextAtRiskNow value={textAtRisk}>
          {drawsReminders && (
            <KeptRemindersPage
              place={placeOfForms}
              isInSight={shownView === 'reminders'}
              isSwitched={views.isSwitched}
              onOpenView={openView}
              api={remindersApi}
              push={push}
              list={reminders.list}
              listedAt={reminders.listedAt}
              failedAt={reminders.failedAt}
              problem={reminders.problem}
              isReloading={login.isReloading}
              onRetry={reminders.retry}
              readAgain={reminders.readAgain}
              readAfterChange={reminders.readAfterChange}
              say={statusLine.say}
              takeBack={statusLine.takeBack}
              noteForm={reminderForms.note}
              noteSetting={noteForm}
              hasLoginEnded={login.notice !== undefined}
              formStep={address.formStep}
            />
          )}
          {drawsLoops && (
            <KeptLoopsPage
              place={placeOfForms}
              isInSight={isAtLoops}
              isSwitched={views.isSwitched}
              onOpenView={openView}
              push={push}
              list={loops.list}
              problem={loops.problem}
              onRetry={loops.retry}
              readAgain={loops.readAgain}
              api={loopsApi}
              creditUsd={credit.credit?.sizeUsd}
              isReloading={login.isReloading}
              hasLoginEnded={login.notice !== undefined}
              visit={loopsVisit}
              noteForm={noteForm}
              noteNewLoopForm={newLoopForm.note}
              formStep={address.formStep}
              say={statusLine.say}
              takeBack={statusLine.takeBack}
              onLoginEnded={login.handleEnded}
              onOpenLoop={(id) => address.openLoop(id)}
              onOpenNewLoop={openNewLoop}
            />
          )}
          {loopsToDraw(loopForms.loopIds, isAtLoop ? loopId : undefined).map((id) => (
            <KeptOneLoop
              key={id}
              loopId={id}
              place={placeOfForms}
              isInSight={isAtLoop && id === loopId}
              api={loopsApi}
              isReloading={login.isReloading}
              hasLoginEnded={login.notice !== undefined}
              visit={loopVisit}
              noteForm={loopForms.note}
              formStep={address.formStep}
              say={statusLine.say}
              takeBack={statusLine.takeBack}
              onLoginEnded={login.handleEnded}
              onOpenLoops={leaveForLoops}
              onOpenRun={(openedRunId) => address.openRun(id, openedRunId)}
            />
          ))}
          {isAtRun && (
            <RunPage
              key={`${loopId}/${runId}`}
              loopId={loopId}
              runId={runId}
              read={run}
              loopsApi={loopsApi}
              api={api}
              openReplyStream={openReplyStream}
              drafts={drafts}
              isReloading={login.isReloading}
              hasLoginEnded={login.notice !== undefined}
              say={statusLine.say}
              takeBack={statusLine.takeBack}
              onLoginEnded={login.handleEnded}
              onAsk={hideNotice}
              onAlwaysAllowed={readAlwaysAllowedInView}
            />
          )}
        </TextAtRiskNow>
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
          onDelete={() => askToDelete(menu)}
          onClose={closeMenu}
        />
      )}
      <DeleteQuestion
        open={askedChatId !== undefined}
        name={asked?.ownName}
        madeName={asked?.madeName}
        startSentence={asked?.startSentence}
        extraSentences={whatElseGoes.sentences}
        // The page is about to load anew, so it does not say that the delete or the read failed.
        phase={shownDeletionPhase}
        failureSentence={deletion.failureSentence}
        failureNumber={deletion.failureNumber}
        memories={login.isReloading && memoriesState === 'not-loaded' ? 'reading' : memoriesState}
        listWords={deletion.listWords}
        isPaused={deletion.isPaused}
        isGone={deletion.isGone}
        closesBeside={deletion.isGone || !askedMemories?.keptIds.size}
        keepWord={deletion.keepWord}
        // After a delete `finishDelete` moves the focus, and knows whether to show the ring.
        focusAfterClose={() => (deletedChat ? null : focusTargetAfterKeep())}
        onDelete={confirmDelete}
        onKeep={deletion.keep}
        onReadAgain={readMemoriesAgain}
      >
        {askedMemories && (
          <ChatMemories
            lists={askedMemories.lists}
            keptIds={askedMemories.keptIds}
            newIds={askedMemories.newIds}
            canPress={shownDeletionPhase !== 'deleting' && deletion.canChoose}
            isGone={deletion.isGone}
            onToggleKept={deletion.toggleKept}
          />
        )}
      </DeleteQuestion>
      <ModelSheet
        open={isModelSheetOpen}
        choice={modelChoice.shown}
        startAt={openSheet?.kind === 'effort' ? 'effort' : 'model'}
        onChoose={sheetHandlers.choose}
        onClose={sheetHandlers.close}
        focusAfterClose={focusTargetWithoutButton}
      />
      {contextSheetRows && (
        <ContextSheet
          open={isContextSheetOpen}
          parts={contextSheetRows.parts}
          canTryAgain={contextSheetRows.canTryAgain}
          isAsking={credit.state === 'loading'}
          onTryAgain={sheetHandlers.readCreditAgain}
          onClose={sheetHandlers.close}
          focusAfterClose={focusTargetWithoutButton}
        />
      )}
      {askedChange && (
        <ModelQuestion
          asked={askedChange}
          onKeep={() => keepModel(askedChange)}
          onUse={() => changeModel(askedChange)}
        />
      )}
      {askedAct && (
        <ActQuestion
          asked={askedAct}
          onCancel={() => setAskedAct(undefined)}
          onAct={() => doAct(askedAct)}
        />
      )}
    </>
  );
}

function namesOf(chat: Parameters<typeof ownName>[0]) {
  return { ownName: ownName(chat), madeName: madeName(chat, 'long') };
}

type Names = Pick<ChatMenuState, 'ownName' | 'madeName'>;

function isNameless(shown: Names) {
  return shown.ownName === undefined && shown.madeName === undefined;
}

/** What a list tells of a chat that was shown before the list had it. A name already read stays. */
function addedByList(shown: Names, listed: ChatSummary) {
  const names = isNameless(shown) ? namesOf(listed) : undefined;
  return { ...names, createdAt: listed.createdAt };
}

/** What names a chat that no list has yet. Only the list tells that it began with files alone. */
function namedByFirstMessage(text: string) {
  // Blanks that went with files would head the chat with nothing to see.
  const firstWords = text.trim() === '' ? '' : firstWordsOf(text);
  return { title: null, firstWords, beganWithFilesAlone: false, createdAt: '' };
}

type ModelQuestionProps = { asked: AskedChange; onKeep(): void; onUse(): void };

function ModelQuestion({ asked, onKeep, onUse }: ModelQuestionProps) {
  const name = modelName(asked.choice.model);
  const tokens = tokensAbout(asked.tokens);
  return (
    <Question
      open
      heading={`Change to ${name}?`}
      sentences={[
        `${name} has to read the whole chat again at full price, about ${tokens} tokens.`,
        'This happens once, with your next message.',
      ]}
      keepLabel={`Keep ${modelName(asked.keptModel)}`}
      actLabel={`Use ${name}`}
      onKeep={onKeep}
      onAct={onUse}
      focusAfterClose={focusTargetWithoutButton}
    />
  );
}

type ActQuestionProps = { asked: AskedAct; onCancel(): void; onAct(): void };

function ActQuestion({ asked, onCancel, onAct }: ActQuestionProps) {
  const isClear = asked.name === 'clear';
  return (
    <Question
      open
      heading={isClear ? 'Clear this chat?' : 'Compact this chat?'}
      sentences={isClear ? CLEAR_SENTENCES : compactSentences(asked.tokens)}
      aside="The messages stay on this page."
      keepLabel="Cancel"
      actLabel={isClear ? 'Clear' : 'Compact'}
      onKeep={onCancel}
      onAct={onAct}
      focusAfterClose={focusTargetWithoutButton}
    />
  );
}

function compactSentences(tokens: number | undefined) {
  const size = tokens === undefined ? '' : `, about ${tokensAbout(tokens)} tokens,`;
  return [
    `Gengar reads the chat${size} and goes on from a summary.`,
    'This costs credit, as a message does.',
  ];
}

type LostFocus = { showedRing: boolean } | undefined;

type BarMenuButtonProps = ComponentProps<typeof ChatMenuButton> & {
  focusRef: RefObject<LostFocus>;
};

function BarMenuButton({ focusRef, ...button }: BarMenuButtonProps) {
  useLostFocus(focusRef, '.frame-bar .chat-menu-button');
  return <ChatMenuButton {...button} />;
}

type LedgeControlsProps = { focusRef: RefObject<LostFocus>; children: ReactNode };

function LedgeControls({ focusRef, children }: LedgeControlsProps) {
  useLostFocus(focusRef, '.ledge-controls button, button.ledge-files');
  return children;
}

type FileRowsProps = {
  focusRef: RefObject<LostFocus>;
  files: ChosenFile[];
  onRemove(file: ChosenFile): void;
  onTryAgain(key: string): void;
};

function FileRows({ focusRef, files, onRemove, onTryAgain }: FileRowsProps) {
  useLostFocus(focusRef, '.chosen-files button');

  function remove(key: string) {
    const file = files.find((each) => each.key === key);
    if (file) onRemove(file);
  }

  return (
    <ChosenFiles
      files={files}
      onRemove={remove}
      onTryAgain={onTryAgain}
      onLastRemoved={focusFilesControl}
    />
  );
}

/** A gone chat takes a button away. What it had of the focus is kept, to give to the messages. */
function useLostFocus(focusRef: RefObject<LostFocus>, selector: string) {
  // React runs what this returns while the button is still in the page.
  useLayoutEffect(() => {
    return () => {
      const focused = document.activeElement;
      focusRef.current = undefined;
      if (!focused?.matches(selector)) return;
      focusRef.current = { showedRing: focused.matches(':focus-visible') };
    };
  }, [focusRef, selector]);
}

type PageState = {
  // The view the list is at, also while its drawer is shut.
  listView: ChatListView;
  isDrawerOpen: boolean;
  chatId: string | undefined;
  // The chat is open behind another page, and its message box is out of sight.
  isChatBehind: boolean;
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
 *   (`settleOnLeavingPage`). A failure that another notice kept out of the message box stays.
 * - While another page stands over the chat, a failure of that chat stays in every case above: its
 *   message box has yet to tell of it.
 * - A move of the other view ends, and its chat belongs in the view the list is at: a done one
 *   settles, a failed one goes there with its failure.
 *
 * The always allowed commands stand in the place of the main list, and count as that view with the
 * list out of sight: what is done there settles, and a failure waits.
 *
 * Two cases are elsewhere: a Put back pressed on the page settles as it ends
 * (`useMovesUnderWay`), and a press on a row's menu settles that row's failure (`openRowMenu`).
 */
function useSettledRows(list: ReturnType<typeof useLoadedChats>, page: PageState) {
  const { chats, archivedChats, moves, settleMoves, settleMove, releaseFailedMove } = list;
  const { listView, isDrawerOpen, chatId, isChatBehind, begunInList, isOtherNoticeShown } = page;

  const settleViewLeft = useCallback(() => {
    // No failure settles under the always allowed commands, so none of the chat behind does.
    if (!isChatBehind || listView === 'always-allowed') {
      settleMoves(listView);
      return;
    }
    const rows = listView === 'archived' ? archivedChats : chats;
    for (const { id } of rows) {
      if (id !== chatId) settleMove(id);
    }
  }, [isChatBehind, listView, chatId, chats, archivedChats, settleMoves, settleMove]);

  const settleShownView = useCallback(() => {
    if (isDrawerOpen || window.matchMedia(WIDE).matches) {
      settleViewLeft();
      return;
    }
    for (const { id } of chats) {
      if (moves[id]?.step === 'done') settleMove(id);
    }
  }, [isDrawerOpen, chats, moves, settleViewLeft, settleMove]);

  const settleOnLeavingPage = useCallback(() => {
    settleShownView();
    if (isChatBehind || chatId === undefined || begunInList.has(chatId)) return;
    if (isOtherNoticeShown && moves[chatId]?.step === 'failed') return;
    settleMove(chatId);
  }, [settleShownView, isChatBehind, chatId, begunInList, isOtherNoticeShown, moves, settleMove]);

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

  return { settleViewLeft, settleShownView, settleOnLeavingPage };
}

/**
 * Another tab can delete the open chat. A list without it, or a move that finds it deleted, makes
 * the page read the chat, and only the answer to that tells whether it is gone.
 */
function useDeletedElsewhere(
  chatId: string | undefined,
  { isGone, readAgain }: ReturnType<typeof useChat>,
  { chats, archivedChats, moves, listsRead, settleMove }: ReturnType<typeof useLoadedChats>,
  begunInList: ReadonlySet<string>,
  isNoticeUnheard: boolean, // another one stands there, or a menu or the drawer covers it
) {
  const step = chatId === undefined ? undefined : moves[chatId]?.step;
  const seen = useRef({ chatId, step, listsRead: 0 });

  useEffect(() => {
    const before = seen.current;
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
  }, [chatId, step, chats, archivedChats, listsRead, begunInList, isNoticeUnheard, readAgain]);

  // The word of the move has been said by now, and its row closes.
  useEffect(() => {
    if (isGone && chatId !== undefined && step === 'gone') settleMove(chatId);
  }, [isGone, chatId, step, settleMove]);
}

/**
 * The same requests. What the memories read before the undo was stored is forgotten once it has
 * answered. It can be stored without an answer, so each one counts.
 */
function forgetsWhatIsUndone(api: Api, visits: Visits): Api {
  return {
    ...api,
    async undoMemorySave(memoryId, saveId) {
      const answer = await api.undoMemorySave(memoryId, saveId);
      forgetMemory(visits, memoryId);
      return answer;
    },
  };
}

/** Whether a page that stays for its forms has any, which `note` tells the app as well. */
function useFormsOfPage(noteForm: (isOpen: boolean) => void) {
  const [isAny, setIsAny] = useState(false);
  const note = useCallback(
    (isOpen: boolean) => {
      setIsAny(isOpen);
      noteForm(isOpen);
    },
    [noteForm],
  );
  return { isAny, note };
}

/** The same for the pages of loops, which have a form each. */
function useFormsOfLoops(noteForm: (isOpen: boolean) => void) {
  const [loopIds, setLoopIds] = useState<string[]>([]);
  const note = useCallback(
    (isOpen: boolean, id: string) => {
      setLoopIds((before) => (isOpen ? [...before, id] : before.filter((one) => one !== id)));
      noteForm(isOpen);
    },
    [noteForm],
  );
  return { loopIds, note };
}

/**
 * The loop on show, and those that are kept for their forms. Always in the same order, since a page
 * that changes its place among them would lose its focus and how far it was scrolled.
 */
function loopsToDraw(idsWithForm: string[], shownId: string | undefined): string[] {
  const ids = shownId === undefined ? idsWithForm : [...idsWithForm, shownId];
  return [...new Set(ids)].sort();
}

/**
 * The first refused request reloads the page. A login refused after that is told, and so is one
 * that ends over a typed text, which a reload would drop.
 */
function useEndedLogin(
  words: string, // as of the last drawing. What was typed can have been saved or dropped since
  isTextAtRiskNow: () => boolean, // read as it is at this moment
  onEnded: () => void,
) {
  const [state, setState] = useState<'unknown' | 'reloading' | 'ended'>('unknown');
  // Several requests can be refused at once, before the page goes and before it renders.
  const isReloading = useRef(false);

  function handleEnded() {
    if (isReloading.current) return;
    onEnded();
    isReloading.current = !isTextAtRiskNow() && reloadOnceForLogin();
    setState(isReloading.current ? 'reloading' : 'ended');
  }

  const takeFromUploads = useEffectEvent(handleEnded);
  useEffect(() => {
    const take = () => takeFromUploads();
    document.addEventListener(UPLOAD_LOGIN_ENDED, take);
    return () => document.removeEventListener(UPLOAD_LOGIN_ENDED, take);
  }, []);

  const ended = useMemo<Notice>(() => ({ text: words, action: LOG_IN_AGAIN }), [words]);

  const hideNotice = useCallback(() => {
    setState((before) => (before === 'ended' ? 'unknown' : before));
  }, []);

  return {
    notice: state === 'ended' ? ended : undefined,
    isReloading: state === 'reloading',
    handleEnded,
    hideNotice,
  };
}

/**
 * The choice of the last reply sent from here, also after its end, until the chat is read again:
 * only that read tells which model has the chat now.
 */
function useLastReplyChoice({ phase, replyChoice, figures }: ReturnType<typeof useChat>) {
  const [last, setLast] = useState({ choice: replyChoice, figures });
  // A message that is still being sent can be refused, and then no model has read it.
  const isAccepted = phase !== 'sending';
  const hasNews = last.choice !== replyChoice || last.figures !== figures;
  if (isAccepted && replyChoice && hasNews) setLast({ choice: replyChoice, figures });
  if (replyChoice) return replyChoice;
  return last.figures === figures ? last.choice : undefined;
}

/** Reads the credit as the page opens and after the end of each reply, which has cost something. */
function useCreditReads(read: () => Promise<void>, { phase, chatKey }: ReturnType<typeof useChat>) {
  useEffect(() => void read(), [read]);

  const isReplyRunning = phase === 'running' || phase === 'stopping';
  const seen = useRef({ chatKey, isReplyRunning });
  useEffect(() => {
    const before = seen.current;
    seen.current = { chatKey, isReplyRunning };
    // A reply that was left behind in another chat runs on.
    const hasEnded = before.isReplyRunning && !isReplyRunning && before.chatKey === chatKey;
    if (hasEnded) void read();
  }, [chatKey, isReplyRunning, read]);
}

/**
 * What the sheet of context and cost says, undefined until it is first opened. It leaves with the
 * figures it had, as the page may be at another chat by then.
 */
function useContextSheetRows(
  figures: ChatFigures | undefined,
  credit: ReturnType<typeof useCredit>,
  isOpen: boolean,
) {
  const [shown, setShown] = useState<ChatFigures>();
  if (isOpen && shown !== figures) setShown(figures);
  return useMemo(() => shown && contextRows({ figures: shown, credit }), [shown, credit]);
}

/** For words that go again, as they may have arrived, with another choice than the shown one. */
function useGoesAgainNotice(retryChoice: Choice | undefined, shown: Choice): Notice | undefined {
  const goesWithAnother = retryChoice !== undefined && !isSameChoice(retryChoice, shown);
  const text = goesWithAnother
    ? `This message goes again with ${choiceWords(retryChoice)}. ${choiceWords(shown)} counts from the next one.`
    : undefined;
  // One object for as long as the words stay, because the message box sees another as a new notice.
  return useMemo(() => (text === undefined ? undefined : { text, tone: 'plain' }), [text]);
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

/**
 * What else is deleted with the chat that is asked about. `startAnew` begins a question with what is
 * known of a chat that is not open. While `isTold` is false, with no question or while it deletes, it
 * stays as it was last. `asked` is 'open' for the open chat. For another one it says whether a reply
 * runs there, as the list was last read, and is undefined when the list no longer has the chat.
 */
function useWhatElseGoes(
  chat: ReturnType<typeof useChat>,
  isTold: boolean,
  asked: 'open' | boolean | undefined,
) {
  const isOpenChatBusy = chat.phase !== 'idle';
  // What the new chat holds can stand in the chat made for it, and stays when that one is deleted.
  const openChatUnsent = chat.state === 'new' ? 'nothing' : unsentOf(chat.text, chat.files.length);
  const [last, setLast] = useState({ isReplyRunning: isOpenChatBusy, unsent: openChatUnsent });
  const isReplyRunning = asked === 'open' ? isOpenChatBusy : (asked ?? last.isReplyRunning);
  const unsent = asked === 'open' ? openChatUnsent : last.unsent;
  const hasNews = last.isReplyRunning !== isReplyRunning || last.unsent !== unsent;
  if (isTold && hasNews) setLast({ isReplyRunning, unsent });

  const sentences: string[] = [];
  if (last.isReplyRunning) sentences.push('The reply that is running is stopped first.');
  if (last.unsent === 'text') sentences.push('The text you have not sent goes too.');
  if (last.unsent === 'files') sentences.push('What you have not sent goes too.');
  const startAnew = (hasRunningReply: boolean, unsentThere: Unsent) =>
    setLast({ isReplyRunning: hasRunningReply, unsent: unsentThere });
  return { sentences, startAnew };
}

function deletedWords(keptCount: number): string {
  if (keptCount === 0) return DELETED_HERE;
  return `${DELETED_HERE}, ${keptCount} ${keptCount === 1 ? 'memory' : 'memories'} kept`;
}

function unsentOf(text: string, fileCount: number): Unsent {
  if (fileCount > 0) return 'files';
  return text.trim() === '' ? 'nothing' : 'text';
}

/** One at a time: a later one takes the place of the one before. */
function useBoxNotice({ chatKey, state, text, files }: ReturnType<typeof useChat>) {
  const [told, setTold] = useState<BoxNotice>();
  const box = JSON.stringify([text, ...files.map(({ key }) => key)]);
  const isNewChat = state === 'new';
  const isForThisChat = told?.chatKey === chatKey || (told?.isForNewChat === true && isNewChat);
  if (told && isForThisChat && told.shownWith === undefined) setTold({ ...told, shownWith: box });
  const isBoxAsShown = isForThisChat && (told.shownWith ?? box) === box;
  // One for a chat that was left before it was shown waits until that chat is open again.
  const isOver = told?.shownWith !== undefined && !isBoxAsShown;
  if (isOver) setTold(undefined);
  return {
    shown: isBoxAsShown ? told.notice : undefined,
    /** For the chat that was open when this was given out. */
    tell: (notice: Notice) => setTold({ chatKey, isForNewChat: isNewChat, notice }),
    hide: () => setTold(undefined),
  };
}

/** The day as the chat list writes it, with the month in full, and the time. */
function startSentenceOf(createdAt: string) {
  const created = new Date(createdAt);
  const dayOptions: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
  if (created.getFullYear() !== new Date().getFullYear()) dayOptions.year = 'numeric';
  const day = new Intl.DateTimeFormat(undefined, dayOptions).format(created);
  const timeOptions: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  const time = new Intl.DateTimeFormat(undefined, timeOptions).format(created);
  // No line ends between the digits and AM or PM.
  const unbrokenTime = time.replaceAll(' ', '\u00a0');
  return `This chat was started on ${day} at ${unbrokenTime}.`;
}

/**
 * Gives the focus of a page left by Back or Back to chat to the link that led there, which it brings
 * into view, or else to the messages, and not to the keyboard.
 */
function useFocusOnReturn(isChatBehind: boolean, findLinkOut: () => HTMLElement | undefined) {
  const showsRing = useRef(false);
  const wasChatBehind = useRef(isChatBehind);
  useEffect(() => {
    const hasReturned = wasChatBehind.current && !isChatBehind;
    wasChatBehind.current = isChatBehind;
    // What had the focus is gone. A press in the chat list keeps it there.
    const { activeElement } = document;
    // A browser takes it from a field that is out of sight only a frame later.
    const isLost = activeElement === document.body || activeElement?.closest('[hidden]');
    if (hasReturned && isLost) {
      const link = findLinkOut();
      if (!link) {
        focusMessageList(showsRing.current);
        return;
      }
      bringIntoView(link);
      link.focus({ preventScroll: true, focusVisible: showsRing.current });
    }
  }, [isChatBehind, findLinkOut]);
  return showsRing;
}

/**
 * By its key, how much of each message was there when the page over the chat was left. On return that
 * much stands at once: no message arrives again, and no text comes word by word again.
 */
function useLengthsBehindPage(messages: ShownMessage[], isChatBehind: boolean) {
  const [behind, setBehind] = useState<ShownMessage[]>([]);
  if (isChatBehind && behind !== messages) setBehind(messages);
  return useMemo(() => new Map(behind.map(({ key, text }) => [key, text.length])), [behind]);
}

/**
 * The page has one status line. What the page says stands in it until the chat says something else.
 * What the chat says while it is behind another page waits, and is said once on return.
 */
function useStatusLine(chatKey: string, announcement: string, isChatBehind: boolean) {
  const [line, setLine] = useState<StatusLine>(() => {
    const words = isChatBehind ? '' : announcement;
    return { chatKey, announcement, words, isHeld: isChatBehind, waiting: '' };
  });
  if (isChatBehind && !line.isHeld) {
    setLine({ ...line, words: '', wordsAgain: undefined, isHeld: true });
  }
  const isSameChat = line.chatKey === chatKey;
  const isAnnouncementNew = !isSameChat || line.announcement !== announcement;
  if (!isChatBehind && (line.isHeld || isAnnouncementNew)) {
    const said = [isSameChat ? line.waiting : '', isAnnouncementNew ? announcement : ''];
    const words = said.some(Boolean) ? joinSentences(said) : '';
    setLine({ chatKey, announcement, words, isHeld: false, waiting: '' });
  }
  const { wordsAgain } = line;
  useEffect(() => {
    if (wordsAgain === undefined) return;
    const timer = setTimeout(() => {
      setLine((before) => {
        // Something else was said, and only its drawing is still to come.
        if (before.wordsAgain !== wordsAgain) return before;
        return { ...before, words: wordsAgain, wordsAgain: undefined };
      });
    }, EMPTY_LINE_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [wordsAgain]);
  const say = useCallback((words: string) => {
    setLine((before) => ({ ...before, words, wordsAgain: undefined }));
  }, []);
  /** Says nothing once another chat is open, and says the same words again. */
  const sayIn = useCallback((saidChatKey: string, words: string) => {
    setLine((before) => {
      if (before.chatKey !== saidChatKey) return before;
      if (before.isHeld) return { ...before, waiting: words };
      if (before.words === words) return { ...before, words: '', wordsAgain: words };
      return { ...before, words, wordsAgain: undefined };
    });
  }, []);
  const takeBack = useCallback((words: string) => {
    setLine((before) => (before.words === words ? { ...before, words: '' } : before));
  }, []);
  return { words: line.words, say, sayIn, takeBack };
}

/** The number of commands or the line without a match, for as long as nothing else was said since. */
function useSaidByCommandList(said: string, { say, takeBack }: ReturnType<typeof useStatusLine>) {
  useEffect(() => {
    if (said === '') return;
    say(said);
    return () => takeBack(said);
  }, [said, say, takeBack]);
}

/** Once the last file on its way is there, and none of the others failed. */
function useSaidOnceFilesAreThere(
  { chatKey, files }: ReturnType<typeof useChat>,
  { sayIn }: ReturnType<typeof useStatusLine>,
) {
  const seen = useRef(files);
  useEffect(() => {
    const before = seen.current;
    seen.current = files;
    // By its key, which no file of another chat has.
    const waited = before.filter((file) => !isThere(file)).map(({ key }) => key);
    const hasOneCome = files.some((file) => isThere(file) && waited.includes(file.key));
    if (hasOneCome && files.every(isThere)) sayIn(chatKey, 'All files are there');
  }, [chatKey, files, sayIn]);
}

function isThere({ state }: ChosenFile) {
  return state === 'there';
}

/**
 * A decision button that the command list lay over waits anew once the list closes or gets lower,
 * as after a dialog: a tap meant for the list can still come.
 */
function useWaitUnderCommandList(isOpen: boolean) {
  useLayoutEffect(() => {
    const list = isOpen && document.querySelector('.command-list');
    if (!list) return;
    let place = list.getBoundingClientRect();
    const sizes = new ResizeObserver(() => {
      const before = place;
      place = list.getBoundingClientRect();
      if (place.top > before.top && liesOverDecision(before)) tellUncovered();
    });
    sizes.observe(list);
    // The list stands on the box, and the messages end where the box begins, wherever it moves.
    const messageList = document.querySelector('.message-list');
    if (messageList) sizes.observe(messageList);
    return () => {
      sizes.disconnect();
      // Before the browser paints, but once React is done, as the buttons draw at once.
      if (liesOverDecision(place)) queueMicrotask(tellUncovered);
    };
  }, [isOpen]);
}

function liesOverDecision(cover: DOMRect) {
  const buttons = document.querySelectorAll('.decision-buttons-button');
  return Array.from(buttons, (button) => button.getBoundingClientRect()).some(
    ({ top, bottom, left, right }) =>
      top < cover.bottom && bottom > cover.top && left < cover.right && right > cover.left,
  );
}

function tellUncovered() {
  document.dispatchEvent(new Event(UNCOVERED));
}

function followFocus(onChange: () => void) {
  document.addEventListener('focusin', onChange);
  document.addEventListener('focusout', onChange);
  return () => {
    document.removeEventListener('focusin', onChange);
    document.removeEventListener('focusout', onChange);
  };
}

function isFocusInField() {
  return document.activeElement?.matches('.ledge-field') === true;
}

/** On a phone the message field would open the keyboard. */
function focusAfterDelete(focusVisible: boolean) {
  const isWide = window.matchMedia(WIDE).matches;
  // No other page than a chat has a message box, and what scrolls there takes the focus.
  const target = isWide ? '.ledge-field, .memories-page' : '.frame-open-chat-list';
  const found = document.querySelector<HTMLElement>(target);
  if (found) found.focus({ focusVisible });
  else focusMessageList(focusVisible);
}

/** The question can stay open while Forward leads from its chat to the memories or the reminders. */
function focusTargetAfterKeep() {
  const scrolledPage = document.querySelector<HTMLElement>('.memories-page');
  return focusTargetWithoutButton() ?? scrolledPage;
}

/** Whether the focus is seen beside the chat list. */
function isRingInPane() {
  return document.querySelector('.frame-pane :focus-visible') !== null;
}

function focusMessageField() {
  document.querySelector<HTMLElement>('.ledge-field')?.focus();
}

/** Not the field, which would open a phone's keyboard. */
function focusFilesControl() {
  document.querySelector<HTMLElement>('button.ledge-files')?.focus();
}

/** From its top, unless all of it is in sight. The caret stays, and the next letter leads back. */
function showFirstFailedFile() {
  const failure = document.querySelector('.chosen-files-failure');
  const row = failure?.closest('.chosen-files-item');
  const area = failure?.closest('.ledge-words');
  if (!row || !area) return;
  const view = area.getBoundingClientRect();
  const { top, bottom } = row.getBoundingClientRect();
  if (top < view.top || bottom > view.bottom) area.scrollTop += top - view.top;
}
