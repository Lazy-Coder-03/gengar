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
