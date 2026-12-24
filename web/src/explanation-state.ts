/** How the last try to have a command explained stands. A text that came is the command's own. */
export type ExplanationState =
  | { kind: 'on-its-way' }
  | { kind: 'none' }
  // The server's sentence comes without a full stop.
  | { kind: 'refused'; sentence: string; canAskAgain: boolean }
  | { kind: 'no-answer' };
