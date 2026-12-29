// Messages for tuning in which a word stands that is also a subject of memories. In the first list it is
// an ordinary word, such as "time", and no memory is needed. In the second it is a name, and the memories
// about it should come. Every text is invented.
import type { Language, Message } from './questions.ts';

function say(language: Language, text: string): Message {
  return { language, text };
}

function name(language: Language, subject: string, text: string): Message & { subject: string } {
  return { language, text, subject };
}

export const TUNING_SUBJECT_WORD_MESSAGES: Message[] = [
  say('english', 'what time is it in Tokyo right now?'),
  say('english', 'how much time does light need from the sun to the earth?'),
  say('english', 'what was the first money made of?'),
  say('english', 'who prints the money of Switzerland?'),
  say('english', 'how do I set the time on a Casio watch?'),
  say('english', 'give me a title for a talk about whales'),
  say('english', 'how long should a wedding talk be?'),
  say('english', 'why does time pass slower near a black hole?'),
  say('english', 'is money a good reason to change jobs?'),
  say('english', 'what is the time complexity of quicksort?'),
  say('english', 'translate "time is money" into Latin'),
  say('english', 'how do parrots learn to talk?'),
  say('english', 'what food do penguins eat in winter?'),
  say('english', 'which food has the most iron?'),
  say('english', 'explain health insurance in Germany'),
  say('english', 'what does a study with a control group mean?'),
  say('english', 'how do places get their names?'),
  say('english', 'what work does a notary do?'),

  say(
    'english',
    'Please rewrite this mail so that it sounds polite: the printer on the second floor has stopped again, the paper gets stuck after three pages, and the company that repairs it has not called back since Tuesday. We need it before the meeting on Friday morning. I have little time today.',
  ),
  say(
    'english',
    'My code reads a file line by line and sums the numbers in the third column, but the total is wrong when a line is empty. How can I skip the empty lines and print the name of the file together with the total at the end? Take your time.',
  ),
  say(
    'english',
    'Explain in simple words why the sky looks blue during the day and red in the evening, what dust and water in the air have to do with it, and whether the colour would be the same on a planet with a thinner atmosphere. It is for a short talk.',
  ),
  say(
    'english',
    'Translate this into French: the train leaves at nine in the morning from the main station, please bring your ticket, a bottle of water and warm clothes, because it is cold in the mountains even in summer. Save me some time and give only the translation.',
  ),
  say(
    'english',
    'Write a short story of two hundred words for children about a small boat that crosses a river at night, meets an old turtle, loses its lamp and finds the way home by listening to the bells of the village. Take your time.',
  ),
  say(
    'english',
    'I got this error after the update: cannot connect to the database, connection refused on port 5432. The service is running, the password did not change, and the other machine in the same network connects without a problem. What should I check first? I have little time today.',
  ),
  say(
    'english',
    'Give me a table that compares electric cars and petrol cars by price, range, cost of repair and noise, and add one sentence for each row that says which of them is better for someone who drives mostly in a city. The money matters most.',
  ),
  say(
    'english',
    'Summarise this text: the council decided on Monday to close the old bridge for six months, buses will take the road along the lake, shops near the market fear that fewer people will come, and the work is paid by the state.',
  ),
  say(
    'english',
    'What is the best way to learn the guitar as an adult, how long should one practise each day, is a teacher needed in the first months, and which songs are easy enough for a beginner with small hands? There is not much free time for it.',
  ),
  say(
    'english',
    'Can you check this paragraph for mistakes: yesterday we was walking to the park when a dog start to follow us, my friend give him some bread and he eat it very quick, then he run away to a big house near the school. Take your time.',
  ),
  say(
    'english',
    'Draft a friendly notice for the neighbours: the water will be off on Saturday from ten to two while a plumber changes the main valve, please fill a bucket before that and do not use the lift during the work.',
  ),
  say(
    'english',
    'How does a refrigerator keep food cold, what does the pump at the back do, why does it get warm behind it, and does it use more power when the door is opened often in a hot kitchen?',
  ),
  say(
    'english',
    'Turn these notes into a list: buy paint, measure the window, call the carpenter, sand the old table, ask the shop about delivery, borrow a ladder, clean the brushes and take the rubbish to the yard before noon. These things cannot wait.',
  ),
  say(
    'english',
    'I want to write a spreadsheet formula that takes the date in one column and the amount in another, adds up the amounts of each month, and shows an empty cell when a month has no entry at all. I have little time today.',
  ),
  say(
    'english',
    'Describe how bread is made in a factory, from flour, yeast and salt to the wrapped loaf in the shop, and say which steps a small bakery does by hand and which ones machines do faster. It is for a talk at a school.',
  ),
  say(
    'english',
    'Give me ten questions for a school quiz about oceans, rivers, volcanoes and deserts, with four answers for each question, mark the right one, and make the last three harder than the first ones. The class had to study all of it.',
  ),
  say(
    'hindi',
    'Mujhe ek chhoti kavita likh do jisme baarish, purani train, chai ki dukaan aur ek khoya hua chhata ho, bhasha saral rakhna aur ant mein thodi si hasi bhi aani chahiye. Aaj time kam hai.',
  ),
  say(
    'bengali',
    'Ekta chithi likhe dao school er principal ke: brishti te mather deyal bhenge geche, bachchara okhane khela korte parche na, tai taratari mistri pathiye deyal ta thik korar onurodh janacchi. Aaj time kom.',
  ),
  say(
    'english',
    'Compare working from an office with working from home: travel time, noise, meetings, lunch, the cost of heating, how fast one gets an answer from a colleague, and how easy it is to stop in the evening.',
  ),
  say(
    'english',
    'Shorten this text to two sentences: the museum opens a new hall in spring with maps, coins and tools of sailors, children get in free on Sundays, and a guide explains every hour how ships found their way by the stars. I have little time today.',
  ),

  say('english', 'name three things that float on water'),
  say('english', 'what do people in Iceland do in their free time?'),
  say('hindi', 'London mein abhi kya time hua hai?'),
  say('hindi', 'money plant ko dhoop chahiye ya chhaon?'),
  say('hindi', 'ek achhi talk ki shuruaat kaise karte hain?'),
  say('hindi', 'चाँद पर time धरती से अलग क्यों चलता है?'),
  say('hindi', 'street food को अंग्रेज़ी में कैसे समझाऊँ?'),
  say('bengali', 'space e astronaut ra ki food khay?'),
  say('bengali', 'work from home er bangla ki hobe?'),
  say('bengali', 'group study korar niyom gulo bolo'),
  say('bengali', 'mental health niye ekta slogan likhe dao'),
  say('bengali', 'জাপানে এখন কটা বাজে, time zone টা কী?'),
  say('bengali', 'পৃথিবীর প্রথম কাগজের money কোন দেশে ছাপা হয়?'),

  say('english', 'Why does food go bad faster in humid weather?'),
  say(
    'english',
    'Rewrite this notice in a polite tone and keep it under fifty words: Residents must not leave food in the corridor, because stray animals tear open the bags, the smell spreads across every floor and the cleaning staff have to scrub the tiles twice.',
  ),
  say('hindi', 'food poisoning और stomach flu में क्या फर्क होता है?'),
  say('bengali', 'fridge chhara ranna kora food koto ghonta bhalo thake?'),

  say('english', 'Translate into Italian: Public health depends on clean water.'),
  say(
    'english',
    'Summarise the following paragraph in three bullet points for a school poster: Good public health begins with clean water, working drains and regular vaccination, while crowded housing and poor ventilation help infections spread from one family to another.',
  ),
  say('hindi', 'health insurance mein deductible aur copay ka matlab simple words mein samjhao'),
  say('bengali', 'World health day নিয়ে স্কুলের দেয়াল পত্রিকার জন্য পাঁচ লাইনের একটা লেখা দাও'),

  say('english', 'train covers 340 km at 85 km/h, how much time does it take'),
  say('english', 'What time is it in UTC when a clock in Tokyo shows 9 pm?'),
  say(
    'hindi',
    'ek python function likho jo log file padhe, har line se time nikale, sabse dheemi request dhoondhe aur result ko table format mein print kare, saath mein chhote comments bhi likhna',
  ),
  say('bengali', 'সূর্য থেকে পৃথিবীতে আলো আসতে কত time নেয়?'),

  say('english', 'Is "free time" ever written with a hyphen, for example before a noun?'),
  say(
    'english',
    'Write a short debate speech for class eight arguing that children today have less free time than children had fifty years ago, with one opening question, three reasons, a counterargument and a strong closing line.',
  ),
  say('hindi', '"free time" का संस्कृत में क्या अनुवाद होगा?'),
  say('bengali', 'free time niye ekta chhoto english paragraph likhe dao, class five er level e'),

  say('english', 'Explain the internet of things to a ten year old'),
  say('english', 'What three things should every rental agreement mention?'),
  say(
    'english',
    'Turn these rough notes into a formal email to a building manager: printer jams every morning, two chairs broken, lift light flickers, water cooler leaks, these things must be repaired before the inspection, ask for a written reply.',
  ),
  say(
    'hindi',
    'english mein "all things considered" ka matlab kya hota hai? do sentence bana ke dikhao',
  ),

  say('english', 'what is a double blind study'),
  say(
    'english',
    'Correct the grammar: The study were conducted on two hundred mice and it show no effect.',
  ),
  say('hindi', 'case study और survey में क्या अंतर है, एक उदाहरण के साथ बताओ'),
  say(
    'bengali',
    'নিচের অংশটা সহজ বাংলায় বুঝিয়ে দাও: The study followed four hundred farmers over six seasons and found that mixed planting reduced insect damage, although the total harvest stayed nearly the same.',
  ),

  say('english', 'How do parrots talk without lips?'),
  say('english', 'give me 5 catchy titles for a talk on saving rainwater'),
  say(
    'hindi',
    'पाँच मिनट की talk के लिए भाषण लिखो जिसमें प्लास्टिक कचरे की समस्या, नदियों पर असर, सरल घरेलू उपाय, बच्चों की भूमिका, सरकार की जिम्मेदारी और अंत में एक छोटी कविता शामिल हो',
  ),
  say('bengali', '"small talk" er bangla protishobdo ki hobe?'),

  say('english', 'How do noise cancelling headphones work?'),
  say('english', 'In physics, is any work done when a heavy bag is held still?'),
  say(
    'english',
    'Proofread this and fix only the spelling: We beleive remote work improves concentraton, lowers traffic and helps smaller towns, but managers must definately set clear goals, share writen updates and respect evening hours.',
  ),
  say('hindi', 'vaccine body mein kaise work karti hai, 3 line mein batao'),
  say('bengali', 'heat pump কীভাবে work করে?'),

  say('english', 'Who decides how much money a central bank prints?'),
  say('english', 'Make up a limerick about a goat that eats paper money'),
  say(
    'english',
    'Solve this step by step: A school fair collected money from two hundred and forty tickets. Children paid fifteen rupees each, adults paid forty rupees each, and the total collection was six thousand one hundred rupees. How many adults came?',
  ),
  say('bengali', 'money laundering mane ki, ekta sohoj udahoron diye bojhao'),

  say('english', 'Round 3.14159 to four decimal places'),
  say(
    'english',
    'List the ten coldest inhabited places on earth in a table with the average january temperature',
  ),
  say('hindi', 'इस वाक्य की गलती ठीक करो: There is many beautiful places in the mountains.'),
  say('bengali', 'দশমিকের পর তিন places পর্যন্ত 22/7 কত হয়?'),

  say('english', 'why does airline food taste so bland'),
  say('english', 'name a food that starts with q'),
  say('hindi', 'food processor aur mixer grinder mein farak kya hota hai'),
  say('bengali', 'পৃথিবীর কোন দেশে সবচেয়ে বেশি food নষ্ট হয়?'),

  say('english', 'is health countable in English, like can you say two healths'),
  say(
    'english',
    'Make a one page flyer for a village health camp: free blood pressure checks, eye tests for seniors, a dental van outside, bring old prescriptions, doors open at nine, every child gets a cartoon sticker.',
  ),
  say('hindi', 'World Health Organization का मुख्यालय किस शहर में है?'),
  say('bengali', 'health drink gulo te ashole ki thake?'),

  say('english', 'how do sundials show the time when its cloudy lol'),
  say('english', 'fastest time ever for a 100m sprint?'),
  say(
    'english',
    'heres a cron line, 0 */6 * * 1-5, tell me each time it fires during a normal week and how to shift everything by twenty minutes without touching weekends',
  ),
  say('hindi', 'railway time table mein 00:15 ka matlab raat hai ya din?'),
  say('bengali', 'time travel নিয়ে একটা মজার ধাঁধা বলো'),

  say('english', 'Did medieval peasants have much free time?'),
  say('hindi', 'free time और leisure में से कौन सा शब्द ज़्यादा औपचारिक है?'),
  say('bengali', 'robot der free time thakle ora ki korto, ekta mojar golpo bolo'),

  say('english', 'what things conduct electricity apart from metals'),
  say(
    'english',
    'Rewrite as a numbered checklist for someone moving abroad: cancel subscriptions, collect school certificates, scan important papers, sell heavy furniture, close unused accounts and ship the remaining things by sea before summer.',
  ),
  say('hindi', 'Stranger Things के पहले सीज़न में कितने एपिसोड हैं?'),

  say('english', 'How many people do you need for a pilot study?'),
  say(
    'english',
    'Explain this the way a newspaper would: a study tracked nine thousand nurses across twelve countries, those sleeping under six hours reported more headaches, yet the authors warn that stress may explain most of the difference.',
  ),
  say('hindi', 'study शब्द का past tense क्या होता है?'),
  say('bengali', 'একটা study তে placebo কেন দেওয়া হয়?'),

  say('english', 'do dolphins really talk to each other'),
  say('english', "talk or speak, which one goes with 'to a crowd'?"),
  say(
    'english',
    'Write a funny closing line for a ten minute talk about bees, something that mentions honey, tiny wings, very busy queens and an audience already thinking about lunch.',
  ),
  say('bengali', 'talk show ar podcast er moddhe tofat ta ki'),

  say('english', 'how do zips work'),
  say('english', 'Work out the area of a circle with radius 7'),
  say(
    'english',
    'Compare how antivirus and a firewall work when a laptop is offline, what each one blocks afterwards, whether running both slows down older machines, and which settings beginners should leave alone.',
  ),
  say('hindi', 'बच्चों वाली भाषा में बताओ कि solar panel कैसे work करता है'),
  say('bengali', 'microwave কীভাবে work করে, ছোট করে বলো'),

  say('english', 'why do people say money doesnt grow on trees'),
  say('english', 'how much money does each player get at the start of monopoly?'),
  say(
    'english',
    'Make three word problems for class six where friends pool money for a picnic, split the leftover coins equally and discover that somebody paid twice. Put the answers at the bottom with every step shown.',
  ),
  say(
    'hindi',
    'black money kya hota hai, aise samjhao jaise kisi bachche ko samjhate hain, cash, nakli bill, hawala aur benami property sabka chhota example dena, phir teen line mein summary likhna',
  ),
  say('bengali', 'money order jinish ta ki, ekhono chole?'),

  say('english', 'Which places on earth get no rain at all?'),
  say('english', 'places or plaices, which one is the fish'),
  say('hindi', "english mein 'places' noun hai ya verb?"),
  say('bengali', 'কোন কোন places এ মেরুজ্যোতি দেখা যায়?'),
];

export const TUNING_NAME_MESSAGES: (Message & { subject: string })[] = [
  name('english', 'Indrel', 'I will see Indrel tomorrow'),
  name('english', 'Hestia', 'Hestia is coming over this evening'),
  name('english', 'Corvin', 'I just ran into Corvin at the station'),
  name('english', 'Quenby', 'Quenby called me twice today'),
  name('english', 'Lusine', 'guess who wrote to me, Lusine!'),
  name('english', 'Aldrik', 'we are meeting Aldrik next week'),
  name('english', 'Zubin', 'Zubin says hello'),
  name('hindi', 'Hemvi', 'kal Hemvi se milna hai'),
  name('hindi', 'Saanvik', 'Saanvik का फ़ोन आया था अभी'),
  name('hindi', 'Tarini', 'aaj shaam ko Tarini aa rahi hai'),
  name('bengali', 'Palash', 'kal Palash er sathe dekha hobe'),
  name('bengali', 'Neoma', 'Neoma আজ আমাদের বাড়ি আসছে'),
  name('english', 'Quivzor Park', 'on my way to Quivzor Park now'),
  name('english', 'Bhorvuz Lake', 'we are going to Bhorvuz Lake on Sunday'),
  name('english', 'Hazvim Ford', 'I am passing through Hazvim Ford tomorrow'),
  name('hindi', 'Morvazi market', 'main abhi Morvazi market ja raha hoon'),
  name('bengali', 'Kavzun Hill', 'kal shokale Kavzun Hill jacchi'),
  name('english', 'Ferzivok', 'back home from Ferzivok at last'),
];
