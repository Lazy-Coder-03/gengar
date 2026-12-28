// What the owner of the made-up year asks about it and about the added facts, and messages that
// need no memory, to measure how well a memory is found. The tuning part is for choosing the rules
// of the lookup. The held-out part is for measuring them once.

export type Language = 'english' | 'hindi' | 'bengali';

export type Message = { text: string; language: Language };

export type Question = Message & {
  /** The key of the answer in `ANSWERS` or of the fact in `ADDED_FACTS` that answers it. */
  key: string;
  /** `no shared word`: none of its content words is one of the memory's. */
  form: 'as written' | 'respelled' | 'no shared word';
  /** Of a `respelled` one: the word as the question types it and as the memory holds it. */
  respelling?: { asked: string; stored: string };
};

function ask(key: string, language: Language, text: string): Question {
  return { key, language, text, form: 'as written' };
}

function respell(
  key: string,
  language: Language,
  asked: string,
  stored: string,
  text: string,
): Question {
  return { key, language, text, form: 'respelled', respelling: { asked, stored } };
}

function reword(key: string, language: Language, text: string): Question {
  return { key, language, text, form: 'no shared word' };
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

const TUNING_FACT_QUESTIONS: Question[] = [
  ask('job/Anvira', 'english', "what is Anvira's profession?"),
  respell('city/Brisco', 'bengali', 'akhon', 'ekhon', 'Brisco akhon kothay thake?'),
  respell('pet/Ferran', 'hindi', 'ghr', 'ghar', 'Ferran ke ghr mein kaunse jaanwar pale hain?'),
  respell('birthday/Hestia', 'english', 'birhtday', 'birthday', "when is Hestia's birhtday?"),
  ask('child/Kalyra', 'hindi', 'Kalyra के बेटे को क्या कहकर बुलाते हैं?'),
  respell(
    'vehicle/Meriva',
    'english',
    'vehical',
    'vehicle',
    'which vehical does Meriva move the stall things in?',
  ),
  ask('shoe-size/Orsha', 'english', 'what shoe size should I buy for Orsha?'),
  ask('driving/Ravel', 'bengali', 'Ravel কি গাড়ি চালায়?'),
  respell('sibling/Tanvik', 'bengali', 'thaake', 'thake', 'Tanvik er didi kon deshe thaake?'),
  ask('venue/Pazuvel', 'english', 'which room do the Pazuvel folks use?'),
  respell('goal/Sazvik', 'hindi', 'podhe', 'paudhe', 'Sazvik ko kitne podhe lagane hain?'),
  ask('dogs/Sunzepik Bridge', 'english', 'can my puppy come along over Sunzepik Bridge?'),
  ask('entry/Palvoxi Gardens', 'hindi', 'Palvoxi Gardens घूमने का टिकट कितने का है?'),
  respell(
    'receipt/Quavzo tablet',
    'english',
    'reciept',
    'receipt',
    'where did the Quavzo reciept go?',
  ),
  ask('present/Plovzi camera', 'english', 'who gifted me the Plovzi camera?'),
  reword('everyday/dentist', 'english', 'my tooth is aching, whom should I book?'),
  reword('everyday/migraine', 'english', 'why do bad headaches hit me some afternoons?'),
  respell(
    'everyday/reading-glasses',
    'english',
    'spectecles',
    'spectacles',
    "what's the number on my spectecles?",
  ),
  respell('everyday/help', 'bengali', 'ashe', 'ase', 'amader kajer mashi kokhon ashe?'),
  reword('everyday/fuse', 'english', "what shouldn't I switch on at the same time in the kitchen?"),
  reword('everyday/tulsi', 'bengali', 'ami bhor belay kon chara te jol dii?'),
  respell(
    'everyday/maintenance',
    'hindi',
    'kharchaa',
    'kharcha',
    'society ka kharchaa kitna bharna hai?',
  ),
  ask('everyday/card', 'english', 'when is my credit card payment due?'),
  ask('everyday/ladakh', 'hindi', 'main kis jagah ghumne ke liye paise bacha raha hoon?'),
  respell(
    'everyday/brother',
    'bengali',
    'porasona',
    'porashona',
    'amar bhai kothay porasona kore?',
  ),
  ask('everyday/anniversary', 'hindi', 'हमने शादी किस तारीख को की थी?'),
  reword('everyday/school-bus', 'english', 'when should my boy be ready for classes?'),
  reword('everyday/caffeine', 'english', 'should I have an espresso at six in the evening?'),
  reword('everyday/nails', 'bengali', 'টেনশন হলে আমি কী করি?'),
  ask('everyday/meditation', 'hindi', 'नहाने के बाद मैं क्या करता हूँ?'),
];

export const TUNING_QUESTIONS = [...QUESTIONS, ...TUNING_FACT_QUESTIONS];

export const HELD_OUT_QUESTIONS: Question[] = [
  respell('job/Tobren', 'hindi', 'nokri', 'naukri', 'Tobren ki nokri kya hai aajkal?'),
  ask('city/Ishvik', 'english', 'which city is Ishvik living in these days?'),
  respell('pet/Maelis', 'english', 'beagel', 'beagle', 'what name did Maelis give the beagel?'),
  ask('birthday/Zorvan', 'bengali', 'Zorvan এর জন্মদিন কবে?'),
  respell('child/Pavlen', 'bengali', 'baccha', 'bachcha', 'Pavlen er baccha ke ki bole dake?'),
  ask('vehicle/Devlo', 'bengali', 'Devlo কোন গাড়ি চালায়?'),
  respell('shirt-size/Kestan', 'hindi', 'shrit', 'shirt', 'Kestan ke liye shrit kis naap ki loon?'),
  ask('left-handed/Miravi', 'english', 'which hand does Miravi write with?'),
  ask('sibling/Talvik', 'hindi', 'Talvik के भाई क्या काम करते हैं?'),
  ask('anniversary/Harluk', 'english', "when is Harluk's wedding anniversary?"),
  respell('flat/Corvin', 'hindi', 'falt', 'flat', 'Corvin ka falt kaunsa hai?'),
  ask('hometown/Elsabe', 'hindi', 'Elsabe का बचपन कहाँ बीता था?'),
  ask('spouse/Junaro', 'bengali', 'Junaro র বউ কী করেন?'),
  respell(
    'commute/Mohvin',
    'bengali',
    'jatayaat',
    'jatayat',
    'Mohvin kaje ki bhabe jatayaat kore?',
  ),
  ask('shift/Parvik', 'english', 'what shift does Parvik work?'),
  respell(
    'hearing/Sarvani',
    'english',
    'hearng',
    'hearing',
    'how does Sarvani cope with poor hearng?',
  ),
  ask('nickname/Ulvia', 'hindi', 'Ulvia ko ghar pe kya kehke pukarte hain?'),
  ask('funding/Tavzim', 'english', 'who is sponsoring the Tavzim project?'),
  respell('members/Lozuki', 'bengali', 'kojon', 'koyjon', 'Lozuki te kojon ache?'),
  ask('uniform/Kivvora', 'english', 'what colour are the Kivvora tees?'),
  ask('treasurer/Nivvok', 'hindi', 'Nivvok में पैसों का हिसाब कौन रखता है?'),
  ask('road/Kavzun Hill', 'english', 'can I drive up Kavzun Hill after a downpour?'),
  respell(
    'parking/Morvazi market',
    'hindi',
    'gadi',
    'gaadi',
    'Morvazi market jaate waqt gadi kahan lagani hai?',
  ),
  ask('ferry/Dhelvok Ghat', 'hindi', 'Dhelvok Ghat से नाव का भाड़ा कितना है?'),
  ask('given-by/Nivzo phone', 'bengali', 'Nivzo phone ta amake ke diyechilo?'),
  reword('everyday/blood-group', 'bengali', 'আমার রক্তের গ্রুপ কী?'),
  reword('everyday/penicillin', 'english', 'which antibiotic should I avoid?'),
  respell('everyday/thyroid', 'bengali', 'osudh', 'oshudh', 'amar kon osudh cholche?'),
  respell(
    'everyday/family-doctor',
    'english',
    'familly',
    'family',
    'who does our familly see when someone is ill?',
  ),
  reword('everyday/knee', 'english', 'which leg did I get operated on?'),
  respell('everyday/rent', 'hindi', 'kiraaya', 'kiraya', 'is baar kiraaya kitna bhejna hai?'),
  respell('everyday/landlord', 'english', 'lanlord', 'landlord', "what is our lanlord's name?"),
  ask('everyday/gas', 'bengali', 'gas book korte hole kar number lage?'),
  respell('everyday/router', 'english', 'routre', 'router', 'where did I put the routre?'),
  reword('everyday/meter', 'english', 'where do I check how much power we have used?'),
  ask('everyday/inverter', 'hindi', 'inverter ki battery mein paani kab dalna hai?'),
  ask('everyday/insurance', 'hindi', 'मेरा health insurance कब renew होता है?'),
  reword('everyday/deposit', 'english', 'how much do I set aside regularly?'),
  reword('everyday/salary', 'english', 'on which date does my pay arrive?'),
  respell('everyday/tax-papers', 'hindi', 'kaagaz', 'kagaz', 'ITR wale kaagaz kahan hain?'),
  ask('everyday/mother-home', 'bengali', 'আমার মা কোথায় থাকেন?'),
  reword('everyday/sister', 'bengali', 'amar chhoto bon er naam ki?'),
  reword('everyday/father', 'english', 'what did my dad do for a living before he stopped?'),
  respell('everyday/niece', 'english', 'clas', 'class', 'which clas is Pihu in now?'),
  respell(
    'everyday/grandmother',
    'bengali',
    'takurma',
    'thakurma',
    'amader takurma r boyosh koto?',
  ),
  reword('everyday/waking', 'hindi', 'main subah kitne baje uthta hoon?'),
  respell(
    'everyday/no-meat',
    'hindi',
    'mangalvar',
    'mangalwar',
    'mangalvar ko mujhe kis cheez se parhez hai?',
  ),
  respell(
    'everyday/reading',
    'english',
    'novle',
    'novel',
    'how much of my novle do I get through at bedtime?',
  ),
  reword('everyday/pen', 'english', 'what stationery would suit me best?'),
  ask('everyday/fennel', 'english', 'what do I chew after dinner?'),
];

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

const TUNING_FACT_NO_MEMORY_MESSAGES: Message[] = [
  say('english', 'in which year did the first mobile phone go on sale?'),
  say('english', 'how do you spell "diarrhoea" correctly?'),
  say('english', 'what does a family doctor study before practising?'),
  say('english', 'list three words that rhyme with moon'),
  say('english', 'who decides when a leap second is added?'),
  say('hindi', 'ek gross mein kitne dozen hote hain?'),
  say('hindi', 'जन्मदिन पर केक काटने की परंपरा कहाँ से आई?'),
  say('bengali', 'doctor shobder bangla ki?'),
  say('bengali', 'tin er ghorer namta ta bolo'),
  say('bengali', 'আলোর গতি কত?'),
];

export const TUNING_NO_MEMORY_MESSAGES = [...NO_MEMORY_MESSAGES, ...TUNING_FACT_NO_MEMORY_MESSAGES];

export const HELD_OUT_NO_MEMORY_MESSAGES: Message[] = [
  say('english', 'how is a doctor of philosophy different from a medical doctor?'),
  say('english', 'write a four line birthday verse that a card maker could print'),
  say('english', 'how does a mobile phone mast pass a call on to the next one?'),
  say('english', 'in a novel, how might a doctor break bad news gently?'),
  say('english', "why is a baker's dozen thirteen?"),
  say('english', 'convert 72 fahrenheit to celsius'),
  say('english', 'which Latin words does "anniversary" come from?'),
  say('english', 'where does the word "salary" come from?'),
  say('english', 'why do cats purr?'),
  say('english', 'what is the plural of "mother-in-law"?'),
  say('english', 'how many keys does a full size piano have?'),
  say('english', 'give me a formal synonym for "happy"'),
  say('hindi', 'phone ko shuddh Hindi mein kya kehte hain?'),
  say('hindi', 'birthday cake banane ki aam recipe batao'),
  say('hindi', 'डॉक्टर लोग सफ़ेद कोट क्यों पहनते हैं?'),
  say('hindi', 'भारत का राष्ट्रीय पक्षी कौन सा है?'),
  say('bengali', 'phone shobdo ta kon bhasha theke esheche?'),
  say('bengali', 'prithibir sobcheye boro mohasagor konta?'),
  say('bengali', "'ডাক্তার' শব্দটা ইংরেজিতে কীভাবে বানান করে?"),
  say('bengali', 'রামধনুতে কটা রং থাকে?'),
];
