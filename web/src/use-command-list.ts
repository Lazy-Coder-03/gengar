import { type KeyboardEvent, useEffect, useMemo, useState } from 'react';
import { type Command, type CommandName, listFor, NO_SUCH_COMMAND } from './commands.ts';

const SAY_AFTER_MILLISECONDS = 500;
// One array for every closed list, so that a `memo` part drawn from the rows holds.
const NO_ROWS: Command[] = [];

type CommandListOptions = {
  chatKey: string;
  text: string;
  hasFocus: boolean;
  offered: CommandName[]; // the same array until what is offered changes
  onUse(name: CommandName): void;
};

// What the keys did to the list of one chat's text.
type ListState = {
  chatKey: string;
  text: string;
  markedName: CommandName | undefined; // undefined until an arrow moves it from the first row
  isDismissed: boolean;
};

/** The list of commands over the box: whether it is open, its rows, its mark and its keys. */
export function useCommandList(options: CommandListOptions) {
  const { chatKey, text, hasFocus, offered, onUse } = options;
  const [listState, setListState] = useState<ListState>({
    chatKey,
    text,
    markedName: undefined,
    isDismissed: false,
  });
  if (chatKey !== listState.chatKey || text !== listState.text) {
    // Escape holds in its chat until a slash stands alone, as when it is typed anew. The box is empty
    // while its text is being sent, and a refused text comes back with its list still closed.
    const isSameChat = chatKey === listState.chatKey;
    const isStillClosed = text === '' || (text.startsWith('/') && text !== '/');
    const isDismissed = isSameChat && listState.isDismissed && isStillClosed;
    setListState({ chatKey, text, markedName: undefined, isDismissed });
  }

  const matches = useMemo(() => listFor(text, offered), [text, offered]);
  const isOpen = hasFocus && !listState.isDismissed && matches !== undefined;
  const rows = isOpen ? matches : NO_ROWS;
  const movedTo = rows.find((row) => row.name === listState.markedName);
  const markedName = movedTo?.name ?? rows[0]?.name;
  const said = useSaidLater(text, isOpen ? countSentence(rows) : '');

  function moveMark(step: 1 | -1) {
    const marked = rows.findIndex((row) => row.name === markedName);
    const next = rows[(marked + step + rows.length) % rows.length];
    setListState((before) => ({ ...before, markedName: next?.name }));
  }

  function takeKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (event.key === 'Escape') {
      setListState((before) => ({ ...before, isDismissed: true }));
      return true;
    }
    // Without a match the other keys stay the field's, so Enter sends the text.
    if (!markedName) return false;
    if (event.key === 'Enter' && !event.shiftKey) {
      onUse(markedName);
      return true;
    }
    // With a second key an arrow selects or jumps in the text.
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false;
    if (event.key === 'ArrowDown') {
      moveMark(1);
      return true;
    }
    if (event.key === 'ArrowUp') {
      moveMark(-1);
      return true;
    }
    return false;
  }

  /** True when the list used the key, which then does nothing else. */
  function pressKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!isOpen) return false;
    // Safari reports the Enter that confirms an input method word only by its key code.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
    const isUsed = takeKey(event);
    if (isUsed) event.preventDefault();
    return isUsed;
  }

  const isClosedByEscape = listState.isDismissed;
  return { rows, markedName, isOpen, isClosedByEscape, said, pressKey, pressRow: onUse };
}

function countSentence(rows: Command[]): string {
  if (rows.length === 0) return NO_SUCH_COMMAND;
  if (rows.length === 1) return '1 command';
  return `${rows.length} commands`;
}

// Tells the sentence once the text has rested, so that a screen reader is not told at each letter.
function useSaidLater(text: string, sentence: string): string {
  const [said, setSaid] = useState('');

  // biome-ignore lint/correctness/useExhaustiveDependencies: each new text starts the wait anew
  useEffect(() => {
    if (sentence === '') {
      setSaid('');
      return;
    }
    const wait = setTimeout(() => setSaid(sentence), SAY_AFTER_MILLISECONDS);
    return () => clearTimeout(wait);
  }, [text, sentence]);

  return said;
}
