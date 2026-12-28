// A made-up year of what one person tells an assistant, to measure how well a memory is found.
// Every name in it is invented.
import type { MemoryKind } from '../memory.ts';

export const SAVES = 10_000;
export const CHANGED_FACTS = 350;
export const CHANGED_ANSWERS = 24;
export const OLD_ANSWERS = 16;
export const ANSWER_COUNT = 80;
const REPEATS = 420;

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const INDIA_AHEAD_OF_UTC_MILLISECONDS = 5.5 * 60 * 60 * 1000;
const YEAR_DAYS = 365;
export const YEAR_START = new Date('2025-01-01T00:00:00+05:30');
export const YEAR_END = new Date(YEAR_START.getTime() + YEAR_DAYS * DAY_MILLISECONDS);
// The old answers are saved and never touched again within these first days of the year.
const OLD_ANSWER_DAYS = 30;

const words = (list: string) => list.split(' ');
const phrases = (list: string) => list.split(', ');

export type SubjectType = 'person' | 'project' | 'place' | 'product';

export const SUBJECTS: Record<SubjectType, string[]> = {
  person: words(
    'Ruvina Tobren Ishvik Maelis Zorvan Nyrah Pavlen Sorika Devlo Aruni Kestan Miravi Obrin Talvik Ysenne Harluk Vidana Corvin Elsabe Rishan Junaro Lirael Mohvin Nesrin Parvik Sarvani Tamrel Ulvia Varesh Wynola Zaiden Anvira Brisco Delmira Ferran Gauvi Hestia Ivaro Jalveer Kalyra Lomvi Meriva Nalvik Orsha Prithu Quenby Ravel Sefira Tanvik Umara Veska Yolvan Zerina Aldrik Bhavari Cyrah Dorvan Eshani Falguni Gorvik Hemvi Indrel Jyotra Kavesh Lusine Madhur Nirvek Ovelle Piyali Ruzan Sohrab Tirzah Urvik Vanya Yamira Zubin Ashwen Bodhi Chirag Dhrisa Evren Fiza Girik Hridan Ishmel Jorun Kiyan Lavnya Mitul Neoma Ojasvi Palash Ritvi Saanvik Tarini Udyan',
  ),
  project: words(
    'Tavzim Lozuki Kivvora Mozzuvi Nivvok Pazuvel Sazvik Quozim Brivvox Wizvum Inzuvek Fivzora Mazuvik Tivvox Rivzum Clazuvi Amzuvok Litzovi Grazvim Hozzuvi Druzvik Bluzvom Pezzuvok Juzvira Kezvomi Monzuvi Opzivok Cavzumi Duzvoni Evzomik Glazvuk Irvozi Juvzopa Lamvozu Manzivu Netzuvo Owzimik Pivzoku Razzivo Silvozuk',
  ),
  place: phrases(
    'Kavzun Hill, Morvazi market, Dhelvok Ghat, Sunzepik Bridge, Palvoxi Gardens, Ozzivel Lane, Tevzoli Square, Bhorvuz Lake, Vemzoq station, Lumvaxi Corner, Zafvok Terrace, Quivzor Park, Hazvim Ford, Nimvoxa Colony, Ashvuzi Yard, Kelvozu Bazaar, Ferzivok, Jalvuxi Road, Mivzopa Court, Uzzavik Steps, Cimvexo Meadow, Rasvoqi Crossing, Pemzuvo Arcade, Sozvemi Island, Wemzik Pier, Gulvixo Circle, Ilvazok Valley, Yavzomi, Chavzuni Enclave, Drivzum Fields',
  ),
  // All of them run on a battery, so that each part and each merit fits each one.
  product: phrases(
    'Nivzo phone, Kexvozi earpiece, Zumvik watch, Vexzuk speaker, Plovzi camera, Azvoqi torch, Tivzol trimmer, Quavzo tablet, Brivzu headset, Omzivi power bank, Sevzok keyboard, Luzvim radio, Mavzuk drill, Dovzix scooter, Huzvel hand fan, Cazvim doorbell, Fevzuk lamp, Wivzom mouse, Yovzik projector, Jazvop e-reader, Bevzul hand blender, Gozvik toothbrush, Ruvzat walkie-talkie, Pizvom massager, Lozvek voice recorder, Tevzoqi bike light, Nuzvar game pad, Kizvol weighing scale, Dazvum air pump, Mizvop photo frame',
  ),
};

const DETAILS = {
  dish: phrases(
    'pumpkin soup, lemon rice, mushroom curry, masala dosa, fish fry, khichdi, vegetable stew, egg roll, dal makhani, coconut chutney, stuffed paratha, noodle salad, mango pickle, semolina halwa, tomato chaat, curd rice, sesame brittle, paneer tikka, rice pudding, spinach fritters',
  ),
  drink: phrases(
    'filter coffee, ginger tea, lemon water, rose sherbet, cold coffee, buttermilk, green tea, black coffee, cardamom milk, sugarcane juice, tamarind juice, lassi, hot chocolate, barley water, mint soda, jaggery tea',
  ),
  pastime: phrases(
    'badminton, gardening, chess, watercolour painting, trail walking, pottery, cycling, birdwatching, crochet, carrom, swimming, sketching, baking bread, table tennis, stargazing, kite flying, photography, folk dancing, journaling, fishing',
  ),
  thing: phrases(
    'blue umbrella, steel tiffin box, travel charger, sewing kit, road map, torch, yoga mat, spare key ring, recipe book, rain jacket, folding stool, power strip, board game, thermos flask, pair of gloves, phone stand, sleeping bag, tripod',
  ),
  time: phrases(
    'Monday mornings, Tuesday evenings, Wednesday nights, Thursday afternoons, Friday evenings, Saturday mornings, Sunday afternoons, alternate Fridays, last Sundays, public holidays, weekday mornings, second Saturdays, Sunday nights, month ends',
  ),
  language: phrases(
    'Odia, Assamese, Konkani, Marathi, Tamil, French, Spanish, Japanese, sign language, Urdu, Nepali, Korean, German, Manipuri',
  ),
  ailment: phrases(
    'dust, peanuts, cat fur, strong perfume, shellfish, pollen, loud noise, too much sugar, fried food, cold water, bright screens, mushrooms, sesame, smoke',
  ),
  channel: phrases(
    'phone call, text message, voice note, letter, group chat, handwritten note, video call, shared calendar',
  ),
  tool: phrases(
    'shared spreadsheet, paper checklist, wall calendar, printed timetable, whiteboard, sticky note board, bound notebook, running document',
  ),
  step: phrases(
    'budget draft, venue booking, volunteer list, poster design, supplier visit, trial run, permission letter, final count, packing plan, guest list, price survey, handover notes, safety check, printing job',
  ),
  equipment: phrases(
    'folding table, tripod, torch, first aid box, portable speaker, folding stool, power strip, flip chart, cash box, banner stand, tool kit, projector screen',
  ),
  part: phrases('battery, power button, charging port, charging cable, casing, indicator light'),
  merit: phrases(
    'battery life, build quality, small size, simple controls, low weight, colour, long warranty, quiet running, easy cleaning, low price',
  ),
};

export type Topic = {
  id: string;
  area: string;
  kind: MemoryKind;
  about: SubjectType;
  details: keyof typeof DETAILS;
  /** Each is a statement with `{who}` for the subject and `{what}` for the detail. */
  english: string[];
  /** English mixed with Hindi or Bengali, in Latin letters or in the script. */
  mixed: string[];
};

function topic(
  id: string,
  area: string,
  kind: MemoryKind,
  about: SubjectType,
  details: keyof typeof DETAILS,
  english: string[],
  mixed: string[],
): Topic {
  return { id, area, kind, about, details, english, mixed };
}

// Every pattern of a topic states the same fact, so that one question fits a key in every year.
// biome-ignore format: one line for each language keeps the table short
export const TOPICS: Topic[] = [
  topic('likes-dish', 'food', 'preference', 'person', 'dish',
    ['The favourite dish of {who} is {what}', 'My friend {who} likes {what} more than any other food'],
    ['{who} ka favourite khana {what} hai, pakka', '{who} er favourite khabar {what}, eta sure', '{who} का favourite खाना {what} है']),
  topic('cooks-dish', 'food', 'person', 'person', 'dish',
    ['The best thing {who} cooks is {what}', 'Of all dishes {who} is best at making {what}'],
    ['{who} sabse accha {what} banata hai, taste ekdum mast', '{who} এর হাতের best রান্না হল {what}', '{who} er best ranna holo {what}, darun taste']),
  topic('drink', 'food', 'preference', 'person', 'drink',
    ['{who} starts every morning with {what}', 'For {who} the first drink of the day is {what}'],
    ['{who} ko subah sabse pehle {what} chahiye, warna mood off', '{who} এর দিন শুরু হয় {what} দিয়ে, office যাওয়ার আগে', '{who} को सुबह सबसे पहले {what} चाहिए, office से पहले']),
  topic('avoids', 'health', 'person', 'person', 'ailment',
    ['{who} has trouble with {what}', 'There is a problem for {who} with {what}'],
    ['{who} ko {what} se problem hoti hai, dhyan rakhna', '{who} এর {what} থেকে problem হয়', '{who} को {what} से problem होती है']),
  topic('pastime', 'free time', 'preference', 'person', 'pastime',
    ['The newest hobby of {who} is {what}', 'The latest thing {who} has taken up is {what}'],
    ['{who} ka naya hobby {what} hai, full time pass', '{who} এর নতুন hobby হল {what}', '{who} er notun hobby holo {what}']),
  topic('plays-with', 'free time', 'plan', 'person', 'pastime',
    ['{who} and I plan to try {what} together', 'I have a plan with {who} to try {what}'],
    ['{who} ke saath {what} try karne ka plan hai', '{who} এর সাথে {what} try করার plan হয়েছে']),
  topic('when-free', 'time', 'person', 'person', 'time',
    ['The best time to call {who} is {what}', 'A call reaches {who} best on {what}'],
    ['{who} ko call karne ka best time {what} hai', '{who} কে call করার best time হল {what}', '{who} को call करने का best time {what} है']),
  topic('meet-day', 'time', 'plan', 'person', 'time',
    ['I am meeting {who} on {what}', '{who} and I are meeting on {what}'],
    ['{who} se {what} ko milna hai, reminder rakhna', '{who} এর সাথে {what} এ meeting আছে', '{who} er sathe {what} e dekha korte hobe, reminder dio']),
  topic('lent', 'things', 'person', 'person', 'thing',
    ['I lent {who} my {what}', '{who} still has the {what} that belongs to me'],
    ['{who} ko mera {what} diya tha, return nahi aaya', '{who} কে আমার {what} দিয়েছি, ফেরত চাই please', '{who} के पास मेरा {what} है, return लेना है']),
  topic('gift', 'things', 'decision', 'person', 'thing',
    ['I decided to gift {who} a {what} for the birthday', 'The birthday present for {who} will be a {what}'],
    ['{who} ke birthday par {what} dunga, final', '{who} কে birthday তে {what} দেব ঠিক করেছি', '{who} ke birthday te {what} debo, eta final']),
  topic('learning', 'study', 'person', 'person', 'language',
    ['{who} is learning {what}', '{who} has started lessons in {what}'],
    ['{who} {what} seekh raha hai, lessons chal rahe hain', '{who} এখন {what} শিখছে, lessons চলছে', '{who} आजकल {what} सीख रहे हैं, lessons चल रहे हैं']),
  topic('speak-with', 'talk', 'preference', 'person', 'language',
    ['{who} is most comfortable talking in {what}', 'With {who} it is best to talk in {what}'],
    ['{who} se {what} mein baat karna best hai', '{who} এর সাথে {what} এ কথা বলাই best', '{who} er sathe {what} te kotha bola best']),
  topic('message-how', 'talk', 'preference', 'person', 'channel',
    ['{who} likes to get plans from me by {what}', 'The best way to send {who} a plan is a {what}'],
    ['{who} ko plan {what} se bhejna, yahi pasand hai', '{who} কে plan পাঠাতে হলে {what} best']),
  topic('owes-help', 'work', 'plan', 'person', 'step',
    ['{who} will help me with the {what}', '{who} agreed to help me on the {what}'],
    ['{who} {what} mein help karenge, confirm ho gaya', '{who} {what} এর কাজে help করবে বলেছে', '{who} {what} e help korbe, confirm kore diyeche']),
  topic('handles', 'work', 'person', 'person', 'step',
    ['{who} looks after the {what} at the club', 'At the club {who} is in charge of the {what}'],
    ['club mein {what} {who} dekhte hain', 'club এ {what} এর responsibility {who} এর', 'club में {what} {who} ही संभालते हैं']),
  topic('project-step', 'work', 'project', 'project', 'step',
    ['For {who} the next step is the {what}', 'The next thing to do on {who} is the {what}'],
    ['{who} mein ab next kaam {what} hai, follow up karna', '{who} project এ next কাজ {what}', '{who} project में अगला काम {what} है']),
  topic('project-tool', 'work', 'decision', 'project', 'tool',
    ['The {who} team will track tasks in a {what}', 'We decided that the task list of {who} lives in a {what}'],
    ['{who} ke tasks {what} mein track karenge, decide ho gaya', '{who} এর task {what} এ রাখব, team রাজি', '{who} er task {what} e rakhbo, team raji']),
  topic('project-meet', 'time', 'project', 'project', 'time',
    ['The {who} meeting is on {what}', 'The {who} team meets on {what}'],
    ['{who} ki meeting {what} ko hoti hai, join karna', '{who} এর meeting {what} এ হয়, miss করা যাবে না']),
  topic('project-deadline', 'work', 'plan', 'project', 'step',
    ['{who} has a deadline coming for the {what}', 'For {who} the {what} has a deadline coming up'],
    ['{who} ka {what} jaldi khatam karna hai, deadline paas hai', '{who} এর {what} শেষ করতে হবে, deadline কাছে']),
  topic('project-budget', 'money', 'decision', 'project', 'equipment',
    ['{who} will buy a {what} from the common fund', 'The common fund of {who} will pay for a {what}'],
    ['{who} ke fund se {what} lenge, sab agree', '{who} এর জন্য {what} কিনব, fund থেকে']),
  topic('project-snack', 'food', 'preference', 'project', 'dish',
    ['The {who} group orders {what} at meetups', 'At {who} meetups we order {what}'],
    ['{who} wale meetup mein {what} mangate hain', '{who} এর meetup এ {what} order হয়']),
  topic('place-food', 'places', 'preference', 'place', 'dish',
    ['{who} is a very good place for {what}', 'The {what} at {who} is very good'],
    ['{who} ka {what} must try hai, line lambi hoti hai', '{who} এর {what} দারুণ, visit করতেই হবে', '{who} का {what} एक बार try करना']),
  topic('place-drink', 'places', 'preference', 'place', 'drink',
    ['My usual drink at {who} is {what}', 'At {who} the drink I pick is {what}'],
    ['{who} mein main hamesha {what} order karta hoon', '{who} গেলে আমি সবসময় {what} order করি', '{who} gele ami {what} order kori']),
  topic('place-activity', 'free time', 'plan', 'place', 'pastime',
    ['I want to go to {who} for {what}', 'I am planning a {what} outing to {who}'],
    ['{who} mein {what} ke liye jaane ka plan hai', '{who} এ {what} এর জন্য যাব, plan করছি']),
  topic('place-time', 'places', 'person', 'place', 'time',
    ['{who} is quiet on {what}', 'There is hardly a crowd at {who} on {what}'],
    ['{who} mein {what} ko crowd kam hota hai', '{who} এ {what} এ crowd কম থাকে']),
  topic('place-bought', 'things', 'person', 'place', 'thing',
    ['I bought my {what} at {who}', 'My {what} came from a shop at {who}'],
    ['{who} se maine {what} kharida tha, price theek tha', '{who} থেকে {what} কিনেছি, দাম reasonable']),
  topic('product-fault', 'things', 'person', 'product', 'part',
    ['My {who} has a faulty {what}', 'On my {who} the {what} has stopped working properly'],
    ['mere {who} ka {what} kharab ho gaya, service chahiye', 'আমার {who} এর {what} খারাপ, repair করাতে হবে', 'मेरे {who} का {what} खराब है, service करानी है']),
  topic('product-like', 'things', 'preference', 'product', 'merit',
    ['What I like about the {who} is the {what}', 'The {who} wins me over with its {what}'],
    ['{who} ka {what} mujhe pasand hai, happy hoon', '{who} এর {what} আমার পছন্দ, quality ভালো', '{who} er {what} ta amar pochondo, happy']),
  topic('product-use', 'things', 'person', 'product', 'time',
    ['I use the {who} mostly on {what}', 'The {who} comes out mostly on {what}'],
    ['{who} main mostly {what} ko use karta hoon', '{who} আমি বেশিরভাগ {what} এ use করি']),
  topic('product-buy', 'money', 'plan', 'product', 'time',
    ['The {who} goes for service on {what}', 'I have booked the service of my {who} for {what}'],
    ['{who} ka service {what} ko karwana hai, booking pending', '{who} টা {what} service করাতে দিতে হবে']),
];

/** The topics in which one detail holds at a time, so that a new one changes the fact. */
export const ONE_AT_A_TIME = words(
  'likes-dish cooks-dish drink pastime when-free meet-day gift speak-with message-how project-step project-tool project-meet place-drink product-use product-buy',
);
const CHANGEABLE_TOPICS = TOPICS.filter(({ id }) => ONE_AT_A_TIME.includes(id));

export type Answer = {
  /** The same for every seed, so that a question can be written for it. */
  key: string;
  topic: Topic;
  subject: string;
  detail: string;
  /** What it said before it changed, for the first `CHANGED_ANSWERS` of them. */
  earlierDetail?: string;
};

export const ANSWERS: Answer[] = Array.from({ length: ANSWER_COUNT }, (_, place) => {
  const topics = place < CHANGED_ANSWERS ? CHANGEABLE_TOPICS : TOPICS;
  const answerTopic = topics[place % topics.length] as Topic;
  const subjects = SUBJECTS[answerTopic.about];
  const details = DETAILS[answerTopic.details];
  // The round keeps a topic that is asked about again from landing on the same subject.
  const round = Math.floor(place / TOPICS.length);
  const subject = subjects[(place * 7 + round) % subjects.length] as string;
  const answer: Answer = {
    key: `${answerTopic.id}/${subject}`,
    topic: answerTopic,
    subject,
    detail: details[(place * 5 + 1) % details.length] as string,
  };
  if (place < CHANGED_ANSWERS) answer.earlierDetail = details[(place * 5 + 4) % details.length];
  return answer;
});

export type YearSave = {
  savedAt: Date;
  text: string;
  kind: MemoryKind;
  subjects: string[];
  /** A day in India such as `2025-03-31`, for plans. */
  endsOn?: string;
  topic: string;
  /** The statement pattern of the topic that the text was built from. */
  pattern: string;
  subject: string;
  detail: string;
  answerKey?: string;
  /** On a save that says an answer again, the key of that answer: it is no answer of its own. */
  repeatsAnswerKey?: string;
  /** The place in the year of the save whose fact this one changes. */
  replaces?: number;
  /** The place in the year of the save that this one says again. */
  repeats?: number;
  needsRealSave: boolean;
};

type Fact = { topic: Topic; subject: string; detail: string };

type Draft = Fact & {
  /** Days since the start of the year. */
  day: number;
  pattern: string;
  endsAfterDays: number;
  answerKey?: string;
  replaces?: Draft;
  repeats?: Draft;
};

/** A small seeded generator (mulberry32), so that a year is the same on every machine. */
function randomFrom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

export function madeUpYear(seed: number): YearSave[] {
  const random = randomFrom(seed);
  const pick = <Item>(list: Item[]) => list[Math.floor(random() * list.length)] as Item;
  // An answer is the only thing ever said on its topic about its subject, so a question about it
  // has one right memory.
  const answerKeys = new Set(ANSWERS.map((answer) => answer.key));
  const said = new Set<string>();
  const saidAbout = new Set<string>();
  const drafts: Draft[] = [];

  function draft(fact: Fact, day: number, extra: Partial<Draft> = {}): Draft {
    said.add(`${fact.topic.id}/${fact.subject}/${fact.detail}`);
    saidAbout.add(`${fact.topic.id}/${fact.subject}`);
    const patterns = random() < 0.25 ? fact.topic.mixed : fact.topic.english;
    const made = {
      ...fact,
      day,
      pattern: pick(patterns),
      endsAfterDays: 7 + Math.floor(random() * 60),
      ...extra,
    };
    drafts.push(made);
    return made;
  }

  function newFact(sameSubjectAs?: Fact): Fact {
    while (true) {
      const factTopic = sameSubjectAs?.topic ?? pick(TOPICS);
      const subject = sameSubjectAs?.subject ?? pick(SUBJECTS[factTopic.about]);
      // Where one detail holds at a time, a second one is said only as a change of the first.
      const isTaken =
        ONE_AT_A_TIME.includes(factTopic.id) && saidAbout.has(`${factTopic.id}/${subject}`);
      if (!sameSubjectAs && isTaken) continue;
      const detail = pick(DETAILS[factTopic.details]);
      if (!sameSubjectAs && answerKeys.has(`${factTopic.id}/${subject}`)) continue;
      if (said.has(`${factTopic.id}/${subject}/${detail}`)) continue;
      return { topic: factTopic, subject, detail };
    }
  }

  /** A day after `day` and before the year ends. */
  const laterDay = (day: number) => day + (YEAR_DAYS - day) * (0.05 + 0.9 * random());

  for (const [place, { earlierDetail, key, ...fact }] of ANSWERS.entries()) {
    if (earlierDetail !== undefined) {
      const earlier = draft({ ...fact, detail: earlierDetail }, random() * 300);
      draft(fact, laterDay(earlier.day), { answerKey: key, replaces: earlier });
      continue;
    }
    const isOld = place < CHANGED_ANSWERS + OLD_ANSWERS;
    draft(fact, random() * (isOld ? OLD_ANSWER_DAYS : YEAR_DAYS), { answerKey: key });
  }
  for (let changed = CHANGED_ANSWERS; changed < CHANGED_FACTS; changed += 1) {
    let first = newFact();
    while (!ONE_AT_A_TIME.includes(first.topic.id)) first = newFact();
    const earlier = draft(first, random() * 300);
    draft(newFact(earlier), laterDay(earlier.day), { replaces: earlier });
  }
  while (drafts.length < SAVES - REPEATS) draft(newFact(), random() * YEAR_DAYS);

  const replaced = new Set(drafts.map((made) => made.replaces));
  const oldAnswerKeys = new Set(
    ANSWERS.slice(CHANGED_ANSWERS, CHANGED_ANSWERS + OLD_ANSWERS).map((answer) => answer.key),
  );
  const canRepeat = drafts.filter(
    (made) => !replaced.has(made) && !oldAnswerKeys.has(made.answerKey ?? ''),
  );
  for (let repeat = 0; repeat < REPEATS; repeat += 1) {
    const original = pick(canRepeat);
    // The repeat is no answer and replaces nothing: it only says the same again.
    const { answerKey: _, replaces: __, ...same } = original;
    drafts.push({ ...same, day: laterDay(original.day), repeats: original });
  }

  return savesFrom(drafts);
}

/** The drafts in the order of their days, with the links as places in that order. */
function savesFrom(drafts: Draft[]): YearSave[] {
  const inOrder = drafts.toSorted((one, other) => one.day - other.day);
  const places = new Map(inOrder.map((made, place) => [made, place]));

  return inOrder.map((made) => {
    const savedAt = new Date(YEAR_START.getTime() + Math.floor(made.day * DAY_MILLISECONDS));
    const save: YearSave = {
      savedAt,
      text: made.pattern.replace('{who}', made.subject).replace('{what}', made.detail),
      kind: made.topic.kind,
      subjects: [made.subject, made.topic.area],
      topic: made.topic.id,
      pattern: made.pattern,
      subject: made.subject,
      detail: made.detail,
      needsRealSave: Boolean(made.answerKey || made.replaces || made.repeats),
    };
    if (made.topic.kind === 'plan') save.endsOn = dayInIndia(savedAt, made.endsAfterDays);
    if (made.answerKey) save.answerKey = made.answerKey;
    if (made.replaces) save.replaces = places.get(made.replaces);
    if (made.repeats) save.repeats = places.get(made.repeats);
    if (made.repeats?.answerKey) save.repeatsAnswerKey = made.repeats.answerKey;
    return save;
  });
}

function dayInIndia(from: Date, daysLater: number): string {
  const time = from.getTime() + daysLater * DAY_MILLISECONDS + INDIA_AHEAD_OF_UTC_MILLISECONDS;
  return new Date(time).toISOString().slice(0, 10);
}
