import type { Refusal } from './memory.ts';
import { estimatedTokens, MEMORY_TEXT_TOKENS } from './memory-tokens.ts';

export type LineLimits = {
  characters: number;
  /** Left out for a line that no block of notes holds. */
  tokens?: number;
};

const TEXT_LIMITS: LineLimits = { characters: 300, tokens: MEMORY_TEXT_TOKENS };

// `\s` holds U+FEFF, which has no width. U+0085 breaks a line, and U+2800 is drawn as a blank.
const BLANKS = /[[\s\u0085\u2800]--\ufeff]+/gv;
// Controls, characters that turn the direction of writing, tags, private-use and unassigned ones,
// and those without a width. The six named ones are drawn as nothing, though they count as symbols,
// letters or marks.
const UNSEEN = /[\p{C}\p{DI}\ufffc\u{1d159}\u{13441}\u{13442}\u{16fe4}]/gv;
const UNSEEN_BUT_JOINERS = new RegExp(`(?![\\u200c\\u200d])${UNSEEN.source}`, 'gv');

// U+FF9E and U+FF9F are letters that become marks when they are normalised.
const MARK = '[\\p{M}\\uff9e\\uff9f]';
const JOINER = '[\\u200c\\u200d]';
const MARKS_PAST_FOUR = new RegExp(`(${MARK}(?:${JOINER}*${MARK}){3})(?:${JOINER}*${MARK})+`, 'gv');

// Their words need a joiner or a non-joiner between two letters. In other scripts nobody would see
// that one splits a word.
const SCRIPTS_WITH_JOINERS = [
  'Arabic',
  'Bengali',
  'Devanagari',
  'Gujarati',
  'Gurmukhi',
  'Kannada',
  'Malayalam',
  'Oriya',
  'Sinhala',
  'Tamil',
  'Telugu',
];
const JOINERS_IN_WORDS = SCRIPTS_WITH_JOINERS.map((script) => {
  const letter = `[[\\p{L}\\p{M}]&&\\p{Script_Extensions=${script}}]`;
  return `(?<=${letter})${JOINER}(?=${letter})`;
});
const KEPT_OR_STRAY_JOINER = new RegExp(`(${JOINERS_IN_WORDS.join('|')})|${JOINER}`, 'gv');

const SOMETHING_TO_SEE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const JOINED_CHARACTERS = new Intl.Segmenter();
// The tag around the notes. Inside a memory it could end them early.
const NOTES_TAG = /memory[\p{Pd}\u2212\u2043_]+notes/iu;

// Letters and digits that are drawn as symbols: circled, squared, regional indicators and Braille.
// They are a word of their own, so that a flag beside a name does not change the name.
const DRAWN_LETTER =
  '[[\\p{Alphabetic}\\p{N}\\u{1f18a}-\\u{1f1ac}\\u{1f1e6}-\\u{1f1ff}\\u2801-\\u28ff]--[\\p{L}\\p{M}\\p{Nd}]]';
const WORD = new RegExp(`[\\p{L}\\p{Nd}][\\p{L}\\p{M}\\p{Nd}]*|${DRAWN_LETTER}+`, 'gv');

// The single letters and the pieces such as "ll" are what an apostrophe leaves of "don't" or "I'll".
const ENGLISH_FUNCTION_WORDS = `
  a an the this that these those here there
  i me my mine myself we us our ours ourselves you your yours yourself he him his himself
  she her hers herself it its itself they them their theirs themselves
  who whom whose which what when where why how
  and or but nor so if then than because while although though until unless as
  of at by for with about against between into through during before after above below
  to from up down in out on off over under again
  am is are was were be been being have has had having do does did doing done
  can could will would shall should may might must
  not no never none only just also too very more most some any each every all both such same other
  s t d m ll re ve don didn doesn isn aren wasn weren hasn haven hadn won wouldn couldn shouldn
  dont didnt doesnt isnt arent wasnt im ive`;
// "ham", "mat" and "tab" are missing, because in English they are things one can speak of.
const HINDI_FUNCTION_WORDS = `
  main mai mein me mujhe mujhko mera meri mere hum hame hamen hamara hamari hamare
  tu tum tumhe tumhara tumhari tumhare aap ap aapka aapki aapke apna apni apne
  ye yeh yah wo woh vo voh is us isko usko iska iski iske uska uski uske inka unka unki unke
  ka ki ke ko se par pe tak aur ya lekin magar agar toh to bhi hi jo jab
  hai hain hoon hun hu ho tha thi hoga hogi honge
  kya kyu kyun kyon kab kahan kaha kaun kaise kaisa kaisi kitna kitni kitne
  nahi nahin nai na koi kuch kuchh yahan wahan`;
const BENGALI_FUNCTION_WORDS = `
  ami amar amake amra amader tumi tomar tomake tomra tomader apni apnar apnake apnara apnader
  tui tor toke se tar take tara tader she shey ei oi eta ota eita oita er ete ota
  ar aar ebong ba kintu jodi tahole tobe karon jonno jonne theke diye niye sathe shathe
  o ki keno kothay kokhon ke kake kar kon kemon koto
  na nei noy noi hoy hoye holo hobe chilo chhilo ache achhe achi achhi kichu ekta ekti`;
const COURTESY_WORDS = `
  hi hii hello hey thanks thank thx please pls plz kindly sorry welcome cheers bye goodbye
  ok okay okey yes yeah yep yup nope sure alright good great nice cool fine
  namaste namaskar dhanyavaad dhanyavad dhanyawad shukriya kripya maaf haan han ji theek thik thikhai
  accha acha achha achchha
  nomoskar nomoshkar dhonnobad dhanyabad doya hyan hya hae shubho bhalo`;
// The same words in the scripts of the two languages. "मत" is missing, because it is also an opinion.
const DEVANAGARI_WORDS = `
  मैं मै में मे मुझे मुझको मेरा मेरी मेरे हम हमें हमे हमारा हमारी हमारे
  तू तुम तुम्हें तुम्हे तुम्हारा तुम्हारी तुम्हारे आप आपका आपकी आपके अपना अपनी अपने
  ये यह वो वह इस उस इसको उसको इसका इसकी इसके उसका उसकी उसके इनका उनका उनकी उनके
  का की के को से पर पे तक और या लेकिन मगर अगर तो भी ही जो जब
  है हैं हूँ हूं हो था थी होगा होगी होंगे
  क्या क्यों क्यूँ क्यूं कब कहाँ कहां कौन कैसे कैसा कैसी कितना कितनी कितने
  नहीं नही ना न कोई कुछ यहाँ यहां वहाँ वहां
  हैलो हेलो हाय थैंक्स थैंक यू प्लीज प्लीज़ सॉरी ओके यस बाय
  नमस्ते नमस्कार धन्यवाद शुक्रिया कृपया कृपा माफ माफ़ हाँ हां जी ठीक अच्छा`;
const BENGALI_SCRIPT_WORDS = `
  আমি আমার আমাকে আমরা আমাদের তুমি তোমার তোমাকে তোমরা তোমাদের আপনি আপনার আপনাকে আপনারা আপনাদের
  তুই তোর তোকে সে তার তাকে তারা তাদের সেই এই ওই ঐ এটা ওটা এত এতো এটি এর
  আর এবং বা কিন্তু যদি তাহলে তবে কারণ জন্য জন্যে থেকে দিয়ে নিয়ে সাথে সঙ্গে
  ও কি কী কেন কোথায় কখন কে কাকে কার কোন কেমন কত কতো
  না নেই নয় নই হয় হয়ে হলো হল হবে ছিল ছিলো আছে আছি আছো আছ আছেন কিছু একটা একটি
  হ্যালো হাই থ্যাংকস থ্যাংক ইউ প্লিজ সরি ওকে ইয়েস বাই
  নমস্কার ধন্যবাদ দয়া হ্যাঁ হ্যা হাঁ জি জী শুভ ভালো ভাল ঠিক আচ্ছা মাফ`;
// The two this app always speaks of, so they tell no memory from another.
const NAMES_OF_THE_TWO = 'owner gengar';

const WORDS_WITHOUT_CONTENT = new Set(
  [
    ENGLISH_FUNCTION_WORDS,
    HINDI_FUNCTION_WORDS,
    BENGALI_FUNCTION_WORDS,
    COURTESY_WORDS,
    DEVANAGARI_WORDS,
    BENGALI_SCRIPT_WORDS,
    NAMES_OF_THE_TWO,
    // As the words of a text are, since a letter such as "য়" has two spellings.
  ].flatMap((words) => words.normalize('NFKC').trim().split(/\s+/)),
);

/** One line without anything that nobody sees, cut at the limit. A subject has limits of its own. */
export function cleanMemoryText(text: string, limits = TEXT_LIMITS): string | Refusal {
  const seen = text
    .replace(BLANKS, ' ')
    .replace(UNSEEN_BUT_JOINERS, '')
    .replace(MARKS_PAST_FOUR, '$1')
    .replace(KEPT_OR_STRAY_JOINER, '$1')
    .replace(/ +/g, ' ')
    // No form of a tag can stand in a memory without these. The wide and the small ones look alike.
    .replace(/[<\uff1c\ufe64]/g, '‹')
    .replace(/[>\uff1e\ufe65]/g, '›')
    .trim();
  const line = cutAt(limits.characters, seen);

  if (!SOMETHING_TO_SEE.test(line)) return refusal('it holds nothing to read.');
  if (NOTES_TAG.test(line.normalize('NFKD').replace(/[\s\p{M}\u200c\u200d]/gu, ''))) {
    return refusal('it holds the name of the tag around the notes, memory-notes.');
  }
  if (limits.tokens !== undefined && estimatedTokens(line) > limits.tokens) {
    return refusal(
      'it is too long for the notes. Shorten it: in a script such as Bengali or Devanagari about 160 characters fit.',
    );
  }
  return line;
}

/** The words that tell what a text is about, the same however it is typed or drawn. */
export function contentWords(text: string): Set<string> {
  const plain = text
    .replace(BLANKS, ' ')
    .replace(UNSEEN, '')
    // Putting a long run of marks in order takes time that grows with the square of its length.
    .replace(MARKS_PAST_FOUR, '$1')
    .normalize('NFKC')
    .toLowerCase();
  const words = plain.match(WORD) ?? [];
  return new Set(words.filter((word) => !WORDS_WITHOUT_CONTENT.has(word)));
}

/** An emoji, a flag or a letter with its marks stays whole or goes. */
function cutAt(charactersLimit: number, line: string): string {
  if (line.length <= charactersLimit) return line;
  let end = 0;
  for (const { segment } of JOINED_CHARACTERS.segment(line)) {
    if (end + segment.length > charactersLimit) break;
    end += segment.length;
  }
  return line.slice(0, end).replace(/[ \u200c\u200d]+$/, '');
}

function refusal(reason: string): Refusal {
  return { refused: 'text', sentence: `Not saved: ${reason}` };
}
