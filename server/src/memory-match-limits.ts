/** What decides whether a memory matches a message, and in what order the matches come. */
export type MatchLimits = {
  /** The least likeness, from 0 to 1, at which two spellings count as one word. */
  wordLikeness: number;
  /** The least closeness in meaning for a memory that shares a word with the message. */
  meaningWithWord: number;
  /** The least closeness in meaning for a memory that shares none. */
  meaningAlone: number;
  /** How far such a memory must also stand above the tenth closest one. */
  meaningGap: number;
  /** How much the strength of a memory adds to its place among the matches. */
  strengthWeight: number;
};

// Written by `memory-year/measure.ts`: `docs/research/memory-lookup.md` says how well they do. The
// likeness and the closeness of a memory that shares no word are fixed there, each with its reason,
// since the made-up year cannot choose them.
export const MATCH_LIMITS: MatchLimits = {
  wordLikeness: 0.6,
  meaningWithWord: 0.85,
  meaningAlone: 0.87,
  meaningGap: 0.03,
  strengthWeight: 0.02,
};
