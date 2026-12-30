export type StrengthWord = 'Pinned' | 'Strong' | 'Clear' | 'Fading' | 'Faint';

/** How strong a memory is, in a word. A pinned one always has the highest strength. */
export function strengthWord(strength: number, isPinned: boolean): StrengthWord {
  if (isPinned) return 'Pinned';
  if (strength >= 0.65) return 'Strong';
  if (strength >= 0.4) return 'Clear';
  if (strength >= 0.15) return 'Fading';
  return 'Faint';
}
