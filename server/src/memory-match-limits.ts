/** What decides whether a memory matches a message, and in what order the matches come. */
export type MatchLimits = {
  /** The least likeness, from 0 to 1, at which two spellings count as one word. Set by hand. */
  wordLikeness: number;
  /** How much a shared word that hardly any other memory holds adds to the closeness in meaning. */
  rareWordWeight: number;
  /**
   * The least sum of the two for a memory that shares a word with the message, but no subject, and too
   * little to match by its words.
   */
  matchScore: number;
  /**
   * The least weight for each word looked up at which two shared words match whatever the meaning. A
   * long message shares two common words with some memory by chance, so it must share more.
   */
  weightForEachWord: number;
  /**
   * The weight that is enough however long the message is, so that an aside in it is still found. Set by
   * hand.
   */
  enoughWordWeight: number;
  /**
   * The least such sum for a memory with a subject that stands in the message. An ordinary word such as
   * "time" is a subject as well, so a shared one alone says too little.
   */
  subjectMatchScore: number;
  /**
   * The least rarity at which a shared subject matches a memory that has no closeness in meaning, as all
   * are while the model gives no answer. An ordinary word reaches it as a name does, the more so in a
   * small collection. Set by hand.
   */
  subjectRarity: number;
  /** The least closeness in meaning for a memory that shares none. */
  meaningAlone: number;
  /** How far such a memory must also stand above the tenth closest one. */
  meaningGap: number;
  /** How much the strength of a memory adds to its place among the matches. */
  strengthWeight: number;
};

// Written by `memory-year/measure.ts`: `docs/research/memory-lookup.md` says how well they do, and
// why three of them are set by hand and not chosen by that script.
export const MATCH_LIMITS: MatchLimits = {
  wordLikeness: 0.6,
  rareWordWeight: 0.03,
  matchScore: 0.93,
  weightForEachWord: 0.4,
  enoughWordWeight: 1.7,
  subjectMatchScore: 0.87,
  subjectRarity: 0.3,
  meaningAlone: 0.88,
  meaningGap: 0.03,
  strengthWeight: 0.01,
};
