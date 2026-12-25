import type { Failure } from './types.ts';

/** How the last try to have a command explained stands. A text that came is the command's own. */
export type ExplanationState =
  | { kind: 'on-its-way' }
  | { kind: 'none' }
  // The server's sentence comes without a full stop.
  | { kind: 'refused'; sentence: string; canAskAgain: boolean }
  | { kind: 'no-answer' };

export function stateAfter(failure: Failure): ExplanationState {
  if (failure.kind !== 'refused') return { kind: 'no-answer' };
  // The model gave none. Another sentence says nothing more.
  if (failure.status === 502) return { kind: 'none' };
  const { status, sentence } = failure;
  return { kind: 'refused', sentence, canAskAgain: status !== 409 };
}
