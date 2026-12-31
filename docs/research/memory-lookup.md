# How well the memory lookup finds what was saved

For each message of the owner the lookup picks the memories that go to the assistant with it: at most 8, and none
when nothing matches. A memory is one saved fact. It has subjects, which say what it is about, such as a person's
name or "money". The lookup compares the words of the message with those of the memories and their subjects, and
the meaning of both: a small language model gives a closeness, at most 1. While that model gives no answer the
words decide alone ("by words alone").

This file says how often that works. Everything is measured on an invented year of 10,000 saves, with questions
whose answer is one known memory, and with messages that need none. An answer is found when its memory is among
the notes, and a message is quiet when it gets no note.

- **The tuning part** is the questions and messages by which the rule and its limits were chosen.
- **The held-out part** is others, asked after the limits were set. It chose no limit. Once its results have led
  to a change it becomes tuning material, and new questions take its place.
- **Short** questions and messages have up to 8 words that carry a meaning, and **long** ones 12 to 24. The
  messages about subjects are of any length.

The rule for what matches, with its limits, is described in "The rule of the lookup". The rules before it, and what
each one reached, stand in "Every asking of a held-out part".

Not reached: 45 of 50 short held-out questions get their answer. Measured: 21. The causes of all misses, long ones included, are no candidate (15), word rule (13), crowded out (1), meaning alone (8), index (1), token estimate (1); the list under "The likely causes" says what each one means.

Options for the answers and the notes: accept it, since the agent can still search by itself; change a rule of the lookup and measure again with new held-out questions; or try a larger meaning model. Nothing was tuned on the held-out part.

Not reached: every lookup within 200 ms. Measured: 353 ms at worst, 159 ms in the middle. Cause: the model reads the message first, then the query compares its words with those of all memories, and other work on the machine slows both.

Options for the time: accept it, since the notes wait up to 5 seconds for a lookup; compare fewer words of a long message; or use a faster machine.

## The measurement

Not reached: every question about a changed fact gets the new memory. Measured on the tuning part, since no held-out question asks about one: 25 of 26. The others got neither the new nor the replaced memory.

- Measured on 2026-12-30 on Intel(R) Celeron(R) N5105 @ 2.00GHz, 4 cores, 8 GB of memory.
- Data: the made-up year of seed 1 with 10,000 saves and 180 added facts, loaded by bulk, and the questions beside them. All of it is invented.
- Model: the real one, `cidcodes/indic-e5-small` quantised, revision `ffd733c5a6bf7176ac423d683da51a1fae3462a8`, in its own process on Node 24.22.2. "By words alone" is the same lookup while the model gives no answer.
- Database: Postgres 16.16 (Debian 16.16-1.pgdg13+1) with pgvector 1.0.0. The server's own has pgvector 0.6.0.
- Repeat: `TEST_DATABASE_URL=<development database> GENGAR_MEANING_MODEL_DIRECTORY=<files of the model> node server/src/memory-year/measure.ts --in-use` asks the tuning part with the limits in use, and writes this file from "The measurement" down to "The rule of the lookup". Without `--in-use` it chooses the limits first, and writes `server/src/memory-match-limits.ts` as well. It refuses both while a held-out result stands between those two headings. `--held-out` asks the held-out part, once for the limits in use.

## How the numbers are chosen

Only the 255 questions, the 140 other messages and the 151 messages about subjects for tuning are used. Every combination of these is tried:

- `wordLikeness`: 0.6
- `rareWordWeight`: 0.1, 0.15, 0.2
- `matchScore`: 0.75, 0.8, 0.85, 0.9
- `weightForEachWord`: 0.35, 0.4, 0.45
- `enoughWordWeight`: 1.7
- `subjectMatchScore`: 0.55, 0.6, 0.65
- `subjectRarity`: 0.3
- `meaningAlone`: 0.45, 0.5, 0.55, 0.6
- `meaningGap`: 0.05, 0.08, 0.11
- `strengthWeight`: 0.01, 0.03, 0.1

`wordLikeness` is not chosen on the tuning part, which has too few respelled words for that. At 0.6 "khaana" is like "khana" (0.625), and "baba" is not like "babar" (0.571). A `strengthWeight` of 0 is not tried: equal matches would then come in the order they were saved, which flatters the year. `enoughWordWeight` and `subjectRarity` are set by hand, for the reasons in "The rule of the lookup".

The score is the mean of ten shares: questions whose answer is among the notes and other messages that get no note, each for short and for long ones, all four again over collections of 5, 9, 12, 20, 50 memories, and, over the year and collections of 50, 200, 1,000, 2,000 memories, the messages with an ordinary word that is a subject and no note, and the names found. In each of these collections every such word and name is a subject of at least two memories. A combination is left out when at one of the five sizes it finds fewer names than the first rule, or keeps fewer than 9 in 10 of the messages quiet that the first rule kept quiet. Among equal scores the combination wins whose neighbours, one step away in one number, score best on average, then the one that gave fewer notes to the questions, then the first.

Chosen: `wordLikeness` 0.6, `rareWordWeight` 0.2, `matchScore` 0.9, `weightForEachWord` 0.4, `enoughWordWeight` 1.7, `subjectMatchScore` 0.6, `subjectRarity` 0.3, `meaningAlone` 0.55, `meaningGap` 0.11, `strengthWeight` 0.03.

At an end of its list, so a better number may lie beyond it: `rareWordWeight` 0.2, `matchScore` 0.9, `meaningGap` 0.11.

## The tuning part

Messages of up to 8 content words, over the year with the added facts:

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 145 of 210 | 79 of 210 |
| about: a name, changed fact of the year | 23 of 24 | 11 of 24 |
| about: a name, eleven months old fact of the year | 13 of 16 | 5 of 16 |
| about: a name, the rest of the year | 38 of 40 | 19 of 40 |
| about: a name, added fact | 52 of 65 | 32 of 65 |
| about: everyday, added fact | 19 of 65 | 12 of 65 |
| form: as written | 119 of 134 | 69 of 134 |
| form: respelled | 23 of 49 | 10 of 49 |
| form: no shared word | 3 of 27 | 0 of 27 |
| language: english | 75 of 107 | 38 of 107 |
| language: hindi | 38 of 54 | 19 of 54 |
| language: bengali | 32 of 49 | 22 of 49 |
| other messages without a note | 78 of 80 | 78 of 80 |

- With the model a question got 0 to 8 notes, 8 in the middle.
- Answers that words alone give and the lookup with the model does not: 3.

Messages of 12 to 24 content words, over the year with the added facts:

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 23 of 45 | 21 of 45 |
| about: a name, changed fact of the year | 2 of 2 | 2 of 2 |
| about: a name, the rest of the year | 1 of 2 | 1 of 2 |
| about: a name, added fact | 16 of 20 | 15 of 20 |
| about: everyday, added fact | 4 of 21 | 3 of 21 |
| form: as written | 21 of 30 | 21 of 30 |
| form: respelled | 2 of 9 | 0 of 9 |
| form: no shared word | 0 of 6 | 0 of 6 |
| language: english | 14 of 26 | 12 of 26 |
| language: hindi | 4 of 9 | 4 of 9 |
| language: bengali | 5 of 10 | 5 of 10 |
| other messages without a note | 58 of 60 | 57 of 60 |

- With the model a question got 0 to 8 notes, 4 in the middle.
- Answers that words alone give and the lookup with the model does not: 0.

Among small collections, each drawn by seed around the answer of its question:

| Memories | Messages | Answers, with the model | Answers, by words alone | Quiet messages, with the model | Quiet messages, by words alone |
|---|---|---|---|---|---|
| 5 | short | 168 of 210 | 155 of 210 | 210 of 210 | 209 of 210 |
| 9 | short | 168 of 210 | 155 of 210 | 209 of 210 | 208 of 210 |
| 12 | short | 168 of 210 | 155 of 210 | 209 of 210 | 208 of 210 |
| 20 | short | 168 of 210 | 155 of 210 | 207 of 210 | 206 of 210 |
| 50 | short | 168 of 210 | 155 of 210 | 207 of 210 | 207 of 210 |
| 5 | long | 28 of 45 | 27 of 45 | 45 of 45 | 43 of 45 |
| 9 | long | 28 of 45 | 27 of 45 | 45 of 45 | 43 of 45 |
| 12 | long | 28 of 45 | 27 of 45 | 44 of 45 | 43 of 45 |
| 20 | long | 28 of 45 | 27 of 45 | 45 of 45 | 43 of 45 |
| 50 | long | 27 of 45 | 27 of 45 | 44 of 45 | 43 of 45 |

The 133 messages that hold an ordinary word which is also a subject, such as "time", and need no memory, and the 18 that name a person or a place. A name is found when a memory with it as a subject is among the notes. The first rule is the one of commit 3fd253b, before rare words counted. Its two columns were counted once, on 2026-12-29, and a run does not count them again:

| Memories | Quiet, with the model | Quiet, the first rule with the model | Quiet, by words alone | Names found, with the model | Names found, the first rule with the model | Names found, by words alone |
|---|---|---|---|---|---|---|
| 50 | 129 | 47 | 0 | 18 | 15 | 18 |
| 200 | 113 | 46 | 0 | 18 | 15 | 18 |
| 1,000 | 119 | 44 | 22 | 18 | 17 | 18 |
| 2,000 | 112 | 44 | 22 | 18 | 17 | 18 |
| the year | 113 | 39 | 64 | 18 | 18 | 18 |

The score, with the model: 0.8426.

## The held-out part

Asked on 2026-12-30 with the limits above, already committed. Load average when it began: 4.0, this run included.

Held-out part asked with `wordLikeness` 0.6, `rareWordWeight` 0.2, `matchScore` 0.9, `weightForEachWord` 0.4, `enoughWordWeight` 1.7, `subjectMatchScore` 0.6, `subjectRarity` 0.3, `meaningAlone` 0.55, `meaningGap` 0.11, `strengthWeight` 0.03.

Messages of up to 8 content words, over the year with the added facts:

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 21 of 50 | 14 of 50 |
| about: a name, added fact | 19 of 25 | 14 of 25 |
| about: everyday, added fact | 2 of 25 | 0 of 25 |
| form: as written | 13 of 21 | 11 of 21 |
| form: respelled | 7 of 19 | 3 of 19 |
| form: no shared word | 1 of 10 | 0 of 10 |
| language: english | 9 of 22 | 7 of 22 |
| language: hindi | 7 of 15 | 5 of 15 |
| language: bengali | 5 of 13 | 2 of 13 |
| other messages without a note | 20 of 20 | 20 of 20 |

- With the model a question got 0 to 8 notes, 2 in the middle.
- Answers that words alone give and the lookup with the model does not: 0.

Messages of 12 to 24 content words, over the year with the added facts:

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 5 of 15 | 5 of 15 |
| about: a name, added fact | 5 of 8 | 5 of 8 |
| about: everyday, added fact | 0 of 7 | 0 of 7 |
| form: as written | 5 of 10 | 5 of 10 |
| form: respelled | 0 of 3 | 0 of 3 |
| form: no shared word | 0 of 2 | 0 of 2 |
| language: english | 4 of 9 | 4 of 9 |
| language: hindi | 1 of 3 | 1 of 3 |
| language: bengali | 0 of 3 | 0 of 3 |
| other messages without a note | 20 of 20 | 20 of 20 |

- With the model a question got 0 to 8 notes, 2 in the middle.
- Answers that words alone give and the lookup with the model does not: 0.

Messages that hold an ordinary word which is also a subject, and need no memory: 38 of 41 get no note with the model, and 24 of 41 by words alone. With the model these got notes:

- "Write a scene for a school play where lost things come alive inside a railway cupboard: a left glove, three umbrellas, somebody's false teeth and a trumpet argue about whose owner will return first." got 5
- "when do babies start to talk?" got 1
- "pep talk mane ta ki, bangla te bolo" got 7

- No replaced memory was given for any message.

| Missed question | Language | About | Form | Closeness | Place by closeness | Shared words | Notes given | Found by words alone |
|---|---|---|---|---|---|---|---|---|
| Harluk ki davat kahan rakhi hai | hindi | a name, added fact | respelled | 0.564 | 59 | not compared | 8 | no |
| Junaro kader naach er class ney | bengali | a name, added fact | respelled | 0.461 | 110 | not compared | 7 | no |
| Wizvum ke ki ki daan kora jay? | bengali | a name, added fact | respelled | 0.301 | 2300 | 1 | 0 | no |
| Parvik को रोपवे पर ले जाऊँ क्या? | hindi | a name, added fact | as written | 0.500 | 175 | not compared | 8 | no |
| Vemzoq station पर सामान कहाँ छोड़ सकते हैं? | hindi | a name, added fact | as written | 0.697 | 18 | 2 | 8 | no |
| Tobren এর সাথে এক ঘরে শুলে ঘুম হবে তো? | bengali | a name, added fact | as written | 0.407 | 97 | 1 | 8 | no |
| where is the ladder | english | everyday, added fact | as written | 0.535 | 1 | 1 | 0 | no |
| Where are our suitcases? | english | everyday, added fact | as written | 0.623 | 1 | 1 | 0 | no |
| who is my lawyer again? | english | everyday, added fact | as written | 0.582 | 1 | 1 | 0 | no |
| When did we buy the mattress? | english | everyday, added fact | as written | 0.603 | 1 | 1 | 0 | no |
| which refills fit the vaccum | english | everyday, added fact | respelled | 0.420 | 35 | 0 | 0 | no |
| they want my certficate for the school form, where is it? | english | everyday, added fact | respelled | 0.552 | 1 | 1 | 0 | no |
| till when does the subscribtion run? | english | everyday, added fact | respelled | 0.567 | 1 | 1 | 0 | no |
| which electrican did we call last time | english | everyday, added fact | respelled | 0.475 | 24 | not compared | 8 | no |
| pahad jaana hai kal, jute kahan rakhe the maine? | hindi | everyday, added fact | respelled | 0.356 | 622 | not compared | 0 | no |
| painter aaya hai, diwar kis rang ki karni thi | hindi | everyday, added fact | respelled | 0.634 | 2 | 0 | 0 | no |
| machhar bhagane ke liye kya na jalaun? | hindi | everyday, added fact | respelled | 0.288 | 1256 | not compared | 0 | no |
| purono chiti gulo kothay rekhechi? | bengali | everyday, added fact | respelled | 0.318 | 7 | 0 | 0 | no |
| bristi porle ki khete iccha kore amar | bengali | everyday, added fact | respelled | 0.391 | 64 | not compared | 0 | no |
| istri kothay? | bengali | everyday, added fact | as written | 0.450 | 1 | not compared | 0 | no |
| checking in for the plane now, window or not? | english | everyday, added fact | no shared word | 0.404 | 1419 | not compared | 0 | no |
| cut my finger, where are the plasters | english | everyday, added fact | no shared word | 0.489 | 196 | not compared | 0 | no |
| My nephew has itchy red spots, can I catch it from him? | english | everyday, added fact | no shared word | 0.446 | 17 | 0 | 0 | no |
| how long since my last cigarette? | english | everyday, added fact | no shared word | 0.557 | 2 | 0 | 0 | no |
| what's my mother tongue | english | everyday, added fact | no shared word | 0.547 | 4 | 0 | 0 | no |
| सुबह मैं घर से कितने बजे निकलता हूँ? | hindi | everyday, added fact | no shared word | 0.488 | 27 | not compared | 0 | no |
| mera weight kitna tha last time? | hindi | everyday, added fact | no shared word | 0.518 | 6 | 0 | 7 | no |
| chuti kobe nebo bhebechilam? | bengali | everyday, added fact | no shared word | 0.273 | 3859 | not compared | 0 | no |
| raat doshtar por oshudh kothay pabo | bengali | everyday, added fact | no shared word | 0.340 | 3264 | not compared | 0 | no |
| Two bulbs blew in the stairwell last night and the ceiling is far too high for a chair. Somebody borrowed the ladder I think, whose door do I knock on? | english | everyday, added fact | as written | 0.508 | 2 | 1 | 0 | no |
| camping with the kids next weekend. packed so far: stove, sleeping mats, mosquito spray, plates, rope. still missing the tent, who do i have to ring for it | english | everyday, added fact | as written | 0.446 | 125 | 1 | 0 | no |
| ट्रेन रात ग्यारह बजे की है और होटल सुबह ही खाली करना पड़ेगा। तीन बड़े बैग लेकर शहर कैसे घूमेंगे, Vemzoq station पर कहीं रख सकते हैं क्या? | hindi | a name, added fact | as written | 0.551 | 25 | not compared | 8 | no |
| বিয়ের কেনাকাটা করতে কাল Kelvozu Bazaar যাচ্ছি, শাড়ি, চাদর আর পিতলের বাসন মিলিয়ে লম্বা লিস্ট। দোকানদারের সাথে দাম নিয়ে কথা বলে লাভ হবে? | bengali | a name, added fact | as written | 0.523 | 40 | 2 | 7 | no |
| pahare ekta ghor e tinjon thakbo, Tobren o jacche, ar amar ghum khub patla. alada room nebo naki eksathe cholbe, tomar ki mone hoy? | bengali | a name, added fact | as written | 0.400 | 46 | not compared | 8 | no |
| Half the sockets in the back bedroom are dead, the breaker looks fine and there is a faint burning smell. Which electritian fixed things for us before? | english | everyday, added fact | respelled | 0.425 | 145 | 1 | 0 | no |
| Filling in the pension form now and it asks for proof of age, two photos, a signature and a cancelled cheque. Where on earth is that certifcate lying? | english | everyday, added fact | respelled | 0.541 | 1 | 1 | 0 | no |
| pishi ashche shonibar, purono hater lekha dekhte chay, album ta to peyechi, kintu chitthi gulo khuje pacchi na. kothay tule rekhechilam bolo to | bengali | everyday, added fact | respelled | 0.323 | 94 | 1 | 0 | no |
| The insurance nurse comes round at noon with a long questionnaire and a blood pressure kit. If they ask when my last cigarette was, what do I say? | english | everyday, added fact | no shared word | 0.500 | 7 | 0 | 0 | no |
| जिम वाले फ़ॉर्म में उम्र, लंबाई और पता भर दिया है, पर वहाँ की मशीन ख़राब पड़ी है। पिछली बार मेरा वज़न कितना निकला था, याद है क्या? | hindi | everyday, added fact | no shared word | 0.453 | 78 | not compared | 0 | no |

The likely causes:

- 3 × hindi, respelled, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 2 × bengali, respelled, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 2 × bengali, respelled, word rule: the shared words, with its meaning, are not enough
- 2 × hindi, as written, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 1 × hindi, as written, crowded out: it matches, and 8 others came first
- 1 × bengali, as written, word rule: the shared words, with its meaning, are not enough
- 6 × english, as written, word rule: the shared words, with its meaning, are not enough
- 1 × english, respelled, meaning alone: shares no word, and is not close enough or does not stand out
- 4 × english, respelled, word rule: the shared words, with its meaning, are not enough
- 1 × english, respelled, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 1 × hindi, respelled, meaning alone: shares no word, and is not close enough or does not stand out
- 1 × bengali, respelled, meaning alone: shares no word, and is not close enough or does not stand out
- 1 × bengali, as written, index: the nearest of all, but the vector index did not return it, nor is it among the best by words
- 2 × english, no shared word, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 4 × english, no shared word, meaning alone: shares no word, and is not close enough or does not stand out
- 2 × hindi, no shared word, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 1 × hindi, no shared word, meaning alone: shares no word, and is not close enough or does not stand out
- 2 × bengali, no shared word, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 1 × bengali, as written, token estimate: it matches, and fewer than 8 notes were given
- 1 × bengali, as written, no candidate: not among the 20 nearest by either vector, nor among the best by words

## Time and memory

- A lookup with the process running, its answer included: 159 ms in the middle, 353 ms at worst, over 146 messages. Target: 200 ms.
- The first lookup after the process has ended: 1,778 ms at worst over 3 starts, 0 of them without an answer of the model. The wait is 3,500 ms.
- Loading the year took 19 s, with a file that keeps vectors between runs. The table with its indexes takes 77 MB.
- The process of the meaning model took at most 334 MiB of memory.

## The rule of the lookup

This part and the ones below are written by hand, and a run of the command keeps them. The limits of the
rule are `wordLikeness` 0.6, `rareWordWeight` 0.2, `matchScore` 0.9, `weightForEachWord` 0.4,
`enoughWordWeight` 1.7, `subjectMatchScore` 0.6, `subjectRarity` 0.3, `meaningAlone` 0.55, `meaningGap` 0.11
and `strengthWeight` 0.03.

A message without a content word is not looked up, and one with a single content word only when it has three words
or more: "Where are the scissors?" is, and "thanks!" is not. Of a long one the 24 words that say most are
compared. A word is shared when `strict_word_similarity` finds one in the text, the subjects or the search
words that is at least 0.6 like it. The candidates are the 20 current memories nearest to the message by the
vector of their text, the 20 nearest by the vector of their search words, the 20 with the most weight by
shared words, and the 20 with the rarest shared subject.

- **Words that are like each other count once.** "friend" and "friends", or two spellings that are like the
  same stored word, are one word, with the best of their likenesses. That holds for the number of shared
  words, for their weight and for the number of words looked up.
- **Weight of the words.** The rarity of a word is ln(1 + memories / holders) / ln(1 + memories), counted
  over all current memories inside the lookup: 1 when one memory holds it, close to 0 when all of many do.
  The weight of a memory is the sum, over the words it shares, of the rarity times the likeness. A word that
  memories write as two, such as "water melon" for "watermelon", has no entry in the index. Its holders are
  counted among the candidates only, at most 80, so in a large collection it still looks rarer than it is.
- **Match by words.** Two shared words match when their weight reaches 0.4 for each word looked up, or 1.7,
  whichever is less. So a question of three words needs 1.2, and a pasted text of 20 needs 1.7. This holds
  whether the model answers or not.
- **Match by subject, with a closeness.** A shared subject alone does not match, however rare it is. The
  closeness in meaning plus 0.2 times the weight of the shared words, the word of the subject among them, must
  reach 0.6. No list says which subjects are ordinary words, since the agent chooses subjects freely.
- **Match by subject, without a closeness.** While the model gives no answer a shared subject matches when its
  rarity reaches 0.3. So does the subject of a memory that has no vector, while the model answers, since closeness
  cannot decide for it: a fact saved while the model was down is then still found by its name. An ordinary word
  such as "time" can reach 0.3 as a name does, the more so in a small collection.
- **Match by words and meaning.** A memory that shares a word, but no subject, and does not match by its
  words, matches when its closeness in meaning plus 0.2 times its weight reaches 0.9. Without a
  vector it does not match.
- **Match by meaning.** A memory matches when its closeness reaches 0.55 and stands 0.11 above the tenth closest
  candidate, whether it shares a word or not. With fewer than ten candidates there is no crowd, so the 0.55 alone
  keeps a small collection quiet.
- **Order.** The matches come by closeness plus 0.2 times the weight plus 0.03 times the strength. A memory
  without a vector takes the closeness of the tenth closest candidate, or of the last one when there are
  fewer, so that all stand on one scale. While the model gives no answer they come by the weight itself plus
  0.03 times the strength. At most 8 memories and 600 tokens are given.

Two limits are set by hand and not by the score:

- `enoughWordWeight` 1.7. Without it an aside in a long message, such as "I am allergic to walnuts" in a request
  for a menu, would be lost, however rare its two words are. Two words of the same spelling reach 1.7 when at most
  3 of 10,000 memories hold each. Two that are only like the stored ones do not.
- `subjectRarity` 0.3, which counts only for a memory without a closeness. At 0.3 a name may stand in 670 of 10,000
  memories, or in 22 of 50. The price is that words alone give notes to most messages with a word such as "time":
  the table of the five sizes in "The tuning part" counts them.

`wordLikeness` 0.6 is fixed as well, for the reason in "How the numbers are chosen". The others are chosen by the
score. Three of them stand at an end of their list, so other lists could bring a little more.

## Every asking of a held-out part

There were three held-out parts. After an asking, the part became tuning material and new questions took its place.
No limit was chosen by a result here, but each rule was built with the results before it known. All are over the
year with the added facts, with the model. The parts differ, so compare rows of one part only.

| Part | Model and rule | Short answers | Long answers | Short messages quiet | Long messages quiet | Messages with an ordinary subject word quiet |
|---|---|---|---|---|---|---|
| first | `multilingual-e5-small`, two shared words or a subject always match | 27 of 50 | not asked | 16 of 20 | not asked | not asked |
| first | the same model, two shared words by their weight, a rare subject alone | 26 of 50 | 10 of 15 | 20 of 20 | 19 of 20 | not asked |
| first | the same model, a subject only with closeness | 21 of 50 | 8 of 15 | 20 of 20 | 19 of 20 | 33 of 41 |
| second | the same model and rule | 15 of 50 | 3 of 15 | 19 of 20 | 20 of 20 | 34 of 41 |
| second | `indic-e5-small`, the same rule with limits of its own | 21 of 50 | 5 of 15 | 19 of 20 | 20 of 20 | 36 of 41 |
| third | `indic-e5-small`, the rule in use | 21 of 50 | 5 of 15 | 20 of 20 | 20 of 20 | 38 of 41 |

By words alone the second part has 12 short and 5 long answers, and the third part 14 and 5.

**What the askings show**

- **The model for Indian languages finds more:** 21 answers against 15 on the same questions of the second part,
  20 of 25 by a name against 15, and 1 of 25 about everyday facts against none.
- **Names are found, everyday facts are not:** in the third part 19 of 25 against 2 of 25. An everyday question
  such as "Where are our suitcases?" shares one ordinary word with its fact and is only a little closer to it than
  to others.
- **The answer is often near all the same.** For 12 of the 29 short questions that miss it, and 3 of the 10 long
  ones, it is among the 8 memories closest in meaning. The agent can find such a memory when it searches by itself.
- **The limits keep the lookup quiet.** They could let more in, and more messages that need nothing would get notes.

## Two choices behind the rule

- **A shared subject alone does not match while the model answers.** It gave "what time is it in Tokyo?" about 8
  memories with the subject "time". Closeness and the weight of the words together kept the most of these messages
  quiet without losing names. The closeness alone, and the weight alone, did worse. This was measured with
  `multilingual-e5-small`, and it cost answers: 71 of 110 short tuning questions against 83.
- **Words count by their rarity.** The first rule asked for the same closeness for any shared word, and found 55 of
  110 where words alone found 50, losing 18 answers that words alone gave. `measure.ts` compares its
  quiet messages and names with this rule still, and refuses limits that do worse.

## What did not find more

Measured on 2026-12-31 on tuning messages alone, over the year, with the candidates that the lookup in use compares. No
held-out question was asked. The rule in use answers 145 of the 210 short tuning questions.

- **More weight for a rare shared word:** the best of 140 settings answers 146 of 210.
- **No limits at all:** the answer is among the candidates for 183 of 210, and among the best 8 for 161, which is
  77 %. So no choice of limits reaches 45 of 50.
- **A second model that reads the message and each candidate together** and orders them:
  `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1` quantised (119 MB), revision `1427fd652930e4ba29e8149678df786c240d8825`.
  Asked for 80 of the short questions and 40 short ordinary messages, with the limit set on those same messages:

| Order | Answers | Ordinary messages quiet |
|---|---|---|
| The rule in use | 60 of 80 | 40 of 40 |
| The second model alone | 37 of 80 | 39 of 40 |
| Closeness, word weight and the second model, at the best of three weights | 59 of 80 | 39 of 40 |

  It also took 2.2 s for a message in the middle and 3.9 s at worst, with two such processes side by side, and 0.5 GB of
  memory. A larger one, `gte-multilingual-reranker-base` (341 MB quantised), does not load in the library in use, and
  with more than twice the size it would take longer still. It was not measured.

What is left is work at the time of saving, where a few seconds do not matter: a memory could keep the questions it
answers, in the languages of the owner, beside its search words. That was not measured.

## How long a lookup takes

"Time and memory" above has the times of the last asking, taken beside other work. The 200 ms hold for short
messages on a quiet machine and not for long ones. Measured on 2026-12-29 with `multilingual-e5-small`, at a load of
1.6 to 2.8, over the 185 messages the tuning part had then, model included: short messages took 124 ms in the
middle and 157 ms at worst, long ones 195 ms and 274 ms. The query is the same now, and the model in use takes as
long for a question. The model takes about 60 ms of a long message in the middle and up to 113 ms, and
the comparison of its words with those of all memories most of the rest.

Once, at a load of 9.9 and right after a pause, the query passed its limit of 1.5 s, and a message would then have
got no note.

## What the vector indexes miss

Measured on 2026-12-28 with `multilingual-e5-small`, without the added facts, by a script that is not
kept. The lookup asks the same two indexes in the same way now. Everything ran against the development container, which is limited to 512 MB of
memory, with `iterative_scan` off and pgvector 1.0.0; 0.6.0 was not measured. The indexes were built three
times, as migration `0014` builds them, over the 9,230 current memories. Each lookup ran through the
settings and the query of `memory-search.ts`, and the value of `hnsw.ef_search` was read back inside its
transaction. A miss is a text whose nearest memory, by a comparison with every one of them, is not found.
The texts are the 80 answers of the year, asked as questions, and the 30 questions of the year that were
for tuning then. A range is over the three builds.

| `hnsw.ef_search` | Texts | Index on the texts alone | Index on the search words alone | Both together | The whole lookup, words included |
|---|---|---|---|---|---|
| 40, the default | 80 answers | 35 to 39 | 11 to 18 | 18 to 21 | 0 |
| 40, the default | 30 questions | 7 | 8 to 12 | 5 to 7 | 1 to 2 |
| 1,000, as the lookup sets it | 80 answers | 19 to 22 | 0 | 9 to 10 | 0 |
| 1,000, as the lookup sets it | 30 questions | 0 | 0 | 0 | 0 |

So the indexes stay in use. In this measurement the lookup lost no nearest memory. That does not hold for every
question: each held-out part had one whose nearest memory the index did not return. The index on the texts does miss
memories even at 1,000, the most it can be set to, and the words of the message make up for it. A message that
shares no word with its answer has only the vectors.

The other way is one pass that compares every current memory. It misses nothing and needs no index, but
takes longer. Times of the lookup of then without the model, for 120 texts on their second round, with a load
average of 0.9 to 1.1 and no other meaning process on the machine:

| Saves | With the indexes | Comparing every memory |
|---|---|---|
| 10,000 | 86 ms in the middle, 104 ms at worst | 125 ms, 153 ms |
| 40,000 | 257 ms, 460 ms | 436 ms, 502 ms |

The 40,000 are the year four times, with the vectors of the copies moved a little (0.98 close to the
original). There neither way holds the 200 ms, and one lookup of the first round with the indexes passed
the limit of 1.5 s and gave nothing. At 10,000 saves a year this comes in the years after the first.
