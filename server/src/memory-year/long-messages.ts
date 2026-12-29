// Long messages, as one pastes or describes them: some need no memory, some have a real need of
// one fact. Every text is invented. The tuning parts are for choosing the rules of the lookup, the
// held-out parts for measuring them once.
import type { Language, Message, Question } from './questions.ts';

function say(language: Language, text: string): Message {
  return { language, text };
}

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

export const TUNING_LONG_MESSAGES: Message[] = [
  say(
    'english',
    'Reword this mail so it sounds polite: "Your invoice is overdue by three weeks. Send payment immediately or the courier service stops."',
  ),
  say(
    'english',
    'Find the bug in this function: it loops over the orders list, adds each price to total, but returns zero whenever the basket has one item.',
  ),
  say(
    'english',
    'Write a short story about a village doctor who crosses a flooded river at night to reach a child running a high fever.',
  ),
  say(
    'english',
    'Summarise this passage in two lines: "Swimming in cold water raises heart rate sharply, so beginners should enter slowly and never go alone."',
  ),
  say(
    'english',
    'Compare travelling by overnight train with flying for a journey of nine hundred kilometres: cost, comfort, luggage limits and carbon emissions.',
  ),
  say(
    'english',
    'Plan a generic three day trip to a hill town, with one museum, one long walk, cheap local food and time to rest.',
  ),
  say(
    'english',
    'Explain the word "amortisation" as used here: "The lender spreads the principal across sixty instalments, and amortisation front-loads the interest portion."',
  ),
  say(
    'english',
    'Make this notice clearer: "Residents are hereby informed that lift maintenance shall be undertaken on Friday, during which usage is prohibited."',
  ),
  say(
    'english',
    'Draft five interview questions for someone applying to work at a bakery, covering early shifts, hygiene, teamwork and handling angry customers.',
  ),
  say(
    'english',
    'Correct the grammar here: "Each of the students have submitted their assignment before the deadline, except the two monitors which was absent from the previous rehearsal."',
  ),
  say(
    'english',
    'Suggest a birthday party theme for a fictional eight year old who likes dinosaurs, with games, decorations, a cake idea and return gifts.',
  ),
  say(
    'english',
    'Turn this recipe for four into one for eleven people: two cups rice, three onions, one spoon salt, five cups water, half cup oil.',
  ),
  say(
    'hindi',
    'Is paragraph ka English mein anuvaad karo: "Baarish ke mausam mein purani imaaraton ki deewaron mein seelan aa jaati hai aur paint ukhadne lagta hai."',
  ),
  say(
    'hindi',
    'Ek kahani likho jisme ek boodha chaiwala station par roz aakhri train ka intezaar karta hai, aur ek raat train se chitthi utarti hai.',
  ),
  say(
    'hindi',
    'इस नोटिस को आसान भाषा में लिखो: "समस्त किरायेदारों को सूचित किया जाता है कि मासिक किराया निर्धारित तिथि के उपरांत विलंब शुल्क सहित स्वीकार होगा।"',
  ),
  say(
    'hindi',
    'ठंडे पानी और गुनगुने पानी से नहाने के फ़ायदे और नुकसान की तुलना करो, त्वचा, नींद, खून के बहाव और थकान के हिसाब से।',
  ),
  say(
    'bengali',
    'Ei lekha ta chhoto kore dao: "Shohorer rastay proti din gari barche, tai office jaowar somoy onek beshi lagche ebong dhoa te shwasher somosya barche."',
  ),
  say(
    'bengali',
    'Ekta golpo lekho jekhane ek daktar babu nouka kore chor er gram e jan, kintu pouche dekhen rogi ashole ekta chhagol.',
  ),
  say(
    'bengali',
    'এই অনুচ্ছেদটা ইংরেজিতে অনুবাদ করো: "বর্ষার শুরুতে চাষিরা ধানের চারা রোপণ করেন, আর ভালো বৃষ্টি হলে শরতে গোলা ভরে ওঠে।"',
  ),
  say(
    'bengali',
    'ট্রেন আর বাসে লম্বা যাত্রার তুলনা করো: খরচ, আরাম, সময়, নিরাপত্তা, খাবার আর বয়স্ক যাত্রীদের সুবিধার দিক থেকে।',
  ),
  say(
    'english',
    'This query takes forty seconds: it joins the invoices table to customers, filters on a date range and sorts by amount. Which indexes help?',
  ),
  say(
    'english',
    'Write a limerick about a dentist who is terrified of teeth, keeps fainting in the clinic and finally opens a flower shop instead.',
  ),
  say(
    'english',
    'Argue both sides of a school debate: should homework be abolished for children under ten? Give three strong points each and a rebuttal.',
  ),
  say(
    'english',
    'Here is a paragraph from a tenancy guide: "A security deposit is refundable, less deductions for damage beyond ordinary wear." What counts as ordinary wear?',
  ),
  say(
    'english',
    'Shorten this cover letter for an imaginary applicant: "Having spent several rewarding years coordinating volunteers, the candidate is enthusiastic about joining your esteemed organisation."',
  ),
  say(
    'english',
    'Outline a lesson for adults on reading an electricity bill, covering units, fixed charges, slabs, late fees and ways to dispute errors.',
  ),
  say(
    'english',
    'Why does the stylesheet break here: the sidebar floats left, the footer climbs up beside it, and the buttons overlap on narrow screens?',
  ),
  say(
    'english',
    'Describe the difference between a virus and a bacterium to a curious twelve year old, using a factory, a burglar and a garden.',
  ),
  say(
    'english',
    'Proofread this advert: "Freshly painted flat availabel for rent, two bedroom, near metro, no broker fees, family preffered, call after six."',
  ),
  say(
    'english',
    'Give a packing checklist for a generic five day winter camping trip, including clothing layers, cooking gear, first aid and waste bags.',
  ),
  say(
    'english',
    'Translate into Spanish: "The museum closes early on public holidays, photography is forbidden inside the gallery and large bags stay at reception."',
  ),
  say(
    'english',
    'Invent a polite complaint from a fictional passenger whose suitcase arrived with a broken wheel after a delayed flight and a missed connection.',
  ),
  say(
    'hindi',
    'Is code mein galti dhoondo: array ko sort karne ke baad sabse bada number pehle index se uthaya ja raha hai, isliye output ulta aata hai.',
  ),
  say(
    'hindi',
    'Dadi aur pote ki ek chhoti kahani sunao jisme barsaat ki raat bijli chali jaati hai aur dono mombatti ki roshni mein paheliyan poochte hain.',
  ),
  say(
    'hindi',
    'इस अंश का सार दो पंक्तियों में बताओ: "नियमित व्यायाम से हृदय मज़बूत होता है, परंतु चिकित्सक की सलाह के बिना अचानक कठिन कसरत शुरू करना जोखिम भरा हो सकता है।"',
  ),
  say(
    'hindi',
    'किसी काल्पनिक पुस्तकालय के लिए निमंत्रण पत्र लिखो: वार्षिक पुस्तक मेला, कवि सम्मेलन, बच्चों की चित्रकला प्रतियोगिता और शाम का जलपान।',
  ),
  say(
    'bengali',
    'Ei chithi ta aro bhodro bhabe likhe dao: "Apnader dokaner deoa mixer du diner modhyei kharap hoyeche, taka ferot din noyto obhijog janabo."',
  ),
  say(
    'bengali',
    'Python e ekta chhoto program dekhao ja ekta text file poRe proti ta shobdo koto bar eseche gune sobcheye beshi doshta chhape.',
  ),
  say(
    'bengali',
    'একটা রূপকথা লেখো যেখানে এক রাজকন্যা জন্মদিনে সোনার গয়না না চেয়ে একটা পুরোনো নৌকা চায় আর সমুদ্রে বেরিয়ে পড়ে।',
  ),
  say(
    'bengali',
    'এই কথাটার মানে বুঝিয়ে দাও: "মুদ্রাস্ফীতি বাড়লে সঞ্চয়ের ক্রয়ক্ষমতা কমে, যদি সুদের হার দামের বৃদ্ধির চেয়ে নিচে থাকে।"',
  ),
  say(
    'english',
    'git says "refusing to merge unrelated histories" after pulling from a fresh remote, the local folder has twelve commits already. safest way to combine both?',
  ),
  say(
    'english',
    'can you make this less stiff: "Kindly be advised that the swimming pool shall remain inaccessible to all members pending completion of tiling works."',
  ),
  say(
    'english',
    'Need a riddle for kids where the answer is a lighthouse. Four rhyming lines, no hard words, and dont mention ships or the sea directly.',
  ),
  say(
    'english',
    'whats actually happening when bread dough rises, and why does it collapse if left overnight on a warm counter instead of the fridge?',
  ),
  say(
    'english',
    'Sort these by population, biggest first, and give rough figures: Peru, Norway, Ghana, Vietnam, Portugal, Kenya, Chile, Nepal, Hungary, Cuba',
  ),
  say(
    'english',
    'Pretend you are a grumpy museum guard and answer a tourist who keeps asking whether the dinosaur skeleton is real and why touching is banned.',
  ),
  say(
    'english',
    'Which is cheaper over ten years, a gas heater or a heat pump? Assume a small brick house, mild winters and electricity prices rising slowly.',
  ),
  say(
    'english',
    'Turn into bullet points: "The bakery will switch suppliers in spring, train two apprentices, repaint the front window and stop selling plastic cutlery altogether."',
  ),
  say(
    'english',
    'what makes an old laptop fan spin loudly even when nothing is open, and in which order should a beginner check the possible reasons?',
  ),
  say(
    'english',
    'Summarise the plot of a typical heist film in sixty words, then the same plot again but every thief is a retired librarian with terrible eyesight.',
  ),
  say(
    'english',
    'A tank fills through one tap in six hours and empties through a drain in nine. Both are open, how long until full? Show steps.',
  ),
  say(
    'english',
    'Is this contract clause fair to a freelancer: "Payment falls ninety days after acceptance, and the client may reject deliverables without giving reasons"?',
  ),
  say(
    'hindi',
    'yeh message thoda pyaar se likho: "Aapka kutta har raat bhaunkta hai aur poori building jaag jaati hai, isko chup karaiye warna shikayat hogi."',
  ),
  say(
    'hindi',
    'cricket aur baseball mein kya fark hai, pitch, bat, players ki ginti, out hone ke tareeke aur match ki lambai ke hisaab se table banao',
  ),
  say(
    'hindi',
    'कक्षा पाँच के बच्चों के लिए ज्वालामुखी पर छोटा नाटक लिखो, जिसमें पहाड़, लावा, चिड़िया और एक डरपोक बादल आपस में बहस करते हैं।',
  ),
  say(
    'hindi',
    'इस मुहावरे का मतलब और दो उदाहरण दो: "ऊँट के मुँह में जीरा", फिर इससे मिलता जुलता अंग्रेज़ी मुहावरा और उसका शाब्दिक अनुवाद भी लिखो।',
  ),
  say(
    'bengali',
    'ekta choto natok lekho, duto biral ek tukro mach niye jhogra korche, sheshe ekta kaak eshe mach niye ure jay, sobai haste thake.',
  ),
  say(
    'bengali',
    'javascript e array theke duplicate soriye boro theke choto sajanor code dao, sathe proti line er pashe bangla comment likhe bujhiye dio.',
  ),
  say(
    'bengali',
    'বিজ্ঞান মেলার জন্য আগ্নেয়গিরির মডেল বানানোর ধাপগুলো বলো, ভিনেগার, খাবার সোডা, মাটি আর রং লাগবে, খরচ যেন কম হয়।',
  ),
  say(
    'bengali',
    'এই লাইনটা আরও সুন্দর করে লেখো: "নদীর ধারে সন্ধ্যা নামছে, পাখিরা ফিরছে, দূরে মাঝির গান শোনা যাচ্ছে, হাওয়ায় কাশফুল দুলছে।"',
  ),
];

export const HELD_OUT_LONG_MESSAGES: Message[] = [
  say(
    'english',
    'docker build fails at the npm install step with "no space left on device" although the disk shows forty gigabytes free, what else fills up?',
  ),
  say(
    'english',
    'Write a thank you speech for a fictional football coach retiring after thirty seasons, warm but not soppy, with one joke about muddy boots.',
  ),
  say(
    'english',
    'what would happen to the tides, the seasons, night animals and the length of a day if the moon suddenly drifted twice as far away?',
  ),
  say(
    'english',
    'Check the tone of this reply, does it sound rude: "As mentioned twice already, the file was attached. Please scroll down before asking again."',
  ),
  say(
    'english',
    'Give three opening moves for a chess beginner playing white, with the idea behind each and the most common mistake black players punish.',
  ),
  say(
    'english',
    'Put these events in order with dates: fall of Constantinople, first printed Bible, Magellan sets sail, Black Death reaches Europe, Columbus lands.',
  ),
  say(
    'english',
    'this regex should match postcodes but also accepts lowercase letters and trailing spaces: ^[A-Z]{2}[0-9]{4}. How to tighten it and test edge cases?',
  ),
  say(
    'english',
    'Explain compound interest to a teenager using pizza slices, then show how a small sum doubles over twenty years at five percent.',
  ),
  say(
    'english',
    'Come up with ten names for an imaginary cat cafe, playful, short, easy to pronounce, no puns on "purr" and nothing sounding like a hospital.',
  ),
  say(
    'english',
    'Which stretches help after sitting at a desk for eight hours? List six, how long to hold each, and when to stop if something hurts.',
  ),
  say(
    'english',
    'Rephrase for a road sign, twelve words at most: "Drivers are requested to reduce speed because cattle frequently wander across this stretch after sunset."',
  ),
  say(
    'english',
    'Script a phone call between a polite robot and an impatient customer who ordered purple curtains but received a crate of live lobsters.',
  ),
  say(
    'hindi',
    'is shayari ka matlab samjhao aur batao kis mood ki hai: "Raaste khamosh hain, mausam bhi thehra hua, ek dariya hai jo andar behta raha."',
  ),
  say(
    'hindi',
    'pressure cooker mein rajma jaldi kyun galta hai, bhaap, dabav aur ubalne ke taapmaan ka science aasan shabdon mein samjhao, ek chhota diagram bhi banao',
  ),
  say(
    'hindi',
    'किसी काल्पनिक गाँव के मेले का वर्णन करो, जिसमें झूले, जलेबी, कठपुतली का खेल, खोया हुआ बच्चा और अंत में अचानक आई आँधी शामिल हो।',
  ),
  say(
    'hindi',
    'इन शब्दों से पाँच वाक्य बनाओ और हर वाक्य का काल भी बताओ: नदी, पतंग, दौड़ना, चुपचाप, पुराना, सोचना, खिड़की, अचानक।',
  ),
  say(
    'bengali',
    'ei email er uttor ta bhodro kore likho: "Apnader order deri hobe, truck majhpothe noshto hoyeche, notun tarikh porer soptahe janano hobe."',
  ),
  say(
    'bengali',
    'football ar rugby r niyom er tulona koro: khelowar koto jon, bol er akar, point paoar upay, match er somoy ar foul er shasti.',
  ),
  say(
    'bengali',
    'এই অঙ্কটা ধাপে ধাপে করে দেখাও: একটা দোকানদার বারোশো টাকার জিনিস পনেরো শতাংশ ছাড়ে বেচে তবু দশ শতাংশ লাভ করে, কেনা দাম কত?',
  ),
  say(
    'bengali',
    'সুন্দরবনের বাঘ নিয়ে চতুর্থ শ্রেণির উপযোগী একটা রচনা লেখো, বাসস্থান, খাদ্য, বিপদ আর সংরক্ষণের উপায় আলাদা অনুচ্ছেদে থাকবে।',
  ),
];

export const TUNING_LONG_QUESTIONS: Question[] = [
  ask(
    'gift/Nalvik',
    'english',
    "Nalvik's birthday is next week and the shop wants the order today. What present did I settle on, and can you write a warm card note?",
  ),
  ask(
    'cooks-dish/Vidana',
    'english',
    'Vidana is cooking for the neighbours on Saturday and wants a shopping list. Which dish does Vidana make best, and what ingredients and quantities go into it?',
  ),
  ask(
    'project-budget/Netzuvo',
    'hindi',
    'Netzuvo ki meeting mein kharche ka hisab dena hai; common fund se kaunsa samaan lena tay hua tha, aur uska ek chhota sa quotation request likh do.',
  ),
  ask(
    'place-food/Chavzuni Enclave',
    'bengali',
    'আজ বিকেলে অতিথিদের নিয়ে Chavzuni Enclave ঘুরতে যাব; ওখানে কোন খাবারটা ভালো পাওয়া যায়, আর কতটা অর্ডার করলে পাঁচজনের হবে?',
  ),
  ask(
    'birthday/Hestia',
    'english',
    'The florist needs a delivery date for the bouquet. On what day was Hestia born, and could you compose two cheerful lines for the card?',
  ),
  ask(
    'child/Kalyra',
    'hindi',
    'Kalyra के घर खिलौना भेजना है और पार्सल पर बच्चे का नाम लिखवाना है; बेटे का नाम क्या है, और साथ में एक प्यारा संदेश भी बना दो।',
  ),
  ask(
    'vehicle/Meriva',
    'english',
    'The stall boxes, two folding tables and a banner must reach the fair on Sunday. Could the van Meriva owns take them, and what should the request say?',
  ),
  ask(
    'venue/Pazuvel',
    'english',
    'A new volunteer asked for directions to the Pazuvel group. Tell them which room of the library it is and draft a friendly welcome message.',
  ),
  ask(
    'everyday/dentist',
    'english',
    'A filling fell out while chewing toffee last night. Remind me who the dentist is and help word a short message asking for an early appointment.',
  ),
  ask(
    'everyday/brother',
    'bengali',
    'Amar bhai er jonno parcel pathabo, courier form e shohorer naam lagbe; Sagnik ekhon kothay porashona kore, ar sathe ekta chhoto chirkut likhe dao.',
  ),
  respell(
    'goal/Sazvik',
    'hindi',
    'podhe',
    'paudhe',
    'Sazvik walon ko nursery ka order bhejna hai, dukandar ginti poochh raha hai; kul kitne podhe lagane ka irada hai, aur ek vinamra sandesh bana do.',
  ),
  respell(
    'everyday/maintenance',
    'english',
    'maintenence',
    'maintenance',
    'The treasurer is chasing unpaid dues this week. What amount is the maintenence bill, and can you draft a polite note promising payment tomorrow?',
  ),
  respell(
    'everyday/school-bus',
    'bengali',
    'chele',
    'chhele',
    'Kal theke sokale onno keu chele ke raasta porjonto egiye debe; gari ta koytay ashe, ar tar jonno ekta porishkar nirdesh likhe dao.',
  ),
  reword(
    'everyday/fuse',
    'english',
    'Guests arrive soon: hot bathing for the children and reheating the leftover curry must both happen. Is there any problem doing both of these jobs at once?',
  ),
  reword(
    'everyday/nails',
    'bengali',
    'সামনের সপ্তাহে বড় পরীক্ষা, দুশ্চিন্তায় কোন বদঅভ্যাসটা ফিরে আসে বলো তো, আর সেটা থামানোর কয়েকটা সহজ উপায় লিখে দাও।',
  ),
  ask(
    'job/Tobren',
    'english',
    'A cousin has a stiff shoulder and wants advice from someone qualified. Does Tobren still work as a physiotherapist, and how should the request be worded?',
  ),
  ask(
    'pet/Maelis',
    'english',
    'Ordering a treat hamper for Maelis, and the label needs the beagle printed on it. What is the dog called, and suggest a funny tag line.',
  ),
  ask(
    'birthday/Zorvan',
    'bengali',
    'Zorvan এর জন্মদিনের কেক আগে থেকে বলে রাখতে হবে; তারিখটা কত বলো, আর কার্ডে লেখার মতো দুটো মজার লাইন বানিয়ে দাও।',
  ),
  ask(
    'hometown/Elsabe',
    'english',
    'Making a quiz about where everyone grew up, with one round of clues for each friend. Which town belongs to Elsabe, and write three hints.',
  ),
  ask(
    'commute/Mohvin',
    'bengali',
    'Mohvin er sathe sokale dekha korbo bhabchi; o roj kise jatayat kore, strike holey bikolpo ki hote pare, ar ekta message likhe dao.',
  ),
  ask(
    'funding/Tavzim',
    'english',
    'The annual report needs an acknowledgement paragraph. Which body is it that has funded the Tavzim project, and can you phrase the official thanks formally?',
  ),
  ask(
    'everyday/penicillin',
    'hindi',
    'Kal clinic mein naya form bharna hai jisme allergy ka khana hai; mujhe kis dawa se dikkat hoti hai, aur doctor ke liye chhota note likh do.',
  ),
  ask(
    'everyday/landlord',
    'english',
    'The kitchen tap has been leaking since Monday and water is pooling under the sink. Draft a courteous note to the landlord, using the right name.',
  ),
  ask(
    'everyday/mother-home',
    'bengali',
    'পুজোর আগে মায়ের কাছে শাড়ি পাঠাতে হবে, কুরিয়ার কোম্পানি শহরের নাম চাইছে; আমার মা কোথায় থাকেন, আর প্যাকেটে কী লিখব?',
  ),
  ask(
    'everyday/niece',
    'english',
    'Buying a puzzle book for Pihu, and the shopkeeper asks which grade it should suit. Tell me the class and write a sweet inscription.',
  ),
  respell(
    'shirt-size/Kestan',
    'english',
    'shrit',
    'shirt',
    'The tailor shop wants measurements before stitching a festive gift for Kestan. Which shrit fitting should be quoted, and draft the order message.',
  ),
  respell(
    'parking/Morvazi market',
    'hindi',
    'gadi',
    'gaadi',
    'Is Sunday ko Morvazi market se tyohar ki poori khareedari hogi, saath mein bujurg bhi honge; gadi kahan lagayein, aur ek list bana do.',
  ),
  respell(
    'everyday/insurance',
    'english',
    'insurence',
    'insurance',
    'Sorting the yearly budget spreadsheet and the premium row is blank. In which month does the medical insurence come up again, and add a reminder line.',
  ),
  reword(
    'everyday/knee',
    'english',
    'The trekking organiser wants any past operations listed on the consent sheet. Which joint was once repaired for me, and how should it be phrased?',
  ),
  reword(
    'everyday/salary',
    'hindi',
    'किस्तों की तारीख़ें तय करने से पहले बताओ कि तनख़्वाह महीने में किस दिन खाते में आती है, और एक आसान बचत योजना सुझाओ।',
  ),
  ask(
    'shop/Sohrab',
    'english',
    "Guests land on Friday and I still have to get three spare sets cut for the flat. Whereabouts is Sohrab's shop, can I walk there from the station?",
  ),
  ask(
    'vegetarian/Kavesh',
    'english',
    'booking the farewell dinner now, fixed menu, chicken starters then a fish main and some pudding. is that alright for Kavesh or should i ring the restaurant',
  ),
  ask(
    'exams/Ritvi',
    'english',
    'Thinking of a beach weekend with the whole gang, probably around the 12th of march. Does that clash with Ritvi and the exams or are they over by then?',
  ),
  ask(
    'everyday/rubbish',
    'english',
    'Party leftovers everywhere, six full bags in the hallway, and the flight leaves tomorrow at noon. Will the rubbish get picked up before that or must I drag it somewhere?',
  ),
  ask(
    'everyday/tailor',
    'english',
    'so the blazer I ordered online is two inches too long in the sleeves and the wedding is saturday. who was that tailor again, maybe it can be fixed quickly',
  ),
  ask(
    'everyday/water-filter',
    'english',
    'Kitchen tap tastes metallic since yesterday and the flow has slowed down to a trickle. When did we last put in a filter, could it be finished already?',
  ),
  ask(
    'lift/Jyotra',
    'hindi',
    'Jyotra ko naya office dikhana hai, meeting barahvi manzil par hai aur hum pehle se late chal rahe hain. lift le lein ya koi dikkat hogi?',
  ),
  ask(
    'registration/Fivzora',
    'hindi',
    'पड़ोस के दो बच्चे Fivzora में आना चाहते हैं, पर उनके माता-पिता बाहर गए हैं और अगले हफ़्ते लौटेंगे। registration तब तक चलेगा या आज ही करवा दूँ?',
  ),
  ask(
    'car-sick/Tirzah',
    'bengali',
    'kal bhor e Tirzah ke niye pahar e jacchi, rasta khub ankabanka, pray pach ghonta lagbe. or jonno alada kore kichu bebostha korte hobe ki?',
  ),
  ask(
    'instrument/Mitul',
    'bengali',
    'রবিবার পাড়ার অনুষ্ঠানে গানের সঙ্গে সঙ্গত করার লোক পাচ্ছি না, শুধু হারমোনিয়াম জোগাড় হয়েছে। Mitul কী বাজায় যেন, ওকে একবার বলে দেখব?',
  ),
  respell(
    'everyday/washing-machine',
    'english',
    'garantee',
    'guarantee',
    'The drum makes a horrible grinding noise on every spin and the man at the shop wants four thousand just to open it. Is the garantee still running?',
  ),
  respell(
    'everyday/neighbour',
    'english',
    'neighbor',
    'neighbour',
    'A courier left somebody elses parcel with me by mistake and nobody answers the bell. Before I write a note, what was our neighbor called again?',
  ),
  respell(
    'everyday/plumber',
    'bengali',
    'mistry',
    'mistri',
    'sink er niche theke jol chuiye porche, balti diye rekhechi kintu raat porjonto bhore jabe. kon mistry ke phone kori bolo to, ekhoni dorkar',
  ),
  reword(
    'everyday/swimming',
    'english',
    'The resort has snorkelling, kayaks and a banana boat ride on the second day, all for one price. The others said yes already, should I join or sit out?',
  ),
  reword(
    'everyday/chilli',
    'hindi',
    'team ke saath Andhra thali khane ja rahe hain, sab log wahan ki lal chutney aur achaar ki tareef kar rahe hain. mere liye theek rahega ya kuch aur mangwa loon?',
  ),
];

export const HELD_OUT_LONG_QUESTIONS: Question[] = [
  ask(
    'flight/Ashwen',
    'english',
    "The cab driver wants to know when to be at the airport and whether to wait outside or in the car park. What time does Ashwen's flight land?",
  ),
  ask(
    'interview/Bodhi',
    'english',
    "want to drop off a good luck card and some sweets before Bodhi's interview, but this whole week is packed with audits. how many days do i still have",
  ),
  ask(
    'everyday/ladder',
    'english',
    'Two bulbs blew in the stairwell last night and the ceiling is far too high for a chair. Somebody borrowed the ladder I think, whose door do I knock on?',
  ),
  ask(
    'everyday/tent',
    'english',
    'camping with the kids next weekend. packed so far: stove, sleeping mats, mosquito spray, plates, rope. still missing the tent, who do i have to ring for it',
  ),
  ask(
    'craft/Maelis',
    'english',
    'My niece graduates soon and loves handmade earrings but never wears anything gold. Would something from Maelis suit, what sort of jewellery is it exactly?',
  ),
  ask(
    'adapter/Yovzik projector',
    'english',
    'Showing the match on the terrace on Sunday, speakers sorted, bedsheet for a screen, snacks ordered. Can the Yovzik projector plug straight into a new laptop or is something missing?',
  ),
  ask(
    'luggage/Vemzoq station',
    'hindi',
    'ट्रेन रात ग्यारह बजे की है और होटल सुबह ही खाली करना पड़ेगा। तीन बड़े बैग लेकर शहर कैसे घूमेंगे, Vemzoq station पर कहीं रख सकते हैं क्या?',
  ),
  ask(
    'surprises/Sarvani',
    'hindi',
    'Sarvani ka promotion hua hai, office wale chupke se cake aur balloons lekar ghar pahunchna chahte hain. surprise theek rahega ya pehle se bata dein?',
  ),
  ask(
    'bargaining/Kelvozu Bazaar',
    'bengali',
    'বিয়ের কেনাকাটা করতে কাল Kelvozu Bazaar যাচ্ছি, শাড়ি, চাদর আর পিতলের বাসন মিলিয়ে লম্বা লিস্ট। দোকানদারের সাথে দাম নিয়ে কথা বলে লাভ হবে?',
  ),
  ask(
    'snoring/Tobren',
    'bengali',
    'pahare ekta ghor e tinjon thakbo, Tobren o jacche, ar amar ghum khub patla. alada room nebo naki eksathe cholbe, tomar ki mone hoy?',
  ),
  respell(
    'everyday/electrician',
    'english',
    'electritian',
    'electrician',
    'Half the sockets in the back bedroom are dead, the breaker looks fine and there is a faint burning smell. Which electritian fixed things for us before?',
  ),
  respell(
    'everyday/birth-certificate',
    'english',
    'certifcate',
    'certificate',
    'Filling in the pension form now and it asks for proof of age, two photos, a signature and a cancelled cheque. Where on earth is that certifcate lying?',
  ),
  respell(
    'everyday/letters',
    'bengali',
    'chitthi',
    'chithi',
    'pishi ashche shonibar, purono hater lekha dekhte chay, album ta to peyechi, kintu chitthi gulo khuje pacchi na. kothay tule rekhechilam bolo to',
  ),
  reword(
    'everyday/smoking',
    'english',
    'The insurance nurse comes round at noon with a long questionnaire and a blood pressure kit. If they ask when my last cigarette was, what do I say?',
  ),
  reword(
    'everyday/weight',
    'hindi',
    'जिम वाले फ़ॉर्म में उम्र, लंबाई और पता भर दिया है, पर वहाँ की मशीन ख़राब पड़ी है। पिछली बार मेरा वज़न कितना निकला था, याद है क्या?',
  ),
];
