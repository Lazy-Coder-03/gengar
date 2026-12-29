// Messages that need no memory, though each holds an ordinary word that is a subject of memories.
// They are for measuring the lookup once and never for choosing its rules.
import type { Language, Message } from './questions.ts';

function say(language: Language, text: string): Message {
  return { language, text };
}

export const HELD_OUT_SUBJECT_WORD_MESSAGES: Message[] = [
  say('english', 'is honey the only food that never spoils?'),
  say('english', 'what does food grade plastic mean'),
  say('hindi', 'astronaut wala freeze dried food kaise banta hai?'),
  say('bengali', 'food chain কাকে বলে, একটা উদাহরণ দাও'),

  say('english', 'what is a health bar in video games'),
  say(
    'english',
    'Fill in a sample timetable for a school health week: vaccination talks on Monday, a skipping contest, posters about handwashing, a visiting nurse, fruit tasting, and a quiz that parents can also join on Friday.',
  ),
  say('hindi', '"health is wealth" पर चार लाइन की कविता लिखो'),
  say('bengali', 'health shobdo ta diye duto bakyo banao'),

  say('english', 'Time zones: is Nepal really 45 minutes off?'),
  say('english', 'does time stop at absolute zero'),
  say(
    'english',
    'this javascript prints the wrong time after midnight, it builds a date from hours and minutes, adds ninety minutes, then formats everything with leading zeros, where should the next calendar date come from?',
  ),
  say('hindi', 'cricket mein time out ka rule kya hai'),
  say('bengali', 'Once upon a time দিয়ে শুরু করে একটা গল্প লেখো'),

  say('english', 'whats a fancy word for free time'),
  say('hindi', 'robots के आने से इंसानों का free time बढ़ेगा या घटेगा?'),
  say('bengali', 'free time er opor ekta bitorko lekho, pokkhe ar bipokkhe duto kore jukti'),

  say('english', 'five things invented by accident?'),
  say(
    'english',
    "Write a scene for a school play where lost things come alive inside a railway cupboard: a left glove, three umbrellas, somebody's false teeth and a trumpet argue about whose owner will return first.",
  ),
  say('hindi', "'first things first' कहावत का हिंदी रूप क्या है?"),

  say('english', 'Can a study be both random and blind?'),
  say(
    'english',
    'Suggest a headline and a two sentence summary: a small study found that office plants lowered reported stress, however only thirty workers took part, nobody measured sleep, and the plant seller paid for everything.',
  ),
  say('hindi', 'study tour और picnic में क्या फ़र्क़ होता है'),
  say('bengali', 'study leave এর জন্য আবেদনপত্রের একটা নমুনা দেখাও'),

  say('english', 'when do babies start to talk?'),
  say('english', 'who gave the first TED talk'),
  say(
    'english',
    'Improve the opening of this talk on volcanoes: "Hello everyone, today there will be some information about volcanoes, which are mountains that sometimes explode, and afterwards there will probably be questions."',
  ),
  say('bengali', 'pep talk mane ta ki, bangla te bolo'),

  say('english', 'how do vaccines work'),
  say('english', 'does "work" have a plural?'),
  say(
    'english',
    'Explain how traffic lights work at a busy crossing, including sensors under the road, timers during rush hour, priority for ambulances, and what happens when the power suddenly fails.',
  ),
  say('hindi', 'magnet कैसे work करता है, आसान भाषा में'),
  say('bengali', 'GPS কীভাবে work করে?'),

  say('english', 'when did paper money start in China'),
  say('english', 'who is on the money in Mexico?'),
  say(
    'english',
    'Write a dialogue for language learners at a currency counter: changing money before a trip, asking about commission, noticing a torn note, counting everything twice and politely requesting smaller notes.',
  ),
  say(
    'hindi',
    'money heist jaisi kisi kahani ka plot socho, chor buddhe hain, bank mein sirf purane sikke milte hain, police wale unke school ke dost nikalte hain aur ant mein sab saath chai peete hain',
  ),
  say('bengali', 'money bill ar shadharon bill er tofat ki?'),

  say('english', 'What are the wettest places in the world?'),
  say('english', 'how many places are there on a podium lol'),
  say('hindi', 'decimal places ginne ka aasan tareeka batao'),
  say('bengali', 'ঐতিহাসিক places চেনার মতো পাঁচটা ধাঁধা বানাও'),
];
