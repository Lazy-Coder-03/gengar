export type SecretKind = 'password' | 'key' | 'code' | 'card' | 'bank' | 'id' | 'long_number';

const SECRET_NAMES: Record<SecretKind, string> = {
  password: 'a password',
  key: 'a key or a token',
  code: 'a one-time code, a PIN or a card security code',
  card: 'a card number',
  bank: 'a bank account number',
  id: 'the number of an identity document',
  long_number: 'a number of 13 or more digits',
};

/** Also a name that the agent wrote without its beginning, since its input holds the fact too. */
export function isRememberTool(name: string): boolean {
  return name.endsWith('remember');
}

/** How each refusal of `remember` itself begins. None of them repeats a word of the fact. */
export const MEMORY_REFUSED = 'Not saved:';

// It never repeats the text, because the sentence is shown and logged where the text must not be.
export function secretSentence(kind: SecretKind): string {
  return `Not saved: the text holds ${SECRET_NAMES[kind]}, and secrets are never kept as a memory.`;
}

// What may stand between two digits of one number. Marks are here for digits that are struck
// through or drawn in a box. A comma and a slash are not, because they part prices and dates.
const GAP = String.raw`[\s\p{Pd}\p{M}\u2212._·•‧。]`;

const DIGIT_RUN = new RegExp(String.raw`\d(?:${GAP}*\d)*`, 'gu');

// Numbers parted by a comma or a slash are often a list, so these need a check digit to count.
const GROUPS_OF_FOUR = /(?<!\d)\d{4}([^\p{L}\d\s])\d{4}\1\d{4}(?:\1\d{1,7})?(?!\d)/gu;

const YEAR = String.raw`(?:19|20)\d\d`;
const DAY_OR_MONTH = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
const DATE_GAP = String.raw`[\p{Pd}./]`;
const DATE = `(?:${YEAR}${DATE_GAP}${DAY_OR_MONTH}${DATE_GAP}${DAY_OR_MONTH}|${DAY_OR_MONTH}${DATE_GAP}${DAY_OR_MONTH}${DATE_GAP}${YEAR})`;
// A date or two with a dash between. One that touches a letter, a digit or a sign may be a piece of
// a password, a key or a longer number.
const DATES = new RegExp(
  String.raw`(?<![\p{L}\p{M}\d\p{Pd}./_@+=~!#$%^&*])${DATE}(?:\p{Pd}${DATE})?(?![\p{L}\p{M}\d/_@+=~#$%^&*]|[\p{Pd}.!][^\s])`,
  'gu',
);

// How far a word may stand from the number it explains: about ten words.
const BESIDE_CHARACTERS = 60;

// The 2 of "2FA" can belong to a number in front of it, as in "482193 2FA code".
const CODE_WORDS = anyWord([
  'otp',
  'one[ -]time (?:pass)?code',
  '[mt]?pin',
  'pin ?code',
  'passcode',
  '(?:verification|2?fa|auth|authentication|login|access|secret|recovery|backup|reset|unlock) code',
  'puk',
  '(?:door|gate|alarm|gupt|gopon|satyapan|jachai) code',
  'code (?:for|of|to) (?:(?:the|my|our|your|his|her|their) )?(?:\\S+ )?(?:door|gate|alarm|lock|locker|safe|phone|sim)',
  'ओटीपी',
  'पिन',
  'पिन ?कोड',
  '(?:सत्यापन|गुप्त) कोड',
  'ওটিপি',
  'পিন',
  'পিন ?কোড',
  '(?:যাচাই|যাচাইকরণ|গোপন) কোড',
]);

// A number of 3 digits counts beside these too. A one-time code of up to 8 is also called a security
// code.
const CARD_CODE_WORDS = anyWord([
  'cvv',
  'cvc',
  '(?:security|suraksha|nirapotta) code',
  'सीवीवी',
  'सीवीसी',
  'सुरक्षा कोड',
  'সিভিভি',
  'সিভিসি',
  'নিরাপত্তা কোড',
]);

const BANK_WORDS = anyWord([
  'accounts?',
  'acct?',
  'savings',
  'a/c',
  'bank',
  'iban',
  'ifsc',
  'khat[ae]',
  'hisab',
  'खात[ाे]',
  'अकाउंट',
  'बैंक',
  'आईएफएससी',
  'অ্যাকাউন্ট',
  'একাউন্ট',
  'হিসাব',
  'ব্যাংক',
  'ব্যাঙ্ক',
  'আইএফএসসি',
]);

const AADHAAR_WORDS = anyWord(['aa?dhaa?r', 'uidai', 'आधार', 'আধার']);

const PROVIDENT_FUND_WORDS = anyWord([
  'uan',
  'epfo?',
  'provident fund',
  'यूएएन',
  'भविष्य निधि',
  'ইউএএন',
  'প্রভিডেন্ট ফান্ড',
]);

const VOTER_WORDS = anyWord(['voters?', 'epic', 'वोटर', 'मतदाता', 'ভোটার']);
const VOTER_NUMBER = new RegExp(`(?<![A-Z0-9])[A-Z]{3}${GAP}{0,3}\\d{7}(?![A-Z0-9])`, 'giu');

const SOCIAL_SECURITY_WORDS = anyWord([
  'ssn',
  'social security',
  'samajik (?:suraksha|nirapotta)',
  'सामाजिक सुरक्षा',
  'সামাজিক নিরাপত্তা',
]);

const PASSPORT_WORDS = anyWord(['pa[as]?sports?', 'पासपोर्ट', 'পাসপোর্ট']);

// "pass" alone is an everyday word, so it counts only in front of a colon or an equals sign. The
// letters after a word are its endings, as in "passwords" and "পাসওয়ার্ডটা".
const PASSWORD_WORD = new RegExp(
  plainText(
    String.raw`(?:pass ?wor?d(?!less)|paa?swor?d|pasward|passcode|pass ?phrase|passwd|pwd|gupt ?shabd|gopon ?sh?onket|पासवर्ड|पासकोड|कूट ?शब्द|गुप्त ?शब्द|পাসওয়ার্ড|পাসকোড|গোপন ?শব্দ|গোপন ?সংকেত)[\p{L}\p{M}]*|(?<![\p{L}\p{M}])(?:pw(?![\p{L}\p{M}])|pass(?= ?[:=]))`,
  ),
  'giu',
);

// In other places these are everyday words, as in "the secret of good tea".
const KEY_WORD =
  /(?<![\p{L}\p{M}])(?:(?:token|secret)s?(?="? ?[:=])|(?:(?:api|private|access|secret)[ _-]?key|(?:seed|recovery)[ _-]phrase)s?(?="? ?[:=]| (?:is|are) ))/giu;
// "Her secret is patience" and "the token is 20 rupees" are everyday sentences.
const TOKEN_IS = /(?<![\p{L}\p{M}])(?:token|secret)s? (?:is|are) /giu;

// Words that lead from the password word to the password itself.
const JOINING_WORDS = wordSet(
  `is was are be been as changed_to set_to reset_to updated_to
   hai hain tha ka ki ke ta ti holo hol hochhe hocche chhilo
   है हैं था का की के হল হলো হচ্ছে ছিল টা টি`,
);

// Words that can stand in front of the password without changing what follows.
const FILLER_WORDS = wordSet(
  `a an the it its my our now still always only also just simply really currently usually again
   hamesha sirf keval bhi abhi shobshomoy shudhu ekhon
   हमेशा सिर्फ़ सिर्फ केवल भी अभी সবসময় সর্বদা শুধু শুধুমাত্র এখন`,
);

// Right after the password word, one of these makes the sentence one about passwords in general.
const POLICY_WORDS = wordSet(
  `policy policies manager managers rule rules length strength hygiene hash hashes hashing
   protection protected authentication
   requirement requirements expiry rotation reuse sharing niti niyam नीति नियम मैनेजर নীতি নিয়ম ম্যানেজার`,
);

// A new part of the sentence begins, so a later "is" speaks of something else.
const CLAUSE_WORDS = wordSet(`and or but because so aur lekin ebong ar kintu और लेकिन এবং আর কিন্তু`);

// Words that can follow "password" or "password is" in a sentence that gives none.
const ORDINARY_WORDS = wordSet(
  `this that these what which where who those his her their your one ones he she they we you i
   for of on in at to from with without by as than when if after before every each until since
   yesterday today tomorrow soon possible well get down everywhere
   not never no too very more less must should can will would may might contain
   isn't wasn't aren't doesn't don't didn't can't cannot won't shouldn't mustn't
   being has have had need needs do does did
   long short strong weak safe unsafe important required needed same different unique new old
   wrong hard easy missing empty due
   reset resets change changes login logins field form page prompt
   kept stored saved written shared changed set updated forgotten lost expired managed
   rotate rotates rotated reused remembered forbidden stay something longer shorter
   generated asked expire expires
   bhool bhul bhule yaad mone badal badalna badalta bodlate bodlay dite zaroori joruri rakhna rakhte
   lamba hona hote nahi na kabhi kokhono
   mein har proti kisi kauke
   भूल याद बदल बदलना बदलता ज़रूरी जरूरी रखना लंबा मज़बूत होना नहीं कभी हर में किसी
   ভুলে মনে বদলাতে বদলায় জরুরি রাখতে লম্বা শক্ত হতে না কখনও প্রতি কাউকে`,
);

// A colon between two digits is part of a time, and one before two slashes is part of an address.
const SEPARATOR = /(?:(?<!\d)[:=\u2236\ua789]|[:=\u2236\ua789](?!\d))(?!\/\/)\s*\S/u;
// A sign or some words that point at the password as "is" does.
const JOINING_SIGN =
  /\s\p{Pd}+\s|\p{Pd}>|→|["“‘(]|,? (?:and|but) (?:it['’]s|(?:it )?(?:is|was))(?!\p{L})/giu;
// "Set the wifi password to ...", where another "to" only begins a purpose.
const CHANGE_WORD = /(?<!\p{L})(?:sets?|setting|reset\p{L}*|chang\p{L}*|updat\p{L}*)(?!\p{L})/iu;
// A count says how long a password is, not what it is.
const LENGTH_OR_AGE = new RegExp(
  plainText(
    String.raw`(?:(?:at least|minimum|kam se kam|kompokkhe|कम से कम|কমপক্ষে) )?(?<!\d)\d{1,3} (?:(?:characters?|letters|days|months|akshar|okkhor(?:er)?|din)(?!\p{L})|(?:अक्षर|दिन|অক্ষর|দিন)[\p{L}\p{M}]*)`,
  ),
  'giu',
);
// The bounds keep a text of many addresses from being read once for each. Digits up to a slash are a
// port.
const LOGIN_IN_ADDRESS = /:\/\/[^\s/:@]{0,100}:(?!\d+\/)[^\s@]{1,200}@[^\s@]/u;

const SENTENCE_END = /[.!?।;](?:\s|$)/u;
const WORD_OF_SENTENCE =
  /(?:changed|set|reset|updated) to(?!\p{L})|[^\s:=,;"'“”‘’()[\]<>.\p{Pd}]+(?:['’]\p{L}+)?/giu;
const WORDS_IN_FRONT = /\S+(?= (?:is|was|as) (?:\S+ ){0,4}$)/giu;
// A plain word counts only close by, since "Mira is asking for the password" gives none.
const PLAIN_WORD_IN_FRONT = /(\S+) (?:is|was|as) (?:my|the|our|your|his|her|their) (?:\S+ )?$/iu;

const KEY_PREFIXES =
  /(?<![A-Za-z0-9])(?:(?:gh[pousr]|github_pat|hf|npm|whsec|[spr]k_(?:live|test))_[A-Za-z0-9]{16}|(?:sk-|glpat-|xox[a-z]-|xapp-|ya29\.|SG\.)[A-Za-z0-9_-]{16}|A[KS]IA[A-Z0-9]{16})/;
const PRIVATE_KEY_BLOCK = /\p{Pd}{2} ?BEGIN [A-Z0-9 ]{0,30}PRIVATE KEY/iu;
// The two letters after "ey" are the start of a JSON object in base64. The look behind keeps a text
// of many such starts from being read once for each.
const JSON_WEB_TOKEN = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5}/;
const LONG_TOKEN = /[A-Za-z0-9_+/-]{20,}/g;
const TOKEN_JOINT = /[-_+/]+|(?<=[a-z])(?=[A-Z])/;
// A part of a file path, a web address, a branch or a model's name such as "garden3-notes-v2-2026".
const PART_OF_A_NAME = /^(?:[A-Z]?[a-z]*|[a-z]{2,12}\d{1,2}|\d+|[a-z0-9]{1,3})$/;

// Spaced out, a PAN counts in capitals only: "since 2024 a" has the same shape.
const PAN = new RegExp(
  `(?<![A-Za-z0-9])(?:[A-Z]{3}[ABCFGHJLPT][A-Z]${GAP}{0,3}\\d{4}${GAP}{0,3}[A-Z]|[a-z]{3}[abcfghjlpt][a-z]\\d{4}[a-z])(?![A-Za-z0-9])`,
  'u',
);

const IBAN_IN_CAPITALS = new RegExp(
  `(?<![A-Za-z0-9])[A-Z]{2}(?:${GAP}*\\d){2}(?:${GAP}*[A-Z0-9]){11,30}(?![A-Za-z0-9])`,
  'gu',
);
const IBAN_UNDIVIDED = /(?<![A-Z0-9])[A-Z]{2}\d{2}[A-Z0-9]{11,30}(?![A-Z0-9])/giu;
const SHORTEST_IBAN = 15;

export function secretIn(text: string): SecretKind | undefined {
  const plain = plainText(text);
  const joined = plain.replace(DIGIT_RUN, digitsOf);
  const undated = plain.replace(DATES, ' date ');
  const undatedJoined = undated.replace(DIGIT_RUN, digitsOf);

  if (holdsIban(plain)) return 'bank';
  if (holdsKey(plain) || holdsKey(joined)) return 'key';
  if (PAN.test(joined) || holdsVoterNumber(joined)) return 'id';
  if (LOGIN_IN_ADDRESS.test(joined) || namesSecret(PASSWORD_WORD, undatedJoined)) return 'password';
  if (namesSecret(KEY_WORD, undatedJoined)) return 'key';
  if (namesToken(undatedJoined)) return 'key';
  return secretNumberIn(undated);
}

function plainText(text: string): string {
  return (
    text
      .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
      // Putting a long run of marks in order takes time that grows with the square of its length.
      // U+FF9E and U+FF9F are letters that become marks.
      .replace(/([\p{M}\uff9e\uff9f]{4})[\p{M}\uff9e\uff9f]+/gu, '$1')
      .normalize('NFKC')
      .replace(/[\s\p{Cc}\u2800]+/gu, ' ')
      .replace(/(?!\d)\p{Nd}/gu, plainDigit)
  );
}

// Unicode keeps the ten digits of every script side by side, from zero to nine.
function plainDigit(digit: string): string {
  const code = digit.codePointAt(0) ?? 0;
  let first = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first -= 1;
  return String((code - first) % 10);
}

function anyWord(words: string[]): RegExp {
  const endings = 's|ta|ti|er|টা|টি|টির|টার|ের|এর';
  return new RegExp(
    `(?<![\\p{L}\\p{M}])(?:${plainText(words.join('|'))})(?:${plainText(endings)})?(?![\\p{L}\\p{M}])`,
    'iu',
  );
}

function wordSet(words: string): Set<string> {
  const separate = plainText(words).split(' ');
  return new Set(separate.map((word) => word.replace('_', ' ')));
}

function digitsOf(run: string): string {
  return run.replace(/\D/gu, '');
}

function holdsVoterNumber(text: string): boolean {
  for (const match of text.matchAll(VOTER_NUMBER)) {
    const end = match.index + match[0].length;
    const before = text.slice(Math.max(0, match.index - BESIDE_CHARACTERS), match.index);
    if (VOTER_WORDS.test(before)) return true;
    if (VOTER_WORDS.test(text.slice(end, end + BESIDE_CHARACTERS))) return true;
  }
  return false;
}

function secretNumberIn(undated: string): SecretKind | undefined {
  for (const match of undated.matchAll(DIGIT_RUN)) {
    const run = match[0];
    const end = match.index + run.length;
    const before = undated.slice(Math.max(0, match.index - BESIDE_CHARACTERS), match.index);
    const after = undated.slice(end, end + BESIDE_CHARACTERS);
    const kind = kindOfNumber(run, before, after);
    if (kind) return kind;
  }
  for (const [groups] of undated.matchAll(GROUPS_OF_FOUR)) {
    const kind = kindByCheckDigit(groups);
    if (kind) return kind;
  }
  return undefined;
}

function kindByCheckDigit(groups: string): SecretKind | undefined {
  if (groups.split(/\D/u).every(isYear)) return undefined;
  const digits = digitsOf(groups);
  if (digits.length === 12) return passesVerhoeff(digits) ? 'id' : undefined;
  return passesLuhn(digits) ? 'card' : undefined;
}

function kindOfNumber(run: string, before: string, after: string): SecretKind | undefined {
  const digits = digitsOf(run);
  const isBeside = (words: RegExp) => words.test(before) || words.test(after);
  const isListOfYears = run.split(/\D+/u).every(isYear);

  if (digits.length >= 13 && !isListOfYears) {
    if (digits.length <= 19 && passesLuhn(digits)) return 'card';
    if (isBeside(BANK_WORDS) && digits.length <= 18) return 'bank';
    return 'long_number';
  }
  if (digits.length === 12 && !isListOfYears) {
    if (isBeside(AADHAAR_WORDS) || isBeside(PROVIDENT_FUND_WORDS)) return 'id';
    // One phone number in ten with its country code passes the check digit too.
    if (!before.endsWith('+') && passesVerhoeff(digits)) return 'id';
  }
  if (hasNumberOf(run, 9, 9) && isBeside(SOCIAL_SECURITY_WORDS)) return 'id';
  if (hasNumberOf(run, 6, 9) && isBeside(PASSPORT_WORDS)) return 'id';
  if (hasNumberOf(run, 9, 18) && isBeside(BANK_WORDS)) return 'bank';
  if (hasNumberOf(run, 3, 8) && isBeside(CARD_CODE_WORDS)) return 'code';
  if (hasNumberOf(run, 4, 8) && isBeside(CODE_WORDS)) return 'code';
  return undefined;
}

// Two numbers side by side read as one run, so each undivided part is measured as well.
function hasNumberOf(run: string, fewest: number, most: number): boolean {
  const numbers = [digitsOf(run), ...run.split(/\D+/u)];
  return numbers.some((number) => number.length >= fewest && number.length <= most);
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let place = 0; place < digits.length; place += 1) {
    const digit = Number(digits[digits.length - 1 - place]);
    const weighted = place % 2 === 1 ? digit * 2 : digit;
    sum += weighted > 9 ? weighted - 9 : weighted;
  }
  return sum % 10 === 0;
}

// The tables of the Verhoeff check digit, which Aadhaar numbers end with.
const VERHOEFF_PRODUCTS = [
  '0123456789',
  '1234067895',
  '2340178956',
  '3401289567',
  '4012395678',
  '5987604321',
  '6598710432',
  '7659821043',
  '8765932104',
  '9876543210',
];
const VERHOEFF_ORDERS = [
  '0123456789',
  '1576283094',
  '5803796142',
  '8916043527',
  '9453126870',
  '4286573901',
  '2793806415',
  '7046913258',
];

function passesVerhoeff(digits: string): boolean {
  let check = 0;
  for (let place = 0; place < digits.length; place += 1) {
    const digit = Number(digits[digits.length - 1 - place]);
    const moved = Number(VERHOEFF_ORDERS[place % 8]?.[digit]);
    check = Number(VERHOEFF_PRODUCTS[check]?.[moved]);
  }
  return check === 0;
}

function holdsIban(plain: string): boolean {
  const candidates = [...plain.matchAll(IBAN_IN_CAPITALS), ...plain.matchAll(IBAN_UNDIVIDED)];
  return candidates.some(([candidate]) => startsWithIban(candidate));
}

// Capitals that follow the number are part of the candidate, so each shorter length is tried.
function startsWithIban(candidate: string): boolean {
  const characters = candidate.replace(/[^A-Za-z0-9]/gu, '');
  for (let length = characters.length; length >= SHORTEST_IBAN; length -= 1) {
    if (passesIbanCheck(characters.slice(0, length))) return true;
  }
  return false;
}

function passesIbanCheck(iban: string): boolean {
  let remainder = 0;
  for (const character of iban.slice(4) + iban.slice(0, 4)) {
    const value = Number.parseInt(character, 36);
    remainder = (remainder * (value > 9 ? 100 : 10) + value) % 97;
  }
  return remainder === 1;
}

function holdsKey(plain: string): boolean {
  if (KEY_PREFIXES.test(plain)) return true;
  if (PRIVATE_KEY_BLOCK.test(plain)) return true;
  if (JSON_WEB_TOKEN.test(plain)) return true;
  return (plain.match(LONG_TOKEN) ?? []).some(isMixedToken);
}

function isMixedToken(token: string): boolean {
  const kinds = [/[a-z]/, /[A-Z]/, /\d/].filter((kind) => kind.test(token));
  if (kinds.length < 2) return false;
  return !token.split(TOKEN_JOINT).every((part) => PART_OF_A_NAME.test(part));
}

function namesSecret(secretWord: RegExp, text: string): boolean {
  for (const match of text.matchAll(secretWord)) {
    const end = match.index + match[0].length;
    const before = text.slice(Math.max(0, match.index - BESIDE_CHARACTERS), match.index);
    const after = text.slice(end, end + BESIDE_CHARACTERS);
    if (givesSecret(before, after)) return true;
  }
  return false;
}

function namesToken(text: string): boolean {
  for (const match of text.matchAll(TOKEN_IS)) {
    const start = match.index + match[0].length;
    const after = text.slice(start, start + BESIDE_CHARACTERS);
    if (wordsOf(after).some(looksMadeUp)) return true;
    const next = after.split(' ').find((word) => !FILLER_WORDS.has(word.toLowerCase())) ?? '';
    if (/\p{L}/u.test(next) && /\d/u.test(next)) return true;
    if (wordsOf(next).some(isPlainNumber)) return true;
  }
  return false;
}

function givesSecret(before: string, after: string): boolean {
  if (wordsOf(after).some(looksMadeUp)) return true;
  for (const [inFront] of before.matchAll(WORDS_IN_FRONT)) {
    const word = lastWordOf(inFront);
    if (looksMadeUp(word) || isPlainNumber(word)) return true;
  }

  const firstSentence = after.split(SENTENCE_END, 1)[0] ?? '';
  let sentence = firstSentence.replace(LENGTH_OR_AGE, '').replace(JOINING_SIGN, ' is ');
  if (CHANGE_WORD.test(before)) sentence = sentence.replace(/ to (?=\S)/gu, ' is ');
  const words = wordsOf(sentence);
  const firstOther = words.find((word) => !JOINING_WORDS.has(word) && !FILLER_WORDS.has(word));
  if (firstOther && POLICY_WORDS.has(firstOther)) return false;
  const plainWord = lastWordOf(PLAIN_WORD_IN_FRONT.exec(before)?.[1]);
  if (plainWord && canBeSecret(plainWord)) return true;
  return SEPARATOR.test(sentence) || givesSecretNext(words);
}

function givesSecretNext(words: string[]): boolean {
  if (words.some(isPlainNumber)) return true;

  let secretIsNext = true;
  for (const [place, word] of words.entries()) {
    // "The password and the user name are ..." still gives the password.
    if (CLAUSE_WORDS.has(word) && place > 0) return false;
    if (FILLER_WORDS.has(word)) continue;
    if (JOINING_WORDS.has(word)) {
      secretIsNext = true;
      continue;
    }
    if (secretIsNext && canBeSecret(word)) return true;
    secretIsNext = false;
  }
  return false;
}

function canBeSecret(word: string): boolean {
  const everydayWords = [FILLER_WORDS, CLAUSE_WORDS, ORDINARY_WORDS];
  return !everydayWords.some((words) => words.has(word));
}

function lastWordOf(text = ''): string {
  return wordsOf(text).at(-1) ?? '';
}

function wordsOf(text: string): string[] {
  return (text.match(WORD_OF_SENTENCE) ?? []).map((word) => word.toLowerCase().replace('’', "'"));
}

// Letters with digits or signs among them, but not a count such as "12characters", nor an address
// of a mailbox.
function looksMadeUp(word: string): boolean {
  if (word.length < 6 || /^\d{1,3}\p{L}+$/u.test(word)) return false;
  if (/^[^@]+@[^@]+$/u.test(word)) return /[\d!#$%^&*]/u.test(word);
  if (/[\p{L}\d][!#$%^&*@]+[\p{L}\d]/u.test(word)) return true;
  return /\p{L}/u.test(word) && /\d/u.test(word);
}

function isPlainNumber(word: string): boolean {
  return /^\d{4,}$/u.test(word) && !isYear(word);
}

function isYear(number: string): boolean {
  return /^(?:19|20)\d\d$/u.test(number);
}
