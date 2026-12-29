import { type KeyboardEvent, type MouseEvent, useRef } from 'react';

/**
 * The handlers of a safe button of the delete question. While no press counts, one that begins there
 * stays without effect, also when it ends after presses count again. A held key presses once.
 */
export function useWholePress(canPress: boolean, onPress: () => void) {
  // What went down on the button while it could not be pressed, and whose click is still to come.
  const spoiledPress = useRef<'pointer' | 'key'>(undefined);

  function notePointer() {
    spoiledPress.current = canPress ? undefined : 'pointer';
  }

  function noteKey(event: KeyboardEvent) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.repeat) {
      // A held Enter clicks again and again, also a button that got the focus meanwhile.
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    spoiledPress.current = canPress ? undefined : 'key';
  }

  function press(event: MouseEvent) {
    // Detail 0 is the click of a key or of a screen reader. A screen reader's marks nothing, so only
    // a mark left by a pointer or a key can spoil a click of that kind.
    const clickKind = event.detail > 0 ? 'pointer' : 'key';
    const isSpoiled = spoiledPress.current === clickKind;
    spoiledPress.current = undefined;
    if (canPress && !isSpoiled) onPress();
  }

  function forgetSpoiledPress() {
    spoiledPress.current = undefined;
  }

  return {
    handlers: { onPointerDown: notePointer, onKeyDown: noteKey, onClick: press },
    forgetSpoiledPress,
  };
}
