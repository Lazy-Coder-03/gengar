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
- **The held-out part** is others, asked once for each rule after its limits were set. It
  chose no limit; what was built after an asking knew its result.
- **Short** questions and messages have up to 8 words that carry a meaning, and **long** ones 12 to 24. The
  messages about subjects are of any length.

Four rules for what matches were built, one after the other:

- **The first rule** came before rare words counted for more. Its limits stand in "The rules beside each other".
- **The second rule** and **the third rule** were measured and replaced before they reached the main branch. Their
  limits stand in "Every result of the held-out part".
- **The rule in use** is described with its limits in "The rule of the lookup".

Not reached: 45 of 50 short held-out questions get their answer. Measured: 21. The causes of all misses, long ones included, are no candidate (15), crowded out (2), word rule (13), meaning alone (6); the list under "The likely causes" says what each one means.

Not reached: 40 of 40 other messages, short and long, get no note. Measured: 39. Cause: a memory shares words with the message, or is close to it in meaning, above the limits:

- "Write a limerick about a dentist who is terrified of teeth, keeps fainting in the clinic and finally opens a flower shop instead." got 1

Options for the answers and the notes: accept it, since the agent can still search by itself; change a rule of the lookup and measure again with new held-out questions; or try a larger meaning model. Nothing was tuned on the held-out part.

Not reached: every lookup within 200 ms. Measured: 301 ms at worst, 138 ms in the middle. Cause: the model reads the message first, then the query compares its words with those of all memories, and other work on the machine slows both.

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

## The rule of the lookup

This part and the ones below are written by hand, and a run of the command keeps them. The limits of the
rule are `wordLikeness` 0.6, `rareWordWeight` 0.03, `matchScore` 0.93, `weightForEachWord` 0.4,
`enoughWordWeight` 1.7, `subjectMatchScore` 0.87, `subjectRarity` 0.3, `meaningAlone` 0.88, `meaningGap` 0.03
and `strengthWeight` 0.01.

A message with fewer than two content words is not looked up. Of a long one the 24 words that say most are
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
  closeness in meaning plus 0.03 times the weight of the shared words, the word of the subject among them, must
  reach 0.87. No list says which subjects are ordinary words, since the agent chooses subjects freely.
- **Match by subject, without a closeness.** While the model gives no answer a shared subject matches when its
  rarity reaches 0.3. So does the subject of a memory that has no vector, while the model answers, since closeness
  cannot decide for it: a fact saved while the model was down is then still found by its name. An ordinary word
  such as "time" can reach 0.3 as a name does, the more so in a small collection.
- **Match by words and meaning.** A memory that shares a word, but no subject, and does not match by its
  words, matches when its closeness in meaning plus 0.03 times its weight reaches 0.93. Without a
  vector it does not match.
- **Match by meaning.** A memory that shares no word matches when its closeness reaches 0.88 and stands 0.03
  above the tenth closest candidate. With fewer than ten candidates there is no crowd, so the 0.88 alone
  keeps a small collection quiet.
- **Order.** The matches come by closeness plus 0.03 times the weight plus 0.01 times the strength. A memory
  without a vector takes the closeness of the tenth closest candidate, or of the last one when there are
  fewer, so that all stand on one scale. While the model gives no answer they come by the weight itself plus
  0.01 times the strength. At most 8 memories and 600 tokens are given.

Two forms were tried on the tuning part for what two shared words must say, with the limits of the third rule:
a limit on their weight, and a limit on the weight for each word looked up. A single limit on the weight, high
enough to keep long messages quiet, turned short questions away, and with it words alone found 48 answers and
not 50. The weight for each word kept all 50.

Two limits are set by hand and not by the score:

- `enoughWordWeight` 1.7. Measured with the limits of the third rule, the tuning questions find as much
  without it, and it costs one quiet message of the 20 long ones. Without it an aside in a long message, such
  as "I am allergic to walnuts" in a request for a menu, would be lost, however rare its two words are. Two
  words of the same spelling reach 1.7 when at most 3 of 10,000 memories hold each. Two that are only like the
  stored ones do not.
- `subjectRarity` 0.3, which counts only for a memory without a closeness. The names of people, places and projects of
  the year stand in 29 to 69 of its memories, those of products in 9 to 19, and every value up to 0.5 found the same answers with the limits of the third rule. 0.5
  would keep one more long message quiet, but it turns a name away that more than 100 of 10,000 memories have,
  and the year has no such name to show the loss. At 0.3 a name may stand in 670 of 10,000, or in 22 of 50.
  The price is that words alone give notes to most messages with a word such as "time": the table of the five
  sizes counts none of 51 quiet among 50 memories and 16 among those of the year.

`wordLikeness` 0.6 is fixed as well, for the reason in "How the numbers are chosen". The others are chosen by the
score.

The numbers for the form "respelled" look better in the tuning part than the lookup is: only 5 of its 11 short
questions hang on the respelled word, against 18 of the 19 held out. The others share another word with
their answer. A `strengthWeight` of 0 is not tried because 16 questions of the year ask about its first 30
days, which come first when equal matches are in the order they were saved.

## The two forms of the subject rule

The third rule gave notes for a shared subject alone, so "what time is it in Tokyo?" brought about 8 memories
with the subject "time". While the model answers, a shared subject now needs something more. Two forms were tried
on the tuning part, with every other limit as in the rule in use:

- **Closeness in meaning.** Either the closeness alone reaches a limit, or the closeness plus 0.03 times the weight
  of the shared words, which is the sum that a memory with another shared word is measured by.
- **The weight that shared words need.** The weight reaches a limit for each word looked up, or 1.7. The word of the
  subject counts once, as every shared word does, or its rarity counts once more on top.

Measured on 2026-12-29 by a script that is not kept, over the memories that the lookup compared for each message.
The numbers for the chosen limit are the same as those of `measure.ts`. Each cell counts the five sizes in turn:
50, 200, 1,000 and 2,000 memories and the year. In the first rule a shared
word or subject needs a closeness of 0.85, `meaningAlone` 0.87, `meaningGap` 0.03, `strengthWeight` 0.02. It was asked
over the same loading.

| Form and limit | Messages with an ordinary word kept quiet, of 51 | Names found, of 18 | Score | As good as the first rule |
|---|---|---|---|---|
| the first rule | 47 / 46 / 44 / 44 / 39 | 15 / 15 / 17 / 17 / 18 |  |  |
| a rare subject alone matches, from 0.3 on: the third rule | 0 / 4 / 6 / 6 / 16 | 18 / 18 / 18 / 18 / 18 | 0.7833 | no |
| closeness 0.8 | 19 / 12 / 7 / 5 / 4 | 18 / 18 / 18 / 18 / 18 | 0.7851 | no |
| closeness 0.81 | 26 / 18 / 13 / 14 / 9 | 18 / 18 / 18 / 18 / 18 | 0.7964 | no |
| closeness 0.82 | 37 / 23 / 21 / 20 / 18 | 18 / 18 / 18 / 18 / 18 | 0.8097 | no |
| closeness 0.83 | 39 / 34 / 31 / 30 / 23 | 17 / 18 / 18 / 18 / 18 | 0.8258 | no |
| closeness 0.84 | 42 / 40 / 41 / 40 / 37 | 16 / 17 / 17 / 18 / 18 | 0.8361 | no |
| closeness 0.85 | 45 / 43 / 44 / 45 / 40 | 15 / 15 / 17 / 17 / 18 | 0.8112 | yes |
| closeness 0.86 | 47 / 44 / 46 / 46 / 45 | 13 / 12 / 14 / 15 / 18 | 0.7754 | no |
| closeness 0.87 | 48 / 46 / 48 / 49 / 46 | 10 / 8 / 11 / 13 / 18 | 0.7489 | no |
| closeness and weight 0.85 | 39 / 36 / 34 / 36 / 34 | 18 / 18 / 18 / 18 / 18 | 0.8407 | no |
| closeness and weight 0.86 | 41 / 39 / 41 / 41 / 37 | 16 / 18 / 17 / 18 / 18 | 0.8392 | no |
| closeness and weight 0.87 | 43 / 43 / 43 / 45 / 42 | 16 / 16 / 17 / 17 / 18 | 0.8350 | yes |
| closeness and weight 0.88 | 45 / 44 / 46 / 46 / 46 | 14 / 14 / 14 / 15 / 18 | 0.8075 | no |
| closeness and weight 0.89 | 47 / 45 / 48 / 49 / 48 | 12 / 10 / 11 / 13 / 18 | 0.7796 | no |
| closeness and weight 0.9 | 48 / 46 / 50 / 50 / 50 | 8 / 8 / 10 / 10 / 14 | 0.7402 | no |
| words, the subject among them 0.1 | 23 / 27 / 39 / 39 / 42 | 18 / 18 / 18 / 18 / 18 | 0.8166 | no |
| words, the subject among them 0.2 | 35 / 42 / 50 / 50 / 49 | 17 / 17 / 13 / 12 / 10 | 0.7716 | no |
| words, the subject among them 0.3 | 48 / 47 / 50 / 50 / 50 | 6 / 6 / 6 / 5 / 5 | 0.6993 | no |
| words, the subject among them 0.35 | 48 / 47 / 50 / 50 / 50 | 5 / 6 / 6 / 4 / 4 | 0.6828 | no |
| words, the subject among them 0.4 | 48 / 47 / 51 / 51 / 50 | 5 / 5 / 5 / 3 / 3 | 0.6735 | no |
| words, the subject among them 0.45 | 49 / 47 / 51 / 51 / 50 | 4 / 4 / 5 / 3 / 3 | 0.6715 | no |
| words, the subject as one more 0.2 | 17 / 19 / 32 / 37 / 42 | 18 / 18 / 18 / 18 / 18 | 0.8263 | no |
| words, the subject as one more 0.3 | 25 / 32 / 43 / 45 / 49 | 18 / 18 / 18 / 17 / 14 | 0.8226 | no |
| words, the subject as one more 0.4 | 32 / 38 / 47 / 48 / 49 | 17 / 18 / 13 / 12 / 8 | 0.7990 | no |
| words, the subject as one more 0.45 | 40 / 40 / 47 / 48 / 50 | 12 / 18 / 12 / 8 / 7 | 0.7860 | no |
| words, the subject as one more 0.6 | 45 / 43 / 48 / 49 / 50 | 6 / 18 / 7 / 6 / 4 | 0.7654 | no |

- **The closeness and the weight together were chosen, at 0.87.** It is the best score among those that find as many
  names as the first rule at each size and keep 9 in 10 of its quiet messages.
- The closeness alone passes at 0.85 only, with a lower score and one name less at 50 and at 200 memories.
- The weight of the words passes at no limit. With the subject among the words, 0.1 keeps too few messages quiet
  at every size but the year. 0.2 still does among 50 memories, and finds 13, 12 and 10 names at the three largest
  sizes, where the first rule finds 17, 17 and 18. With the subject as one more, 0.2 is too loud at every size but
  the year. 0.3 and 0.4 are too loud among 50 and 200 memories, and over the year they find 14 and 8 names.
- The chosen limit has little room: 0.86 is too loud among 50 and 200 memories, and 0.88 loses names.
- **It costs answers.** With the third rule 83 of the 110 short tuning questions got their answer, and 71 do now.
  The first rule found 55. Those that lost it had matched by
  their subject alone.

## Every result of the held-out part

The rules differ by their limits. None of these results chose a limit, and each rule after the first asking was
built with the results before it known. All are over the year with the added facts, with the model.

| Rule and its limits | Part | Asked before | Answers | Messages without a note |
|---|---|---|---|---|
| The second: `rareWordWeight` 0.08, `matchScore` 0.93, `meaningAlone` 0.88, `meaningGap` 0.03, `strengthWeight` 0.02 | short | never | 27 of 50 | 16 of 20 |
| The third: `rareWordWeight` 0.05, `matchScore` 0.97, `weightForEachWord` 0.4, `enoughWordWeight` 1.7, `subjectRarity` 0.3, `meaningAlone` 0.88, `meaningGap` 0.03, `strengthWeight` 0.02 | short | once | 26 of 50 | 20 of 20 |
| The third | long | never | 10 of 15 | 19 of 20 |
| The rule in use, with the limits under "The rule of the lookup" | short | twice | 21 of 50 | 20 of 20 |
| The rule in use | long | once | 8 of 15 | 19 of 20 |
| The rule in use | messages with an ordinary word that is a subject | never | none is asked for | 33 of 41 |

`wordLikeness` is 0.6 in all of them. The first rule was never asked these questions.

The rule in use was asked before one change: the rarity of the subject now decides for a memory without a
vector while the model answers. That cannot touch the result. Every current memory of the year has a vector,
all 9,310 of them counted on 2026-12-29, so no candidate lacks a closeness while the model answers. The tuning
part was asked again after the change, over a new loading, and every count is the same.

## The held-out questions with the rule in use

Asked on 2026-12-29 with the limits in use, already committed, over the year with the added facts. Load average when it began: 7.9, this run included.

Held-out part asked with `wordLikeness` 0.6, `rareWordWeight` 0.03, `matchScore` 0.93, `weightForEachWord` 0.4, `enoughWordWeight` 1.7, `subjectMatchScore` 0.87, `subjectRarity` 0.3, `meaningAlone` 0.88, `meaningGap` 0.03, `strengthWeight` 0.01.

Messages of up to 8 content words:

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 21 of 50 | 17 of 50 |
| about: a name, added fact | 16 of 25 | 11 of 25 |
| about: everyday, added fact | 5 of 25 | 6 of 25 |
| form: as written | 16 of 21 | 14 of 21 |
| form: respelled | 5 of 19 | 3 of 19 |
| form: no shared word | 0 of 10 | 0 of 10 |
| language: english | 7 of 22 | 6 of 22 |
| language: hindi | 8 of 15 | 4 of 15 |
| language: bengali | 6 of 13 | 7 of 13 |
| other messages without a note | 20 of 20 | 20 of 20 |

- With the model a question got 0 to 8 notes, 1 in the middle.
- Answers that words alone give and the lookup with the model does not: 2.

Messages of 12 to 24 content words:

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 8 of 15 | 8 of 15 |
| about: a name, added fact | 6 of 8 | 6 of 8 |
| about: everyday, added fact | 2 of 7 | 2 of 7 |
| form: as written | 7 of 10 | 8 of 10 |
| form: respelled | 1 of 3 | 0 of 3 |
| form: no shared word | 0 of 2 | 0 of 2 |
| language: english | 5 of 9 | 5 of 9 |
| language: hindi | 1 of 3 | 0 of 3 |
| language: bengali | 2 of 3 | 3 of 3 |
| other messages without a note | 19 of 20 | 19 of 20 |

- With the model a question got 0 to 8 notes, 1 in the middle.
- Answers that words alone give and the lookup with the model does not: 1.

Messages that hold an ordinary word which is also a subject, and need no memory: 33 of 41 get no note with the model, and 25 of 41 by words alone. With the model these got notes:

- "fridge chhara ranna kora food koto ghonta bhalo thake?" got 8
- "Translate into Italian: Public health depends on clean water." got 8
- "health insurance mein deductible aur copay ka matlab simple words mein samjhao" got 8
- "ek python function likho jo log file padhe, har line se time nikale, sabse dheemi request dhoondhe aur result ko table format mein print kare, saath mein chhote comments bhi likhna" got 8
- "free time niye ekta chhoto english paragraph likhe dao, class five er level e" got 4
- "Turn these rough notes into a formal email to a building manager: printer jams every morning, two chairs broken, lift light flickers, water cooler leaks, these things must be repaired before the inspection, ask for a written reply." got 7
- ""small talk" er bangla protishobdo ki hobe?" got 8
- "money laundering mane ki, ekta sohoj udahoron diye bojhao" got 8

- No replaced memory was given for any message.

| Missed question | Language | About | Form | Closeness | Place by closeness | Shared words | Notes given | Found by words alone |
|---|---|---|---|---|---|---|---|---|
| Tobren ki nokri kya hai aajkal? | hindi | a name, added fact | respelled | 0.834 | 2424 | not compared | 8 | no |
| Pavlen er baccha ke ki bole dake? | bengali | a name, added fact | respelled | 0.858 | 31 | 1 | 8 | no |
| Devlo কোন গাড়ি চালায়? | bengali | a name, added fact | as written | 0.846 | 1 | 1 | 0 | no |
| Kestan ke liye shrit kis naap ki loon? | hindi | a name, added fact | respelled | 0.845 | 126 | not compared | 8 | no |
| which hand does Miravi write with? | english | a name, added fact | as written | 0.835 | 2 | 1 | 0 | no |
| Elsabe का बचपन कहाँ बीता था? | hindi | a name, added fact | as written | 0.806 | 7 | 1 | 0 | no |
| how does Sarvani cope with poor hearng? | english | a name, added fact | respelled | 0.834 | 8 | 1 | 0 | no |
| what colour are the Kivvora tees? | english | a name, added fact | as written | 0.844 | 1 | 1 | 0 | no |
| Nivzo phone ta amake ke diyechilo? | bengali | a name, added fact | as written | 0.890 | 16 | 2 | 8 | yes |
| আমার রক্তের গ্রুপ কী? | bengali | everyday, added fact | no shared word | 0.855 | 1 | 0 | 0 | no |
| which antibiotic should I avoid? | english | everyday, added fact | no shared word | 0.847 | 2 | 0 | 0 | no |
| amar kon osudh cholche? | bengali | everyday, added fact | respelled | 0.840 | 727 | not compared | 0 | no |
| who does our familly see when someone is ill? | english | everyday, added fact | respelled | 0.811 | 330 | 1 | 0 | no |
| which leg did I get operated on? | english | everyday, added fact | no shared word | 0.845 | 1 | 0 | 0 | no |
| is baar kiraaya kitna bhejna hai? | hindi | everyday, added fact | respelled | 0.792 | 798 | 1 | 0 | no |
| what is our lanlord's name? | english | everyday, added fact | respelled | 0.823 | 2 | 0 | 0 | no |
| where did I put the routre? | english | everyday, added fact | respelled | 0.812 | 658 | not compared | 0 | no |
| where do I check how much power we have used? | english | everyday, added fact | no shared word | 0.805 | 486 | not compared | 0 | no |
| how much do I set aside regularly? | english | everyday, added fact | no shared word | 0.821 | 710 | not compared | 0 | no |
| on which date does my pay arrive? | english | everyday, added fact | no shared word | 0.812 | 1021 | not compared | 0 | no |
| ITR wale kaagaz kahan hain? | hindi | everyday, added fact | respelled | 0.825 | 2859 | 1 | 0 | no |
| amar chhoto bon er naam ki? | bengali | everyday, added fact | no shared word | 0.828 | 4088 | not compared | 0 | no |
| what did my dad do for a living before he stopped? | english | everyday, added fact | no shared word | 0.820 | 7 | 0 | 0 | no |
| which clas is Pihu in now? | english | everyday, added fact | respelled | 0.813 | 1 | 1 | 0 | yes |
| amader takurma r boyosh koto? | bengali | everyday, added fact | respelled | 0.807 | 7974 | not compared | 0 | no |
| main subah kitne baje uthta hoon? | hindi | everyday, added fact | no shared word | 0.795 | 8907 | not compared | 0 | no |
| mangalvar ko mujhe kis cheez se parhez hai? | hindi | everyday, added fact | respelled | 0.799 | 8760 | not compared | 0 | no |
| how much of my novle do I get through at bedtime? | english | everyday, added fact | respelled | 0.795 | 737 | not compared | 0 | no |
| what stationery would suit me best? | english | everyday, added fact | no shared word | 0.782 | 9019 | not compared | 0 | no |
| Zorvan এর জন্মদিনের কেক আগে থেকে বলে রাখতে হবে; তারিখটা কত বলো, আর কার্ডে লেখার মতো দুটো মজার লাইন বানিয়ে দাও। | bengali | a name, added fact | as written | 0.824 | 497 | 2 | 2 | yes |
| Kal clinic mein naya form bharna hai jisme allergy ka khana hai; mujhe kis dawa se dikkat hoti hai, aur doctor ke liye chhota note likh do. | hindi | everyday, added fact | as written | 0.869 | 722 | 1 | 2 | no |
| The kitchen tap has been leaking since Monday and water is pooling under the sink. Draft a courteous note to the landlord, using the right name. | english | everyday, added fact | as written | 0.825 | 32 | 1 | 0 | no |
| The tailor shop wants measurements before stitching a festive gift for Kestan. Which shrit fitting should be quoted, and draft the order message. | english | a name, added fact | respelled | 0.836 | 167 | 1 | 2 | no |
| Sorting the yearly budget spreadsheet and the premium row is blank. In which month does the medical insurence come up again, and add a reminder line. | english | everyday, added fact | respelled | 0.850 | 2 | 0 | 0 | no |
| The trekking organiser wants any past operations listed on the consent sheet. Which joint was once repaired for me, and how should it be phrased? | english | everyday, added fact | no shared word | 0.819 | 755 | not compared | 0 | no |
| किस्तों की तारीख़ें तय करने से पहले बताओ कि तनख़्वाह महीने में किस दिन खाते में आती है, और एक आसान बचत योजना सुझाओ। | hindi | everyday, added fact | no shared word | 0.805 | 2947 | not compared | 0 | no |

The likely causes:

- 3 × hindi, respelled, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 1 × bengali, respelled, crowded out: it matches, and 8 others came first
- 2 × bengali, as written, word rule: the shared words, with its meaning, are not enough
- 3 × english, as written, word rule: the shared words, with its meaning, are not enough
- 2 × hindi, as written, word rule: the shared words, with its meaning, are not enough
- 4 × english, respelled, word rule: the shared words, with its meaning, are not enough
- 1 × bengali, as written, crowded out: it matches, and 8 others came first
- 1 × bengali, no shared word, meaning alone: shares no word, and is not close enough or does not stand out
- 3 × english, no shared word, meaning alone: shares no word, and is not close enough or does not stand out
- 2 × bengali, respelled, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 2 × hindi, respelled, word rule: the shared words, with its meaning, are not enough
- 2 × english, respelled, meaning alone: shares no word, and is not close enough or does not stand out
- 2 × english, respelled, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 5 × english, no shared word, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 1 × bengali, no shared word, no candidate: not among the 20 nearest by either vector, nor among the best by words
- 2 × hindi, no shared word, no candidate: not among the 20 nearest by either vector, nor among the best by words

### Time and memory of that asking

- A lookup with the process running, its answer included: 138 ms in the middle, 301 ms at worst, over 146 messages. Target: 200 ms.
- The first lookup after the process has ended: 2,979 ms at worst over 3 starts, 0 of them without an answer of the model. The wait is 3,500 ms.
- Loading the year took 81 s, with a file that keeps vectors between runs. The table with its indexes takes 73 MB.
- The process of the meaning model took at most 553 MiB of memory.

## What the held-out part shows

The last asking, with the limits of the rule in use, against the third rule. No limit was changed after it.

- **Most messages with an ordinary word stay quiet:** 33 of 41, or 80 in 100. The tuning part had 42 of 51
  over the year, or 82 in 100. The share over the year is about that of the tuning part; the smaller
  collections were not asked. The other rules were not asked these messages. The 8 that are not quiet get 4 to
  8 notes each. Six of them mix Hindi or Bengali with English words, as in "money laundering mane ki".
- **By words alone 25 of the 41 are quiet,** since nothing but the rarity of the subject can decide there.
- **It costs answers:** 21 of 50 short ones against 26, and 8 of 15 long ones against 10. 8 questions lost
  theirs, 7 about a name and 1 about an everyday fact, and one was gained. The lost answers are not close
  enough in meaning: "Devlo কোন গাড়ি চালায়?" at 0.846 and "what colour are the Kivvora tees?" at 0.844, both
  the nearest memory of all.
- **"Dhelvok Ghat" is found this time.** The index is built anew for each loading, and the one of this run did
  not drop the answer, or its words reached it.
- **The times were taken beside other work,** at a load of 7.9 when the asking began: 138 ms in the middle and
  301 ms at worst. The tuning part asked again at a load of 3.1 took 122 ms in the middle and 477 ms at worst.
  The query is the one of the third rule, whose worst short message took 157 ms and worst long one 274 ms at a
  load of 1.6 to 2.8. The rule in use has no time from a quiet machine, so how much of its worst times is the
  other work is not known.

## The held-out questions with the third rule

The short held-out questions and messages were asked a second time and the long ones for the first, on 2026-12-29,
with the third rule. There a shared subject matched alone when its rarity reached 0.3, with the model too.

Held-out part asked with `wordLikeness` 0.6, `rareWordWeight` 0.05, `matchScore` 0.97, `weightForEachWord` 0.4, `enoughWordWeight` 1.7, `subjectRarity` 0.3, `meaningAlone` 0.88, `meaningGap` 0.03, `strengthWeight` 0.02.

Messages of up to 8 content words:

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 26 of 50 | 17 of 50 |
| about: a name, added fact | 20 of 25 | 11 of 25 |
| about: everyday, added fact | 6 of 25 | 6 of 25 |
| form: as written | 19 of 21 | 14 of 21 |
| form: respelled | 7 of 19 | 3 of 19 |
| form: no shared word | 0 of 10 | 0 of 10 |
| language: english | 11 of 22 | 6 of 22 |
| language: hindi | 8 of 15 | 4 of 15 |
| language: bengali | 7 of 13 | 7 of 13 |
| other messages without a note | 20 of 20 | 20 of 20 |

- With the model a question got 0 to 8 notes, 7 in the middle.
- Answers that words alone give and the lookup with the model does not: 1.

Messages of 12 to 24 content words:

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 10 of 15 | 8 of 15 |
| about: a name, added fact | 8 of 8 | 6 of 8 |
| about: everyday, added fact | 2 of 7 | 2 of 7 |
| form: as written | 8 of 10 | 8 of 10 |
| form: respelled | 2 of 3 | 0 of 3 |
| form: no shared word | 0 of 2 | 0 of 2 |
| language: english | 6 of 9 | 5 of 9 |
| language: hindi | 1 of 3 | 0 of 3 |
| language: bengali | 3 of 3 | 3 of 3 |
| other messages without a note | 19 of 20 | 19 of 20 |

- With the model a question got 0 to 8 notes, 6 in the middle.
- Answers that words alone give and the lookup with the model does not: 0.

A lookup took 128 ms in the middle and 231 ms at worst, at a load of 2.5 when it began. The one long message with
a note was a request for a limerick about a dentist.

"Dhelvok Ghat से नाव का भाड़ा कितना है?" names a place that many memories share. Its answer was the nearest memory of
all by meaning, and it was not compared: the vector index did not return it, although it looks at 1,000 rows. The
second rule still reached it by its words, and with the third it was no longer among the 20 with the most weight.
So here an index did cost an answer.

## The held-out questions with the second rule

The 50 short held-out questions and 20 other messages were asked for the first time on 2026-12-29, with the second
rule and its limits. That result belongs to that rule. It counted 27 of 50 answers and 16 of 20 quiet
messages. The long questions had not been asked.

Held-out part asked with `wordLikeness` 0.6, `rareWordWeight` 0.08, `matchScore` 0.93, `meaningAlone` 0.88, `meaningGap` 0.03, `strengthWeight` 0.02.

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 27 of 50 | 17 of 50 |
| about: a name, added fact | 21 of 25 | 11 of 25 |
| about: everyday, added fact | 6 of 25 | 6 of 25 |
| form: as written | 20 of 21 | 14 of 21 |
| form: respelled | 7 of 19 | 3 of 19 |
| form: no shared word | 0 of 10 | 0 of 10 |
| language: english | 11 of 22 | 6 of 22 |
| language: hindi | 9 of 15 | 4 of 15 |
| language: bengali | 7 of 13 | 7 of 13 |
| other messages without a note | 16 of 20 | 17 of 20 |

Of the 23 missed questions 10 share no word with their answer, 9 hang on a respelled word that is not like
the stored one or is like it alone, and 4 about a name were crowded out by 8 others. A lookup took 119 ms in
the middle and 145 ms at worst.

## The rules beside each other

The tuning part asked on 2026-12-29 over one loading of the year with the added facts, so on the same
indexes, with the first three rules. The last two columns are the rule in use, from a run
of the tuning part over another loading:

- **The first:** a memory that shares a word needs a closeness of 0.85 (`meaningWithWord`), however rare the
  word and however many of them. Without the model it needs two words or a subject. The other limits were
  `wordLikeness` 0.6, `meaningAlone` 0.87, `meaningGap` 0.03 and `strengthWeight` 0.02.
- **The second:** two shared words or a subject always match, and one word by its closeness and rarity. Its
  limits were `wordLikeness` 0.6, `rareWordWeight` 0.08, `matchScore` 0.93, `meaningAlone` 0.88, `meaningGap`
  0.03 and `strengthWeight` 0.02.
- **The third:** two shared words match by their weight, and a rare subject alone. Here with `rareWordWeight`
  0.08, `weightForEachWord` 0.35, `matchScore` 0.97, `enoughWordWeight` 1.7, `subjectRarity` 0.3,
  `meaningAlone` 0.88, `meaningGap` 0.03 and `strengthWeight` 0.02. With 0.05 and 0.4, as it was then set, the
  numbers were the same.

| | First, with the model | First, words alone | Second, with the model | Second, words alone | Third, with the model | Third, words alone | In use, with the model | In use, words alone |
|---|---|---|---|---|---|---|---|---|
| short questions with their answer | 55 of 110 | 50 of 110 | 82 of 110 | 50 of 110 | 83 of 110 | 50 of 110 | 71 of 110 | 50 of 110 |
| short messages without a note | 36 of 40 | 35 of 40 | 35 of 40 | 35 of 40 | 39 of 40 | 39 of 40 | 39 of 40 | 39 of 40 |
| long questions with their answer | 5 of 15 | 8 of 15 | 9 of 15 | 8 of 15 | 9 of 15 | 8 of 15 | 9 of 15 | 8 of 15 |
| long messages without a note | 17 of 20 | 13 of 20 | 12 of 20 | 13 of 20 | 18 of 20 | 18 of 20 | 19 of 20 | 18 of 20 |
| samples: short questions | 350 of 550 | 495 of 550 | 500 of 550 | 495 of 550 | 495 of 550 | 495 of 550 | 448 of 550 | 495 of 550 |
| samples: short messages | 549 of 550 | 543 of 550 | 543 of 550 | 543 of 550 | 543 of 550 | 543 of 550 | 549 of 550 | 543 of 550 |
| samples: long questions | 30 of 75 | 50 of 75 | 50 of 75 | 50 of 75 | 50 of 75 | 50 of 75 | 49 of 75 | 50 of 75 |
| samples: long messages | 74 of 75 | 70 of 75 | 69 of 75 | 70 of 75 | 70 of 75 | 70 of 75 | 70 of 75 | 70 of 75 |
| answers of words alone lost with the model, short and long | 22 | | 1 | | 1 | | 5 | |
| score of the eight shares without the subjects | 0.7006 | | 0.7879 | | 0.8396 | | 0.8212 | |

One answer more or less is chance, since the vector indexes are not built the same way twice. The one tuning
answer that words alone gave and the third rule with the model lost did match, but 8 others came first.

With the third rule, as with the one in use, 6 long questions miss their answer, and 5 of them ask about
everyday facts. 2 share no word with it, 3 hang on a respelled one, and 1 is as written.

## The base line of the first rule

The short tuning part asked on 2026-12-29 with the first rule, the added facts loaded. There a memory
that shared a word needed a closeness of `meaningWithWord`, however rare the word and however many of them,
and the order was closeness plus strength. Its limits were `wordLikeness` 0.6, `meaningWithWord` 0.85,
`meaningAlone` 0.87, `meaningGap` 0.03 and `strengthWeight` 0.02.

| Questions with their answer among the notes | With the model | By words alone |
|---|---|---|
| all | 55 of 110 | 50 of 110 |
| about: a name, changed fact of the year | 15 of 24 | 11 of 24 |
| about: a name, eleven months old fact of the year | 9 of 16 | 5 of 16 |
| about: a name, the rest of the year | 22 of 40 | 19 of 40 |
| about: a name, added fact | 5 of 15 | 9 of 15 |
| about: everyday, added fact | 4 of 15 | 6 of 15 |
| form: as written | 50 of 92 | 44 of 92 |
| form: respelled | 5 of 11 | 6 of 11 |
| form: no shared word | 0 of 7 | 0 of 7 |
| language: english | 33 of 63 | 27 of 63 |
| language: hindi | 13 of 24 | 11 of 24 |
| language: bengali | 9 of 23 | 12 of 23 |
| other messages without a note | 36 of 40 | 35 of 40 |

18 answers that words alone gave were lost with the model.

| Memories | Answers, with the model | Answers, by words alone | Quiet messages, with the model | Quiet messages, by words alone |
|---|---|---|---|---|
| 5 | 70 of 110 | 99 of 110 | 110 of 110 | 110 of 110 |
| 9 | 70 of 110 | 99 of 110 | 110 of 110 | 109 of 110 |
| 12 | 70 of 110 | 99 of 110 | 110 of 110 | 109 of 110 |
| 20 | 70 of 110 | 99 of 110 | 109 of 110 | 107 of 110 |
| 50 | 70 of 110 | 99 of 110 | 110 of 110 | 108 of 110 |

The score of these four shares was 0.7586, with the model.

## The questions of the year are for tuning now

The 80 questions about the year were 30 for tuning and 50 held out. The 50 have been asked with the first
rule, by two choices of its limits, so they hold nothing back any more and all 80 are tuning material. With
the first rule and its limits, which stand under "The base line of the first rule", over the year without the
added facts:

| | With the model | By words alone |
|---|---|---|
| answers, the 30 for tuning | 16 of 30 | 15 of 30 |
| answers, the 50 held out then | 30 of 50 | 20 of 50 |
| quiet messages, the 10 for tuning | 9 of 10 | 9 of 10 |
| quiet messages, the 20 held out then | 17 of 20 | 19 of 20 |

A lookup with the process running took 112 ms in the middle then, in both runs, and 142 ms and 132 ms at
worst.

## How long a lookup takes

The first three rules in turn, over the 185 messages that the tuning part had then, on the same 10,000 saves
with the 80 added facts, the model running and its answer included. Measured on 2026-12-29 by a script that is
not kept, in rounds after the caches were warm. The limits do not change the query, and the rule in use asks
the same one as the third. It was not timed here and has no time from a quiet machine: beside other work its
worst lookup took 301 ms at a load of 7.9 and 477 ms at a load of 3.1. The limits of the first two stand in
"The rules beside each other", and the third had the limits in "Every result of the held-out part". Middle and
worst, in ms:

| | Short messages, first round | second | third | Long messages, first round | second | third |
|---|---|---|---|---|---|---|
| the first rule | 116, 180 | 116, 141 | 114, 173 | 182, 213 | 182, 218 | 181, 214 |
| the second rule | 118, 148 | 117, 145 | 116, 178 | 186, 219 | 185, 219 | 185, 215 |
| the third rule | 124, 151 | 124, 152 | 123, 157 | 195, 274 | 193, 227 | 191, 228 |

The load average was 1.6 to 2.8, this run included. There short messages stayed within the 200 ms. **Long ones did
not at their worst, with any of the three rules:** 274 ms with the third rule, at a load of 2.3, and once 286 ms in
another run. The model takes about 60 ms of a long message in the middle and up to 113 ms, and the comparison
of its words with those of all memories most of the rest. In the middle the third rule takes 8 or 9 ms more
than the first for a short message, and 10 to 13 ms more for a long one.

Other work beside it costs more than the rule. At a load of about 4 the worst short message took 226 ms with
the first rule and 247 ms with the second. A rehearsal of the held-out run at a load of 3.0, with the short
tuning questions after a warm round, took 114 ms in the middle and 285 ms at worst, with the query of the
second rule as it was before its order of the candidates last changed. Once, at a load of 9.9 and right after
a pause, the query of the first rule passed its limit of 1.5 s, and a message would then have got no note.

## What the vector indexes miss

Measured on 2026-12-28 with the first rule, without the added facts, by a script that is not kept.
Its limits were `wordLikeness` 0.6, `meaningWithWord` 0.8, `meaningAlone` 0.86, `meaningGap` 0.04 and
`strengthWeight` 0.05. The rule in use asks the same two indexes in the same way, and the limits do not
change what an index gives. Everything ran against the development container, which is limited to 512 MB of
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

So the indexes stay in use. In this measurement, with the first rule, the lookup lost no nearest memory. That
does not hold for every question: the later held-out one about "Dhelvok Ghat" was missed because the index did
not return its answer (see "The held-out questions with the third rule"). The index on the texts does miss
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
