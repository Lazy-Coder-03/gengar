// Messages that need no memory, though each holds an ordinary word that is a subject of memories.
// They are for measuring the lookup once and never for choosing its rules.
import type { Message } from './questions.ts';

export const HELD_OUT_SUBJECT_WORD_MESSAGES: Message[] = [
  { language: 'english', text: 'Why does food go bad faster in humid weather?' },
  {
    language: 'english',
    text: 'Rewrite this notice in a polite tone and keep it under fifty words: Residents must not leave food in the corridor, because stray animals tear open the bags, the smell spreads across every floor and the cleaning staff have to scrub the tiles twice.',
  },
  { language: 'hindi', text: 'food poisoning और stomach flu में क्या फर्क होता है?' },
  { language: 'bengali', text: 'fridge chhara ranna kora food koto ghonta bhalo thake?' },

  { language: 'english', text: 'Translate into Italian: Public health depends on clean water.' },
  {
    language: 'english',
    text: 'Summarise the following paragraph in three bullet points for a school poster: Good public health begins with clean water, working drains and regular vaccination, while crowded housing and poor ventilation help infections spread from one family to another.',
  },
  {
    language: 'hindi',
    text: 'health insurance mein deductible aur copay ka matlab simple words mein samjhao',
  },
  {
    language: 'bengali',
    text: 'World health day নিয়ে স্কুলের দেয়াল পত্রিকার জন্য পাঁচ লাইনের একটা লেখা দাও',
  },

  {
    language: 'english',
    text: 'train covers 340 km at 85 km/h, how much time does it take',
  },
  { language: 'english', text: 'What time is it in UTC when a clock in Tokyo shows 9 pm?' },
  {
    language: 'hindi',
    text: 'ek python function likho jo log file padhe, har line se time nikale, sabse dheemi request dhoondhe aur result ko table format mein print kare, saath mein chhote comments bhi likhna',
  },
  { language: 'bengali', text: 'সূর্য থেকে পৃথিবীতে আলো আসতে কত time নেয়?' },

  {
    language: 'english',
    text: 'Is "free time" ever written with a hyphen, for example before a noun?',
  },
  {
    language: 'english',
    text: 'Write a short debate speech for class eight arguing that children today have less free time than children had fifty years ago, with one opening question, three reasons, a counterargument and a strong closing line.',
  },
  { language: 'hindi', text: '"free time" का संस्कृत में क्या अनुवाद होगा?' },
  {
    language: 'bengali',
    text: 'free time niye ekta chhoto english paragraph likhe dao, class five er level e',
  },

  { language: 'english', text: 'Explain the internet of things to a ten year old' },
  { language: 'english', text: 'What three things should every rental agreement mention?' },
  {
    language: 'english',
    text: 'Turn these rough notes into a formal email to a building manager: printer jams every morning, two chairs broken, lift light flickers, water cooler leaks, these things must be repaired before the inspection, ask for a written reply.',
  },
  {
    language: 'hindi',
    text: 'english mein "all things considered" ka matlab kya hota hai? do sentence bana ke dikhao',
  },

  { language: 'english', text: 'what is a double blind study' },
  {
    language: 'english',
    text: 'Correct the grammar: The study were conducted on two hundred mice and it show no effect.',
  },
  { language: 'hindi', text: 'case study और survey में क्या अंतर है, एक उदाहरण के साथ बताओ' },
  {
    language: 'bengali',
    text: 'নিচের অংশটা সহজ বাংলায় বুঝিয়ে দাও: The study followed four hundred farmers over six seasons and found that mixed planting reduced insect damage, although the total harvest stayed nearly the same.',
  },

  { language: 'english', text: 'How do parrots talk without lips?' },
  { language: 'english', text: 'give me 5 catchy titles for a talk on saving rainwater' },
  {
    language: 'hindi',
    text: 'पाँच मिनट की talk के लिए भाषण लिखो जिसमें प्लास्टिक कचरे की समस्या, नदियों पर असर, सरल घरेलू उपाय, बच्चों की भूमिका, सरकार की जिम्मेदारी और अंत में एक छोटी कविता शामिल हो',
  },
  { language: 'bengali', text: '"small talk" er bangla protishobdo ki hobe?' },

  { language: 'english', text: 'How do noise cancelling headphones work?' },
  { language: 'english', text: 'In physics, is any work done when a heavy bag is held still?' },
  {
    language: 'english',
    text: 'Proofread this and fix only the spelling: We beleive remote work improves concentraton, lowers traffic and helps smaller towns, but managers must definately set clear goals, share writen updates and respect evening hours.',
  },
  { language: 'hindi', text: 'vaccine body mein kaise work karti hai, 3 line mein batao' },
  { language: 'bengali', text: 'heat pump কীভাবে work করে?' },

  { language: 'english', text: 'Who decides how much money a central bank prints?' },
  { language: 'english', text: 'Make up a limerick about a goat that eats paper money' },
  {
    language: 'english',
    text: 'Solve this step by step: A school fair collected money from two hundred and forty tickets. Children paid fifteen rupees each, adults paid forty rupees each, and the total collection was six thousand one hundred rupees. How many adults came?',
  },
  {
    language: 'bengali',
    text: 'money laundering mane ki, ekta sohoj udahoron diye bojhao',
  },

  { language: 'english', text: 'Round 3.14159 to four decimal places' },
  {
    language: 'english',
    text: 'List the ten coldest inhabited places on earth in a table with the average january temperature',
  },
  {
    language: 'hindi',
    text: 'इस वाक्य की गलती ठीक करो: There is many beautiful places in the mountains.',
  },
  { language: 'bengali', text: 'দশমিকের পর তিন places পর্যন্ত 22/7 কত হয়?' },
];
