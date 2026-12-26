import { type KeyboardEvent, useEffect, useState } from 'react';
import { type Command, type CommandName, listFor, NO_SUCH_COMMAND } from './commands.ts';

const SAY_AFTER_MILLISECONDS = 500;

type CommandListOptions = {
  text: string;
  hasFocus: boolean;
  offered: CommandName[];
  onUse(name: CommandName): void;
};

// What the keys did to the list of one text.
type Typed = {
  text: string;
  markedName: CommandName | undefined; // undefined until an arrow moves it from the first row
  isDismissed: boolean;
};

/** The list of commands over the box: whether it is open, its rows, its mark and its keys. */
export function useCommandList({ text, hasFocus, offered, onUse }: CommandListOptions) {
  const [typed, setTyped] = useState<Typed>({ text, markedName: undefined, isDismissed: false });
  if (text !== typed.text) {
    // Escape holds for as long as the slash stands.
    const isDismissed = typed.isDismissed && text.startsWith('/');
    setTyped({ text, markedName: undefined, isDismissed });
  }

  const matches = listFor(text, offered);
  const isOpen = hasFocus && !typed.isDismissed && matches !== undefined;
  const rows = isOpen ? matches : [];
  const movedTo = rows.find((row) => row.name === typed.markedName);
  const markedName = movedTo?.name ?? rows[0]?.name;
  const said = useSaidLater(text, isOpen ? countSentence(rows) : '');

  function moveMark(step: 1 | -1) {
    const marked = rows.findIndex((row) => row.name === markedName);
    const next = rows[(marked + step + rows.length) % rows.length];
    setTyped((before) => ({ ...before, markedName: next?.name }));
  }

  function takeKey(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (event.key === 'Escape') {
      setTyped((before) => ({ ...before, isDismissed: true }));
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

  return { rows, markedName, isOpen, said, pressKey, pressRow: onUse };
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
