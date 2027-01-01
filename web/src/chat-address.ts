import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';

const LAST_CHAT = 'gengar.lastChat';
/** Marks the step of the history at which the form of a reminder is open over the list. */
const FORM_STEP = { isReminderForm: true };

/** All memories, in the view the page takes or the one the owner chose, or one memory. */
export type MemoriesPlace = { view: 'auto' | 'map' | 'list' } | { memoryId: string };

/** The list of the reminders, with one of them named or none. */
export type RemindersPlace = {
  reminderId?: string;
  isFromTap?: boolean; // on a notification. It can come while a form is open, which then stays
};

/** Opening the form of a reminder is a step at the same address, which Back undoes. */
export type FormStep = {
  add(onBack: () => void): void;
  /** For a form that closes in another way than by Back. */
  leave(): void;
};

/** What the page shows in the place of the chat. One of the two at most. */
type PlaceOverChat = { memories?: MemoriesPlace; reminders?: RemindersPlace };

/** Ids go into request paths, so one kept on the device or read from the address is checked first. */
export function isChatId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]{1,18}$/.test(value);
}

/** One id for one chat, as the server reads it: 001 is chat 1, whose text and row go by 1. */
function plainChatId(value: unknown): string | undefined {
  return isChatId(value) ? BigInt(value).toString() : undefined;
}

/**
 * The chat the page's address names. Without one the page shows the new chat. At an address of the
 * memories or the reminders `memories` or `reminders` says which, and `chatId` is the chat that stays
 * open behind them.
 * `onBackOrForward` is called while the chat that is left still stands.
 */
export function useChatAddress(onBackOrForward?: () => void) {
  // Asked first, because the next line can replace that address.
  const [isLoadedAtBareAddress] = useState(() => location.pathname === '/');
  const [chatId, setChatId] = useState(chatAtPageLoad);
  const [overChat, setOverChat] = useState(overChatFromAddress);
  // The chat behind became another one. The step before still has the old address.
  const changeBehind = useRef<{ from: string | undefined; to: string | undefined }>(undefined);
  const tellOfBackOrForward = useEffectEvent(() => onBackOrForward?.());
  const closeForm = useRef<() => void>(undefined); // while one is open
  const isLeavingForm = useRef(false);
  const tappedWhileLeaving = useRef<string>(undefined); // the address of the last one

  const addFormStep = useCallback((onBack: () => void) => {
    history.pushState(FORM_STEP, '');
    closeForm.current = onBack;
    isLeavingForm.current = false;
  }, []);

  /** The browser goes back a moment later, and a second call until then would lead too far. */
  const leaveFormStep = useCallback(() => {
    closeForm.current = undefined;
    if (isLeavingForm.current || !isAtFormStep()) return;
    isLeavingForm.current = true;
    history.back();
  }, []);

  /** Whether the step was only one between a form and its list, which keeps its place. */
  const followFormStep = useEffectEvent((): boolean => {
    const close = closeForm.current;
    const isOfForm = close !== undefined || isLeavingForm.current || isAtFormStep();
    isLeavingForm.current = false;
    // No form is open at a step that was reached by Back or Forward.
    leaveFormStep();
    const before = overChat.reminders;
    const now = remindersFromAddress();
    if (!isOfForm || !before || !now || before.reminderId !== now.reminderId) return false;
    close?.();
    return true;
  });

  const openTappedWhileLeaving = useEffectEvent(() => {
    const address = tappedWhileLeaving.current;
    tappedWhileLeaving.current = undefined;
    if (address !== undefined) openTapped(address);
  });

  useEffect(() => {
    // The page has one listener for both. A browser lets React draw between two, and drawing puts a
    // new listener in the place of the second, which is then never called.
    function followAddress() {
      if (followFormStep()) return;
      tellOfBackOrForward();
      setOverChat(overChatFromAddress());
      if (isOverChat()) return;
      const change = changeBehind.current;
      changeBehind.current = undefined;
      if (change && change.from === chatFromAddress()) {
        history.replaceState(null, '', chatAddress(change.to));
      }
      setChatId(chatFromAddress());
    }
    function follow() {
      followAddress();
      openTappedWhileLeaving();
    }
    window.addEventListener('popstate', follow);
    // The page was loaded anew over a form.
    leaveFormStep();
    return () => window.removeEventListener('popstate', follow);
  }, [leaveFormStep]);

  // The new chat forgets the last one however it was reached, so that a reload there stays there.
  useEffect(() => {
    if (chatId === undefined) forgetLastChat();
    else rememberLastChat(chatId);
  }, [chatId]);

  function showChat(id: string | undefined) {
    changeBehind.current = undefined;
    setChatId(id);
    setOverChat({});
  }

  function openChat(id: string) {
    if (chatFromAddress() === id) return;
    history.pushState(null, '', chatAddress(id));
    showChat(id);
  }

  function openNewChat() {
    if (location.pathname === '/') return;
    history.pushState(null, '', '/');
    showChat(undefined);
  }

  /** Puts another chat in the place of the open one, also while that is behind another page. */
  function replaceChat(id: string | undefined) {
    if (isOverChat()) {
      changeBehind.current = { from: chatId, to: id };
      setChatId(id);
      return;
    }
    history.replaceState(null, '', chatAddress(id));
    showChat(id);
  }

  function openMemories() {
    const memoriesNow = memoriesFromAddress();
    if (memoriesNow && 'view' in memoriesNow) return;
    history.pushState(null, '', '/memories');
    setOverChat({ memories: { view: 'auto' } });
  }

  function openMemory(memoryId: string) {
    const address = memoriesAddress({ memoryId });
    if (location.pathname === address) return;
    history.pushState(null, '', address);
    setOverChat({ memories: { memoryId } });
  }

  function openReminders() {
    const remindersNow = remindersFromAddress();
    if (remindersNow && remindersNow.reminderId === undefined) return;
    history.pushState(null, '', '/reminders');
    setOverChat({ reminders: {} });
  }

  /**
   * For a tap on a notification while the page is open. Where its address is open already, this is an
   * arrival of its own without a step.
   */
  function openTapped(address: string) {
    if (isLeavingForm.current && isAtFormStep()) {
      // The step back that is on its way would lead away from any other address.
      tappedWhileLeaving.current = address;
      return;
    }
    const place = remindersAt(address) ?? {};
    const path = place.reminderId === undefined ? '/reminders' : `/reminders/${place.reminderId}`;
    if (isAtFormStep() && place.reminderId === remindersFromAddress()?.reminderId) {
      // The list under the form has this address already, and a second one would hold Back up.
      leaveFormStep();
    } else if (isAtFormStep()) {
      // The form is no longer open at its step, and Back then leads to the list.
      closeForm.current = undefined;
      history.replaceState(null, '', path);
    } else if (location.pathname !== path) {
      history.pushState(null, '', path);
    }
    setOverChat({ reminders: { ...place, isFromTap: true } });
  }

  /** Adds no step to the history. */
  function replaceMemories(place: MemoriesPlace) {
    history.replaceState(null, '', memoriesAddress(place));
    setOverChat({ memories: place });
  }

  return {
    chatId,
    memories: overChat.memories,
    reminders: overChat.reminders,
    isLoadedAtBareAddress,
    formStep: { add: addFormStep, leave: leaveFormStep } satisfies FormStep,
    openChat,
    openNewChat,
    replaceWithChat: (id: string) => replaceChat(id),
    replaceWithNewChat: () => replaceChat(undefined),
    openMemories,
    openMemory,
    replaceMemories,
    openReminders,
    openTapped,
    forgetLastChat,
  };
}

/**
 * The bare address leads to the chat last open. A second call finds that chat's address there. An
 * address of the memories or the reminders stays, with that chat behind them.
 */
function chatAtPageLoad(): string | undefined {
  const lastChat = readLastChat();
  if (isOverChat()) return lastChat;
  if (location.pathname !== '/' || lastChat === undefined) return chatFromAddress();
  history.replaceState(null, '', chatAddress(lastChat));
  return lastChat;
}

/**
 * The path as the server reads it, which answers /memories/%37 as /memories/7. One that cannot be
 * decoded names nothing.
 */
function decodedPath(): string | undefined {
  try {
    return decodeURI(location.pathname);
  } catch {
    // decodeURI throws only for a path that is not encoded text.
    return undefined;
  }
}

function chatFromAddress(): string | undefined {
  const [, id] = decodedPath()?.match(/^\/chats\/([^/]*)$/) ?? [];
  return plainChatId(id);
}

/** Without an id, that of the new chat. */
function chatAddress(chatId: string | undefined) {
  return chatId === undefined ? '/' : `/chats/${chatId}`;
}

function overChatFromAddress(): PlaceOverChat {
  return { memories: memoriesFromAddress(), reminders: remindersFromAddress() };
}

function isOverChat(): boolean {
  const { memories, reminders } = overChatFromAddress();
  return memories !== undefined || reminders !== undefined;
}

function isAtFormStep(): boolean {
  return history.state?.isReminderForm === true;
}

function remindersFromAddress(): RemindersPlace | undefined {
  return remindersAt(decodedPath());
}

function remindersAt(path: string | undefined): RemindersPlace | undefined {
  if (path === '/reminders') return {};
  const [, id] = path?.match(/^\/reminders\/([^/]*)$/) ?? [];
  // A reminder's id has the form of a chat's.
  const reminderId = plainChatId(id);
  return reminderId === undefined ? undefined : { reminderId };
}

function memoriesFromAddress(): MemoriesPlace | undefined {
  const path = decodedPath();
  if (path === '/memories') return { view: 'auto' };
  if (path === '/memories/map') return { view: 'map' };
  if (path === '/memories/list') return { view: 'list' };
  const [, id] = path?.match(/^\/memories\/([^/]*)$/) ?? [];
  // A memory's id has the form of a chat's.
  const memoryId = plainChatId(id);
  return memoryId === undefined ? undefined : { memoryId };
}

function memoriesAddress(place: MemoriesPlace) {
  if ('memoryId' in place) return `/memories/${place.memoryId}`;
  return place.view === 'auto' ? '/memories' : `/memories/${place.view}`;
}

function readLastChat(): string | undefined {
  try {
    return plainChatId(localStorage.getItem(LAST_CHAT));
  } catch {
    // The browser refuses its storage, so no chat was kept.
    return undefined;
  }
}

function rememberLastChat(chatId: string) {
  try {
    localStorage.setItem(LAST_CHAT, chatId);
  } catch {
    // The storage is full or refused. The page then starts at the new chat, or at an earlier one.
  }
}

function forgetLastChat() {
  try {
    localStorage.removeItem(LAST_CHAT);
  } catch {
    // The browser refuses its storage, so no chat was kept.
  }
}
