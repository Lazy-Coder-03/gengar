/**
 * The most characters a result of a code tool may have. The agent's program puts a result over
 * 50,000 characters into a file that the model cannot open, and gives the model only its start.
 */
export const CODE_RESULT_CHARACTERS = 40_000;
