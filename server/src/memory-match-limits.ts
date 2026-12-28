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

// At 0.6 "khaana" is like "khana" (0.63), while "baba" is not like "babar" (0.57). The others are
// starting values: what the meaning model gives for unrelated texts lies near 0.8.
export const MATCH_LIMITS: MatchLimits = {
  wordLikeness: 0.6,
  meaningWithWord: 0.8,
  meaningAlone: 0.86,
  meaningGap: 0.04,
  strengthWeight: 0.05,
};
