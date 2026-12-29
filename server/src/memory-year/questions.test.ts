import { describe, expect, test } from 'vitest';
import { secretIn } from '../memory-secrets.ts';
import { cleanMemoryText, contentWords } from '../memory-words.ts';
import { ADDED_FACTS, type AddedFact } from './added-facts.ts';
import {
  HELD_OUT_NO_MEMORY_MESSAGES,
  HELD_OUT_QUESTIONS,
  type Message,
  NO_MEMORY_MESSAGES,
  QUESTIONS,
  type Question,
  TUNING_NO_MEMORY_MESSAGES,
  TUNING_QUESTIONS,
} from './questions.ts';
import {
  ANSWERS,
  type Answer,
  CHANGED_ANSWERS,
  OLD_ANSWERS,
  SUBJECTS,
  YEAR_END,
  YEAR_START,
} from './year.ts';

const BENGALI = /\p{Script=Bengali}/u;
const DEVANAGARI = /\p{Script=Devanagari}/u;
// Words that only a Hindi or Bengali sentence in Latin letters holds.
const ROMANISED =
  /\b(hai|hain|mein|mujhe|mera|mere|ko|ka|ke|amar|amader|ami|er|ache|te|hole|jata|hota|ekhon)\b/i;

const subjectNames = Object.values(SUBJECTS).flat();

function isHindiOrBengali(text: string): boolean {
  return BENGALI.test(text) || DEVANAGARI.test(text) || ROMANISED.test(text);
}

function namesASubject(text: string): boolean {
  return subjectNames.some((name) => text.includes(name));
}

function isWholeMessage(fact: AddedFact): boolean {
  return /^Owner: ".+"$/u.test(fact.text);
}

function factsOf(part: AddedFact['part']): AddedFact[] {
  return ADDED_FACTS.filter((fact) => fact.part === part);
}

const oldKeys = new Set(
  ANSWERS.slice(CHANGED_ANSWERS, CHANGED_ANSWERS + OLD_ANSWERS).map(({ key }) => key),
);

// The words of each added fact that answer a question about it.
const ADDED_DETAILS: Record<string, string> = {
  'extension/Yamira': '214',
  'interview/Bodhi': '6 November',
  'baby/Ruzan': 'July',
  'band/Chirag': 'Tin Lantern',
  'flight/Ashwen': 'four Friday',
  'room/Jorun': 'university',
  'craft/Maelis': 'silver',
  'scholarship/Devlo': 'council',
  'book/Kestan': 'pahadon',
  'sleep/Talvik': 'halki',
  'party/Harluk': 'terrace',
  'benches/Tevzoli Square': 'fountain',
  'temper/Corvin': 'chup',
  'dance/Junaro': 'bachchader',
  'donations/Wizvum': 'jama kapor',
  'heights/Parvik': 'ऊँचाई',
  'newsletter/Mazuvik': 'Marathi English',
  'luggage/Vemzoq station': 'platform two',
  'adapter/Yovzik projector': 'HDMI adapter',
  'surprises/Sarvani': 'pasand',
  'logo/Tivvox': 'Ulvia',
  'snoring/Tobren': 'নাক',
  'bangla/Ulvia': 'পড়তে',
  'bargaining/Kelvozu Bazaar': 'fixed দরদাম',
  'minibus/Grazvim': 'minibus twelve',
  'everyday/ladder': 'caretaker basement',
  'everyday/suitcases': 'loft',
  'everyday/lawyer': 'Zubeda Merchant',
  'everyday/tent': 'Dilip',
  'everyday/mattress': '2021',
  'everyday/vacuum': 'K bags',
  'everyday/birth-certificate': 'bank locker',
  'everyday/newspaper': 'December',
  'everyday/electrician': 'Gobinda',
  'everyday/trekking-shoes': 'balcony',
  'everyday/wall-paint': 'peeli',
  'everyday/mosquitoes': 'coil',
  'everyday/letters': 'kather baksho',
  'everyday/rainy-day': 'khichuri',
  'everyday/iron': 'mashir',
  'everyday/plane-seat': 'aisle',
  'everyday/first-aid': 'cabinet',
  'everyday/chickenpox': 'chickenpox',
  'everyday/smoking': 'April',
  'everyday/first-language': 'Tulu',
  'everyday/leaving-home': 'nine',
  'everyday/weight': '৬৮',
  'everyday/eggs': 'boiled',
  'everyday/time-off': 'August',
  'everyday/chemist': 'corner',
  'surname/Veska': 'Marwick',
  'shop/Sohrab': 'cinema',
  'visa/Kiyan': 'September',
  'exams/Ritvi': 'March',
  'mother/Ovelle': 'Romola',
  'colour/Cyrah': 'teal',
  'tuition/Urvik': 'Tuesdays Fridays',
  'restaurant/Ishmel': 'highway',
  'age/Hridan': '34',
  'singing/Eshani': 'shaadiyon',
  'day-off/Fiza': 'Thursday',
  'water/Nimvoxa Colony': 'subah',
  'friend/Ojasvi': 'college',
  'height/Udyan': 'chho',
  'fee/Brivvox': 'dusho',
  'vegetarian/Kavesh': 'vegetarian',
  'registration/Fivzora': '15 March',
  'cash/Rasvoqi Crossing': 'chemist',
  'charger/Mavzuk drill': 'पेटी',
  'lift/Jyotra': 'seedhi',
  'contact/Hozzuvi': 'Dhrisa',
  'car-sick/Tirzah': 'বমি',
  'instrument/Mitul': 'তবলা',
  'closed/Pemzuvo Arcade': 'বৃহস্পতিবার',
  'start/Cavzumi': '2018',
  'everyday/winter-clothes': 'trunk bed',
  'everyday/scissors': 'nail',
  'everyday/water-filter': 'May',
  'everyday/tailor': 'Iqbal',
  'everyday/rubbish': 'Mondays Thursdays',
  'everyday/neighbour': 'Purnima Kundu',
  'everyday/library': 'June',
  'everyday/washing-machine': 'August 2027',
  'everyday/passport': 'February',
  'everyday/cupboard-key': 'chawal',
  'everyday/milk': 'chhe',
  'everyday/vegetables': 'Budhwar',
  'everyday/plumber': 'Nimai',
  'everyday/pillows': 'duto',
  'everyday/socks': 'drawer',
  'everyday/swimming': 'swim',
  'everyday/tea': 'sugar',
  'everyday/manager': 'Farida Sethna',
  'everyday/batteries': 'fridge',
  'everyday/water-valve': 'sink',
  'everyday/degree': 'botany',
  'everyday/walk': 'canal',
  'everyday/chilli': 'ঝাল',
  'everyday/haircut': 'Salim',
  'everyday/polling-booth': 'school',
  'job/Tobren': 'physiotherapist',
  'city/Ishvik': 'Nagpur',
  'pet/Maelis': 'Biscuit',
  'birthday/Zorvan': '১৭ আগস্ট',
  'child/Pavlen': 'Tuli',
  'vehicle/Devlo': 'yellow hatchback',
  'shirt-size/Kestan': 'XL',
  'left-handed/Miravi': 'left',
  'sibling/Talvik': 'pilot',
  'anniversary/Harluk': '3rd December',
  'flat/Corvin': '402',
  'hometown/Elsabe': 'Shillong',
  'spouse/Junaro': 'অঙ্ক',
  'commute/Mohvin': 'train',
  'shift/Parvik': 'night',
  'hearing/Sarvani': 'left aid',
  'nickname/Ulvia': 'Mimi',
  'funding/Tavzim': 'town library',
  'members/Lozuki': 'baro',
  'uniform/Kivvora': 'maroon',
  'treasurer/Nivvok': 'Wynola',
  'road/Kavzun Hill': 'closes',
  'parking/Morvazi market': 'school ground',
  'ferry/Dhelvok Ghat': 'ten rupees',
  'given-by/Nivzo phone': 'cousin',
  'everyday/blood-group': 'positive',
  'everyday/penicillin': 'penicillin',
  'everyday/thyroid': 'thyroid',
  'everyday/family-doctor': 'Anwesha Lahiri',
  'everyday/knee': 'left',
  'everyday/rent': '14500',
  'everyday/landlord': 'Haldar',
  'everyday/gas': 'মায়ের maa mayer',
  'everyday/router': 'sofa',
  'everyday/meter': 'sirir',
  'everyday/inverter': 'three',
  'everyday/insurance': 'October',
  'everyday/deposit': '6000',
  'everyday/salary': 'shesh',
  'everyday/tax-papers': 'suitcase',
  'everyday/mother-home': 'শিলিগুড়িতে Siliguri',
  'everyday/sister': 'Mitali',
  'everyday/father': 'headmaster',
  'everyday/niece': 'four',
  'everyday/grandmother': 'nobboi ninety',
  'everyday/waking': 'five',
  'everyday/no-meat': 'veg',
  'everyday/reading': 'pages',
  'everyday/pen': 'fountain',
  'everyday/fennel': 'fennel',
  'job/Anvira': 'architect',
  'city/Brisco': 'Kochi',
  'pet/Ferran': 'billiyan',
  'birthday/Hestia': '2nd February',
  'child/Kalyra': 'Neel',
  'vehicle/Meriva': 'white van',
  'shoe-size/Orsha': 'seven',
  'driving/Ravel': 'পারে',
  'sibling/Tanvik': 'Canada',
  'venue/Pazuvel': 'library',
  'goal/Sazvik': 'sau',
  'dogs/Sunzepik Bridge': 'allowed',
  'entry/Palvoxi Gardens': 'बीस',
  'receipt/Quavzo tablet': 'green',
  'present/Plovzi camera': 'uncle',
  'everyday/dentist': 'Ritam Rakshit',
  'everyday/migraine': 'lunch',
  'everyday/reading-glasses': 'five',
  'everyday/help': 'atta',
  'everyday/fuse': 'geyser microwave',
  'everyday/tulsi': 'তুলসী tulsi',
  'everyday/maintenance': '1800',
  'everyday/card': '22nd',
  'everyday/ladakh': 'Ladakh',
  'everyday/brother': 'Pune',
  'everyday/anniversary': 'मई',
  'everyday/school-bus': 'seven',
  'everyday/caffeine': 'four',
  'everyday/nails': 'nokh',
  'everyday/meditation': 'ध्यान',
};

function answerOf(question: Question): Answer {
  return ANSWERS.find(({ key }) => key === question.key) as Answer;
}

/** The row of the answer as every pattern of its topic words it. */
function rowsOf(answer: Answer): string[] {
  const patterns = [...answer.topic.english, ...answer.topic.mixed];
  return patterns.map((pattern) =>
    pattern.replace('{who}', answer.subject).replace('{what}', answer.detail),
  );
}

function languageAndForm({ language, text }: Message): string {
  if (language === 'english') return 'english';
  const isInScript = BENGALI.test(text) || DEVANAGARI.test(text);
  return `${language} ${isInScript ? 'script' : 'romanised'}`;
}

function countByLanguage(messages: Message[]): Record<string, number> {
  return count(messages, languageAndForm);
}

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{M}\p{Nd}]+/gu) ?? [];
}

function factOf(question: Question): AddedFact {
  return ADDED_FACTS.find(({ key }) => key === question.key) as AddedFact;
}

/** Everything a lookup can read of a fact. */
function heldBy(fact: AddedFact): string {
  return `${fact.text} ${fact.subjects.join(' ')} ${fact.searchWords}`;
}

function count<Item>(items: Item[], nameOf: (item: Item) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const name = nameOf(item);
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

const addedQuestions = [...TUNING_QUESTIONS, ...HELD_OUT_QUESTIONS].filter(
  (question) => !QUESTIONS.includes(question),
);

/** Each run of four words, so that a question that lifts a phrase from its row is caught. */
function runsOfFour(text: string): string[] {
  const words = wordsOf(text);
  return words.slice(3).map((_, start) => words.slice(start, start + 4).join(' '));
}

describe('the questions', () => {
  test('ask once about each of the 80 answers', () => {
    expect(QUESTIONS.map(({ key }) => key)).toEqual(ANSWERS.map(({ key }) => key));
  });

  test('are written in the script of the language they are marked with', () => {
    const wrong = [
      ...TUNING_QUESTIONS,
      ...HELD_OUT_QUESTIONS,
      ...TUNING_NO_MEMORY_MESSAGES,
      ...HELD_OUT_NO_MEMORY_MESSAGES,
    ].filter(
      ({ language, text }) =>
        (BENGALI.test(text) && language !== 'bengali') ||
        (DEVANAGARI.test(text) && language !== 'hindi'),
    );
    expect(wrong).toEqual([]);
  });

  test('never hold the detail that answers them, or the one before it', () => {
    const wrong = QUESTIONS.filter((question) => {
      const answer = answerOf(question);
      const asked = contentWords(question.text);
      const details = `${answer.detail} ${answer.earlierDetail ?? ''}`;
      const subject = contentWords(answer.subject);
      return [...contentWords(details)].some((word) => asked.has(word) && !subject.has(word));
    });
    expect(wrong).toEqual([]);
  });

  test('do not copy the text of their answer, however it is worded', () => {
    const wrong = QUESTIONS.filter((question) => {
      const asked = question.text.toLowerCase();
      const phrases = new Set(runsOfFour(question.text));
      return rowsOf(answerOf(question)).some(
        (row) =>
          asked.includes(row.toLowerCase()) || runsOfFour(row).some((run) => phrases.has(run)),
      );
    });
    expect(wrong).toEqual([]);
  });

  test('share a content word with every wording of at least 8 of the 16 old answers', () => {
    const sharing = QUESTIONS.filter((question) => {
      if (!oldKeys.has(question.key)) return false;
      const asked = contentWords(question.text);
      return rowsOf(answerOf(question)).every((row) =>
        [...contentWords(row)].some((word) => asked.has(word)),
      );
    });
    expect(sharing.length).toBeGreaterThanOrEqual(8);
  });
});

describe('the tuning part', () => {
  test('is the 80 questions of the year as written and 130 on the tuning facts', () => {
    expect(TUNING_QUESTIONS.slice(0, 80)).toEqual(QUESTIONS);
    expect(count(QUESTIONS, ({ form }) => form)).toEqual({ 'as written': 80 });
    const added = TUNING_QUESTIONS.slice(80);
    expect(added.map(({ key }) => key).toSorted()).toEqual(
      factsOf('tuning')
        .map(({ key }) => key)
        .toSorted(),
    );
  });

  test('has its languages and forms in these shares', () => {
    expect(countByLanguage(QUESTIONS)).toEqual({
      english: 48,
      'hindi script': 8,
      'hindi romanised': 8,
      'bengali script': 8,
      'bengali romanised': 8,
    });
    const added = TUNING_QUESTIONS.slice(80);
    expect(countByLanguage(added)).toEqual({
      english: 59,
      'hindi script': 14,
      'hindi romanised': 24,
      'bengali script': 12,
      'bengali romanised': 21,
    });
    expect(count(added, ({ form }) => form)).toEqual({
      'as written': 54,
      respelled: 49,
      'no shared word': 27,
    });
    expect(count(added, (question) => factOf(question).kind)).toEqual({
      person: 102,
      preference: 13,
      project: 10,
      plan: 3,
      decision: 2,
    });
  });

  test('has the 30 messages of the year and 50 more', () => {
    expect(TUNING_NO_MEMORY_MESSAGES.slice(0, 30)).toEqual(NO_MEMORY_MESSAGES);
    expect(countByLanguage(NO_MEMORY_MESSAGES)).toEqual({
      english: 20,
      'hindi script': 2,
      'hindi romanised': 3,
      'bengali script': 3,
      'bengali romanised': 2,
    });
    expect(countByLanguage(TUNING_NO_MEMORY_MESSAGES.slice(30))).toEqual({
      english: 29,
      'hindi script': 5,
      'hindi romanised': 5,
      'bengali script': 5,
      'bengali romanised': 6,
    });
  });
});

describe('the held-out part', () => {
  test('asks once about each of the 50 held-out facts', () => {
    expect(HELD_OUT_QUESTIONS.map(({ key }) => key).toSorted()).toEqual(
      factsOf('held-out')
        .map(({ key }) => key)
        .toSorted(),
    );
  });

  test('has its languages and forms in these shares', () => {
    expect(countByLanguage(HELD_OUT_QUESTIONS)).toEqual({
      english: 22,
      'hindi script': 5,
      'hindi romanised': 10,
      'bengali script': 5,
      'bengali romanised': 8,
    });
    expect(count(HELD_OUT_QUESTIONS, ({ form }) => form)).toEqual({
      'as written': 21,
      respelled: 19,
      'no shared word': 10,
    });
    expect(count(HELD_OUT_QUESTIONS, (question) => factOf(question).kind)).toEqual({
      person: 39,
      preference: 5,
      project: 4,
      plan: 1,
      decision: 1,
    });
  });

  // On a phone the apostrophe is often left out, so "miras" is to be read as the name "Mira".
  test('asks at least 5 times with a possessive that lacks its apostrophe', () => {
    const possessives = HELD_OUT_QUESTIONS.filter((question) => {
      const { text } = question;
      const names = factOf(question).subjects.map((name) => name.toLowerCase());
      return !/['’]/u.test(text) && names.some((name) => wordsOf(text).includes(`${name}s`));
    });
    expect(possessives.length).toBeGreaterThanOrEqual(5);
  });

  test('asks at least 5 plain everyday questions that share one word with their fact', () => {
    const sharingOne = HELD_OUT_QUESTIONS.filter((question) => {
      const fact = factOf(question);
      if (question.form !== 'as written' || fact.about !== 'everyday') return false;
      const held = contentWords(heldBy(fact));
      return [...contentWords(question.text)].filter((word) => held.has(word)).length === 1;
    });
    expect(sharingOne.length).toBeGreaterThanOrEqual(5);
  });

  // Nothing but the thing itself tells which fact is meant.
  test('asks at least 4 everyday questions whose only content word is the thing asked about', () => {
    const naming = HELD_OUT_QUESTIONS.filter((question) => {
      const fact = factOf(question);
      const [thing, ...others] = contentWords(question.text);
      if (fact.about !== 'everyday' || thing === undefined || others.length > 0) return false;
      return contentWords(fact.text).has(thing);
    });
    expect(naming.length).toBeGreaterThanOrEqual(4);
  });

  test('has at least 4 messages of three words or more with one content word', () => {
    const withOne = HELD_OUT_NO_MEMORY_MESSAGES.filter(
      ({ text }) => contentWords(text).size === 1 && wordsOf(text).length >= 3,
    );
    expect(withOne.length).toBeGreaterThanOrEqual(4);
  });

  test('has 20 messages of its own, at least 8 with a word that a memory holds', () => {
    expect(countByLanguage(HELD_OUT_NO_MEMORY_MESSAGES)).toEqual({
      english: 12,
      'hindi script': 2,
      'hindi romanised': 2,
      'bengali script': 2,
      'bengali romanised': 2,
    });
    const memoryWords = contentWords(ADDED_FACTS.map(heldBy).join(' '));
    const sharing = HELD_OUT_NO_MEMORY_MESSAGES.filter(({ text }) =>
      [...contentWords(text)].some((word) => memoryWords.has(word)),
    );
    expect(sharing.length).toBeGreaterThanOrEqual(8);
  });
});

describe('the questions on the added facts', () => {
  test('do not copy the text of their fact', () => {
    const wrong = addedQuestions.filter((question) => {
      const fact = factOf(question);
      const phrases = new Set(runsOfFour(question.text));
      return runsOfFour(fact.text).some((run) => phrases.has(run));
    });
    expect(wrong).toEqual([]);
  });

  test('never hold the detail that answers them', () => {
    expect(Object.keys(ADDED_DETAILS).toSorted()).toEqual(
      ADDED_FACTS.map(({ key }) => key).toSorted(),
    );
    const missingFromFact = ADDED_FACTS.filter((fact) => {
      const words = new Set(wordsOf(heldBy(fact)));
      return !wordsOf(ADDED_DETAILS[fact.key] as string).some((word) => words.has(word));
    });
    expect(missingFromFact).toEqual([]);
    const wrong = addedQuestions.filter((question) => {
      const asked = new Set(wordsOf(question.text));
      return wordsOf(ADDED_DETAILS[question.key] as string).some((word) => asked.has(word));
    });
    expect(wrong).toEqual([]);
  });
});

describe('respelled', () => {
  test('is at least 15 held out and 49 for tuning, in English, Hindi and Bengali', () => {
    const inLatinLetters = (questions: Question[]) =>
      countByLanguage(questions.filter(({ form }) => form === 'respelled'));
    expect(inLatinLetters(HELD_OUT_QUESTIONS)).toEqual({
      english: 7,
      'hindi romanised': 7,
      'bengali romanised': 5,
    });
    expect(inLatinLetters(TUNING_QUESTIONS)).toEqual({
      english: 18,
      'hindi romanised': 17,
      'bengali romanised': 14,
    });
  });

  test('has the typed word in the question and the other spelling only in the fact', () => {
    const wrong = addedQuestions.filter((question) => {
      if (question.form !== 'respelled') return question.respelling !== undefined;
      const { asked, stored } = question.respelling ?? { asked: '', stored: '' };
      const words = wordsOf(question.text);
      const isTyped = words.includes(asked);
      const isHeld = wordsOf(heldBy(factOf(question))).includes(stored);
      return !asked || asked === stored || !isTyped || !isHeld || words.includes(stored);
    });
    expect(wrong).toEqual([]);
  });

  // Another word of the fact would find it without the respelling.
  test('hangs on the respelled word in at least 15 held-out questions', () => {
    const inManyRows = contentWords('te kore');
    const hanging = HELD_OUT_QUESTIONS.filter((question) => {
      if (question.form !== 'respelled') return false;
      const fact = factOf(question);
      const held = contentWords(heldBy(fact));
      const names = contentWords(fact.about === 'name' ? fact.subjects.join(' ') : '');
      return [...contentWords(question.text)].every(
        (word) => !held.has(word) || names.has(word) || inManyRows.has(word),
      );
    });
    expect(hanging.length).toBeGreaterThanOrEqual(15);
  });

  test('has no pair of spellings that stands in both parts', () => {
    const pairsOf = (questions: Question[]) =>
      questions.flatMap(({ respelling }) =>
        respelling ? [`${respelling.asked} ${respelling.stored}`] : [],
      );
    const tuned = new Set(pairsOf(TUNING_QUESTIONS));
    expect(pairsOf(HELD_OUT_QUESTIONS).filter((pair) => tuned.has(pair))).toEqual([]);
  });
});

describe('no shared word', () => {
  test('has no content word of its fact', () => {
    const wrong = addedQuestions.filter((question) => {
      if (question.form !== 'no shared word') return false;
      const held = contentWords(heldBy(factOf(question)));
      return [...contentWords(question.text)].some((word) => held.has(word));
    });
    expect(wrong).toEqual([]);
  });

  // A lookup may join two forms of a word, such as "write" and "writing".
  test('has no word that begins as a word of its fact does', () => {
    const wrong = addedQuestions.filter((question) => {
      if (question.form !== 'no shared word') return false;
      const beginnings = [...contentWords(heldBy(factOf(question)))]
        .filter((word) => word.length >= 4)
        .map((word) => word.slice(0, 4));
      return [...contentWords(question.text)].some((word) =>
        beginnings.some((beginning) => word.startsWith(beginning)),
      );
    });
    expect(wrong).toEqual([]);
  });
});

describe('the messages that need no memory', () => {
  const all = [...TUNING_NO_MEMORY_MESSAGES, ...HELD_OUT_NO_MEMORY_MESSAGES];

  test('are 80 for tuning and 20 held out, none twice', () => {
    expect(TUNING_NO_MEMORY_MESSAGES).toHaveLength(80);
    expect(HELD_OUT_NO_MEMORY_MESSAGES).toHaveLength(20);
    expect(new Set(all.map(({ text }) => text)).size).toBe(100);
  });

  test('name nobody and nothing that the year speaks of', () => {
    // A place or a product is also named by its first word alone.
    const names = subjectNames.map((name) => name.split(' ')[0] as string);
    const wrong = all.filter(({ text }) => names.some((name) => text.includes(name)));
    expect(wrong).toEqual([]);
  });

  // The owner has these, so a message about the owner's own one is helped by the year.
  test('of the year speak of no product that the owner has', () => {
    const productWords = contentWords(SUBJECTS.product.join(' '));
    const wrong = NO_MEMORY_MESSAGES.filter(({ text }) =>
      [...contentWords(text)].some((word) => productWords.has(word)),
    );
    expect(wrong).toEqual([]);
  });
});

describe('added facts', () => {
  test('are 180, 50 held out and 130 for tuning, half of each part about a name', () => {
    expect(ADDED_FACTS).toHaveLength(180);
    expect(new Set(ADDED_FACTS.map(({ key }) => key)).size).toBe(180);
    expect(new Set(ADDED_FACTS.map(({ text }) => text)).size).toBe(180);
    for (const [part, factCount] of [
      ['held-out', 50],
      ['tuning', 130],
    ] as const) {
      const facts = factsOf(part);
      expect(facts).toHaveLength(factCount);
      expect(facts.filter(({ about }) => about === 'name')).toHaveLength(factCount / 2);
    }
  });

  test('about a name hold a subject of the year, and the everyday ones none', () => {
    const wrong = ADDED_FACTS.filter((fact) =>
      fact.about === 'name'
        ? !namesASubject(fact.text) || !fact.subjects.some((name) => subjectNames.includes(name))
        : namesASubject(`${fact.text} ${fact.subjects.join(' ')}`),
    );
    expect(wrong).toEqual([]);
  });

  test('are in Hindi or Bengali at least 66 times, in script and in Latin letters', () => {
    const texts = ADDED_FACTS.map(({ text }) => text).filter(isHindiOrBengali);
    const inScript = texts.filter((text) => BENGALI.test(text) || DEVANAGARI.test(text));
    expect(texts.length).toBeGreaterThanOrEqual(66);
    expect(inScript.length).toBeGreaterThanOrEqual(18);
    expect(texts.length - inScript.length).toBeGreaterThanOrEqual(18);
  });

  test('are a whole message with no search words in a third of each part or more', () => {
    for (const part of ['held-out', 'tuning'] as const) {
      const facts = factsOf(part);
      expect(facts.filter(isWholeMessage).length).toBeGreaterThanOrEqual(facts.length / 3);
    }
    const wrong = ADDED_FACTS.filter((fact) => {
      if (isWholeMessage(fact)) {
        return fact.searchWords !== '' || fact.subjects.some((name) => !fact.text.includes(name));
      }
      const wordCount = fact.searchWords.split(' ').length;
      return wordCount < 5 || wordCount > 8 || !/^[A-Za-z ]+$/.test(fact.searchWords);
    });
    expect(wrong).toEqual([]);
  });

  test('are one line that is kept as it is and holds no secret, saved within the year', () => {
    const wrong = ADDED_FACTS.filter(
      ({ text, savedAt }) =>
        cleanMemoryText(text) !== text ||
        secretIn(text) !== undefined ||
        savedAt < YEAR_START ||
        savedAt >= YEAR_END,
    );
    expect(wrong).toEqual([]);
  });

  test('have no key that an answer of the year has', () => {
    const answerKeys = new Set(ANSWERS.map(({ key }) => key));
    expect(ADDED_FACTS.filter(({ key }) => answerKeys.has(key))).toEqual([]);
  });
});
