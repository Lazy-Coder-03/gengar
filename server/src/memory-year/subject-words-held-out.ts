// Messages that need no memory, though each holds an ordinary word that is a subject of memories.
// They are for measuring the lookup once and never for choosing its rules.
import type { Language, Message } from './questions.ts';

function say(language: Language, text: string): Message {
  return { language, text };
}

export const HELD_OUT_SUBJECT_WORD_MESSAGES: Message[] = [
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
