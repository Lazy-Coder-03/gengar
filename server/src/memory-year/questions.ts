// What the owner of the made-up year asks about it, and messages that need no memory, to measure
// how well a memory is found.
import { CHANGED_ANSWERS, OLD_ANSWERS } from './year.ts';

export type Language = 'english' | 'hindi' | 'bengali';

export type Message = { text: string; language: Language };

export type Question = Message & {
  /** The key of the answer in `ANSWERS` that answers it. */
  key: string;
};

function ask(key: string, language: Language, text: string): Question {
  return { key, language, text };
}

function say(language: Language, text: string): Message {
  return { language, text };
}

/** In the order of `ANSWERS`: the changed facts, the eleven month old ones, then the rest. */
export const QUESTIONS: Question[] = [
  ask('likes-dish/Ruvina', 'english', 'what food does Ruvina love most these days?'),
  ask('cooks-dish/Sorika', 'bengali', 'Sorika ekhon kon ranna ta sobcheye bhalo kore?'),
  ask(
    'drink/Ysenne',
    'english',
    'Ysenne is coming early tomorrow. What should I have ready for them to sip?',
  ),
  ask('pastime/Lirael', 'hindi', 'Lirael aajkal kis shauk mein laga hua hai?'),
  ask('when-free/Varesh', 'english', 'when can i actually reach Varesh on the phone'),
  ask('meet-day/Gauvi', 'hindi', 'Gauvi से मुलाक़ात अब कब तय है?'),
  ask('gift/Nalvik', 'english', "Nalvik's birthday is close. What am I getting them?"),
  ask('speak-with/Umara', 'english', 'what should I speak with Umara now'),
  ask('message-how/Dorvan', 'bengali', 'Dorvan কে এখন কীভাবে plan জানালে ভালো হয়?'),
  ask('project-step/Juzvira', 'english', 'what should we tackle next on Juzvira?'),
  ask('project-tool/Glazvuk', 'hindi', 'Glazvuk team apna kaam ab kis cheez mein note karti hai?'),
  ask('project-meet/Pivzoku', 'english', 'remind me when Pivzoku people gather'),
  ask(
    'place-drink/Wemzik Pier',
    'english',
    'Heading to Wemzik Pier this evening. What do I normally get to drink there?',
  ),
  ask('product-use/Kexvozi earpiece', 'english', 'when do i usually wear the Kexvozi'),
  ask('product-buy/Brivzu headset', 'hindi', 'Brivzu headset की servicing अब किस दिन होनी है?'),
  ask('likes-dish/Aruni', 'bengali', 'Aruni এখন কোন খাবারটা সবচেয়ে পছন্দ করে?'),
  ask(
    'cooks-dish/Vidana',
    'english',
    'Vidana offered to cook. Which of their dishes should I ask for?',
  ),
  ask('drink/Nesrin', 'english', "nesrin's morning cup?"),
  ask('pastime/Zaiden', 'bengali', 'Zaiden ekhon notun kon shokh niye mete ache?'),
  ask('when-free/Ivaro', 'bengali', 'Ivaro ke phone korar jonno kon somoy ta thik?'),
  ask('meet-day/Prithu', 'english', 'what day am I seeing Prithu?'),
  ask('gift/Yolvan', 'hindi', 'Yolvan ke janamdin par ab kya dene wala hoon?'),
  ask(
    'speak-with/Falguni',
    'english',
    'I want Falguni to feel at ease when we chat, what should we be speaking in?',
  ),
  ask('message-how/Madhur', 'english', 'how does Madhur want to hear about plans'),
  ask('place-time/Mivzopa Court', 'english', 'When is Mivzopa Court least busy?'),
  ask('place-bought/Gulvixo Circle', 'english', 'what did i pick up over at Gulvixo Circle'),
  ask('product-fault/Zumvik watch', 'hindi', 'Zumvik watch में क्या दिक्कत थी?'),
  ask(
    'product-like/Omzivi power bank',
    'hindi',
    'Omzivi power bank mein mujhe kya achha lagta hai?',
  ),
  ask('product-use/Fevzuk lamp', 'english', 'when does the Fevzuk lamp usually get switched on'),
  ask(
    'product-buy/Pizvom massager',
    'english',
    'Did I book anything for the Pizvom massager? I forgot which slot.',
  ),
  ask('likes-dish/Rishan', 'english', 'Rishan is visiting. What should I make that they adore?'),
  ask('cooks-dish/Tamrel', 'bengali', 'Tamrel এর কোন রান্নাটা সেরা?'),
  ask('drink/Delmira', 'english', 'what does Delmira drink first thing'),
  ask('avoids/Lomvi', 'english', 'anything I should keep away from Lomvi?'),
  ask('pastime/Sefira', 'bengali', 'Sefira notun kon sokh dhoreche?'),
  ask('plays-with/Bhavari', 'bengali', 'Bhavari র সাথে মিলে কোন শখটা করে দেখব ভেবেছিলাম?'),
  ask('when-free/Indrel', 'english', 'best moment to ring Indrel?'),
  ask('meet-day/Piyali', 'english', 'Am I supposed to see Piyali sometime? which day was it'),
  ask('lent/Zubin', 'english', 'what of mine is still with Zubin'),
  ask('gift/Girik', 'hindi', 'Girik ko birthday pe kya dena tay hua tha?'),
  ask('learning/Neoma', 'english', 'What is Neoma studying nowadays?'),
  ask('speak-with/Ruvina', 'english', 'in which language is Ruvina most at home'),
  ask('message-how/Sorika', 'bengali', 'Sorika কে আমার plan কীভাবে পাঠানো উচিত?'),
  ask('owes-help/Ysenne', 'hindi', 'Ysenne ने मेरे किस काम में हाथ बँटाने का वादा किया था?'),
  ask('handles/Lirael', 'english', 'what does Lirael take care of at the club'),
  ask('project-step/Owzimik', 'hindi', 'Owzimik mein iske baad kaunsa kaam uthana hai?'),
  ask('project-tool/Mozzuvi', 'english', 'where do we keep the to-do list for Mozzuvi'),
  ask('project-meet/Inzuvek', 'english', 'When does the Inzuvek group get together?'),
  ask('project-deadline/Litzovi', 'bengali', 'Litzovi te kon kaj ta taratari shesh korte hobe?'),
  ask('project-budget/Kezvomi', 'english', 'what are we spending the Kezvomi pot on'),
  ask('project-snack/Irvozi', 'hindi', 'Irvozi के meetup में खाने के लिए क्या मँगवाते हैं?'),
  ask(
    'place-food/Chavzuni Enclave',
    'english',
    'Going past Chavzuni Enclave, is there something there worth eating?',
  ),
  ask('place-drink/Ozzivel Lane', 'english', 'my go-to beverage at Ozzivel Lane?'),
  ask('place-activity/Hazvim Ford', 'english', 'what was I hoping to do at Hazvim Ford'),
  ask('place-time/Uzzavik Steps', 'hindi', 'Uzzavik Steps par bheed kab kam rehti hai?'),
  ask('place-bought/Ilvazok Valley', 'bengali', 'Ilvazok Valley theke ki kinechilam bolo to?'),
  ask(
    'product-fault/Vexzuk speaker',
    'english',
    'the Vexzuk speaker needs repair, what was broken again?',
  ),
  ask('product-like/Sevzok keyboard', 'english', 'why am i fond of the Sevzok keyboard'),
  ask('product-use/Wivzom mouse', 'bengali', 'Wivzom mouse টা আমি সাধারণত কখন চালাই?'),
  ask(
    'product-buy/Lozvek voice recorder',
    'english',
    'servicing for my voice recorder, which day is it',
  ),
  ask('likes-dish/Jalveer', 'english', "jalveer's absolute fav food?"),
  ask(
    'cooks-dish/Quenby',
    'english',
    'Quenby is hosting dinner. What are they really great at cooking?',
  ),
  ask('drink/Zerina', 'bengali', 'সকালে Zerina কে কোন পানীয়টা দেব?'),
  ask('avoids/Gorvik', 'hindi', 'Gorvik को किस चीज़ से परहेज़ रखना पड़ता है?'),
  ask('pastime/Nirvek', 'english', "Nirvek's latest thing to do for fun?"),
  ask('plays-with/Vanya', 'english', 'what did Vanya and I say we would give a go'),
  ask('when-free/Evren', 'hindi', 'Evren ko kab phone karoon toh baat ho payegi?'),
  ask('meet-day/Lavnya', 'english', 'when is the catch up with Lavnya'),
  ask('lent/Tarini', 'english', 'Did Tarini ever return my stuff? what was it'),
  ask('gift/Nyrah', 'english', 'gift idea I fixed for Nyrah?'),
  ask('learning/Obrin', 'hindi', 'Obrin आजकल कौन सी भाषा की क्लास ले रहे हैं?'),
  ask('speak-with/Rishan', 'bengali', 'Rishan er sathe kon bhashay kotha bolle subidha?'),
  ask('message-how/Tamrel', 'english', 'how should i send Tamrel the schedule'),
  ask(
    'owes-help/Delmira',
    'english',
    'Delmira said they would pitch in with something for me. what?',
  ),
  ask('handles/Lomvi', 'bengali', 'club এ Lomvi কোন দিকটা দেখে?'),
  ask('project-step/Quozim', 'bengali', 'Quozim e er por ki korte hobe?'),
  ask('project-tool/Rivzum', 'english', 'Where is the Rivzum team writing down who does what?'),
  ask('project-meet/Bluzvom', 'english', 'bluzvom meetup is when?'),
  ask('project-deadline/Duzvoni', 'english', 'what is due soon for Duzvoni'),
  ask('project-budget/Netzuvo', 'hindi', 'Netzuvo के पैसों से क्या ख़रीदने वाले हैं?'),
];

// Three in eight of each kind of answer, spread evenly over the order of the answers.
function isForTuning(place: number): boolean {
  const changedEnd = CHANGED_ANSWERS;
  const oldEnd = CHANGED_ANSWERS + OLD_ANSWERS;
  let placeInKind = place;
  if (place >= oldEnd) placeInKind = place - oldEnd;
  else if (place >= changedEnd) placeInKind = place - changedEnd;
  return (placeInKind * 3) % 8 < 3;
}

export const TUNING_QUESTIONS = QUESTIONS.filter((_, place) => isForTuning(place));
export const HELD_OUT_QUESTIONS = QUESTIONS.filter((_, place) => !isForTuning(place));

/** Every third one is for tuning, from the first, so the order gives each part its languages. */
export const NO_MEMORY_MESSAGES: Message[] = [
  say('english', 'thanks, that really helped'),
  say('english', 'write a python function that reverses a linked list'),
  say('english', 'how do you make a basic tomato sauce from scratch'),
  say('english', 'what is 18% of 2450?'),
  say('english', 'translate "see you soon" into French'),
  say('english', 'ok great, that is all for now'),
  say('hindi', 'shukriya, ab samajh aa gaya'),
  say('english', 'what does a meeting agenda usually include?'),
  say('hindi', 'paanch sau ka pandrah percent kitna hota hai?'),
  say('english', 'Can you explain why the sky looks blue?'),
  say('english', 'My code throws "undefined is not a function", what does it mean?'),
  say('english', 'is it better to drink water before or after a walk'),
  say('hindi', 'एक छोटा सा चुटकुला सुनाओ'),
  say('bengali', 'একটা SQL query লিখে দাও যেটা duplicate row খুঁজবে'),
  say('english', 'happy birthday message for a colleague, something short'),
  say('english', 'good morning! how are you doing'),
  say('english', 'how many days are there in a leap year'),
  say('hindi', 'धन्यवाद, बहुत अच्छा लगा'),
  say('bengali', 'আজকে খুব গরম পড়েছে, তাই না?'),
  say('english', 'haha nice one'),
  say('english', 'recommend a way to remember new words in another language'),
  say('english', 'What is a good way to plan a week?'),
  say('bengali', 'ek kilo te koto gram hoy?'),
  say('english', 'What are the rules of chess castling?'),
  say('bengali', 'dhonnobad, khub bhalo laglo'),
  say('english', 'summarise the water cycle in three lines'),
  say('hindi', 'git mein last commit undo kaise karte hain?'),
  say('english', 'give me a regex that matches a date like 2025-03-31'),
  say('english', 'can you proofread this: "I has went to the market"'),
  say('bengali', 'সাত গুণ আট কত হয়?'),
];

export const TUNING_NO_MEMORY_MESSAGES = NO_MEMORY_MESSAGES.filter((_, place) => place % 3 === 0);
export const HELD_OUT_NO_MEMORY_MESSAGES = NO_MEMORY_MESSAGES.filter((_, place) => place % 3 !== 0);
