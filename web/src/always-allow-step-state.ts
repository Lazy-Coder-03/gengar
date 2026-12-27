import { useLayoutEffect, useRef, useState } from 'react';
import { cardKind } from './command-card-state.ts';
import type { Command, Decision } from './types.ts';

/** Told on the document once the step stands in the page, or no longer does. */
export const ALWAYS_ALLOW_STEP_OPENED = 'gengar-always-allow-step-opened';
export const ALWAYS_ALLOW_STEP_CLOSED = 'gengar-always-allow-step-closed';

export type AlwaysAllowStepState = { isShown: boolean; open(): void; close(): void };

/** Whether the card of a command shows the second step of Always allow, also told to the list. */
export function useAlwaysAllowStep(
  command: Command,
  pending: Decision | undefined,
): AlwaysAllowStepState {
  const [isOpen, setIsOpen] = useState(false);
  const isOnItsWay = pending === 'always-allow';
  // From here on the decision keeps the step in the page, so a refusal brings Deny and Allow back.
  // And what got on the list elsewhere has nothing left to ask.
  if (isOpen && (isOnItsWay || command.isAlwaysAllowed)) setIsOpen(false);
  const isShown = cardKind(command) === 'waiting' && (isOpen || isOnItsWay);

  const wasShown = useRef(isShown);
  // Before the list looks at its own new size, which it does after its cards.
  useLayoutEffect(() => {
    if (wasShown.current === isShown) return;
    wasShown.current = isShown;
    const event = isShown ? ALWAYS_ALLOW_STEP_OPENED : ALWAYS_ALLOW_STEP_CLOSED;
    document.dispatchEvent(new Event(event));
  }, [isShown]);

  return { isShown, open: () => setIsOpen(true), close: () => setIsOpen(false) };
}
