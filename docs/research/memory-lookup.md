Not reached: 45 of 50 held-out questions get their answer. Measured: 30. The causes that the misses show:
  - 9 × english, word rule: shares a word, but its meaning is below the limit for that
  - 3 × hindi, crowded out: it passes the limits, and 8 others came first
  - 1 × hindi, token estimate, or not among the 20 nearest of a list: it passes the limits, and fewer than 8 notes were given
  - 2 × english, crowded out: it passes the limits, and 8 others came first
  - 2 × bengali, word rule: shares a word, but its meaning is below the limit for that
  - 1 × hindi, word rule: shares a word, but its meaning is below the limit for that
  - 2 × bengali, crowded out: it passes the limits, and 8 others came first
Not reached: every question about a changed fact gets the new memory. Measured: 11 of 15. The others got neither the new nor the replaced one, and stand as changed in the table of misses.
Not reached: 20 of 20 other messages get no note. Measured: 17. Cause: a memory shares a word with the message, or is close to it in meaning, above the limits:
  - "translate "see you soon" into French" got 1
  - "happy birthday message for a colleague, something short" got 6
  - "can you proofread this: "I has went to the market"" got 5

Options: accept it, since the agent can still search by itself; change a rule of the lookup and measure again; or try a larger meaning model. Nothing was tuned on the held-out part.

# How well the memory lookup finds what was saved

- Measured on 2026-12-28 on Intel(R) Celeron(R) N5105 @ 2.00GHz, 4 cores, 8 GB of memory. Load average when the held-out part began: 2.2, this run included.
- Data: the made-up year of seed 1 with 10,000 saves, loaded by bulk, and the questions beside it. All of it is invented.
- Model: the real one, `Xenova/multilingual-e5-small` quantised, revision `761b726dd34fb83930e26aab4e9ac3899aa1fa78`, in its own process on Node 26.15.1.
- Database: Postgres 16.16 (Debian 16.16-1.pgdg13+1) with pgvector 1.0.0. The server's own has pgvector 0.6.0.
- Repeat: `TEST_DATABASE_URL=<development database> GENGAR_MEANING_MODEL_DIRECTORY=<files of the model> node server/src/memory-year/measure.ts`. It writes this file down to the heading "What the vector indexes miss", and `server/src/memory-match-limits.ts`.

## How the five numbers are chosen

Only the 30 questions and 10 other messages for tuning are used. Every combination of these is tried:

- `wordLikeness`: 0.6
- `meaningWithWord`: 0.78, 0.79, 0.8, 0.81, 0.82, 0.83, 0.84, 0.85, 0.86, 0.87, 0.88
- `meaningAlone`: 0.87
- `meaningGap`: 0, 0.01, 0.02, 0.03, 0.04
- `strengthWeight`: 0, 0.01, 0.02, 0.05, 0.1

The two with one value are not chosen on the tuning part. They are set for other reasons:

- `wordLikeness`: at this value "khaana" is like "khana" (0.625), and "baba" is not like "babar" (0.571).
- `meaningAlone`: while there are fewer than ten memories nothing stands for the crowd, so this limit alone keeps away unrelated ones that share no word.

The score is the share of questions whose answer is among the notes plus the share of other messages that get no note. Among equal scores the combination wins whose neighbours, one step away in one number, score best on average, then the one that gave fewer notes to the questions, then the first.

Chosen: `wordLikeness` 0.6, `meaningWithWord` 0.85, `meaningAlone` 0.87, `meaningGap` 0.03, `strengthWeight` 0.02. On the tuning part 16 of 30 questions got their answer, and 9 of 10 other messages got no note.

## The held-out part

| Questions | Answer among the notes |
|---|---|
| all | 30 of 50 |
| kind of answer: changed | 11 of 15 |
| kind of answer: eleven months old | 5 of 10 |
| kind of answer: the rest | 14 of 25 |
| language: english | 19 of 30 |
| language: hindi | 5 of 10 |
| language: bengali | 6 of 10 |

- A question got 0 to 8 notes, 7 in the middle.
- Changed facts: 11 of 15 questions got the new memory. No replaced memory was given for any message, on either part.
- Other messages without a note: 17 of 20.

| Missed question | Language | Kind | Closeness | Place by closeness | Shares a word | Notes given |
|---|---|---|---|---|---|---|
| when can i actually reach Varesh on the phone | english | changed | 0.843 | 3 | yes | 2 |
| Gauvi से मुलाक़ात अब कब तय है? | hindi | changed | 0.859 | 7 | yes | 8 |
| Yolvan ke janamdin par ab kya dene wala hoon? | hindi | changed | 0.872 | 11 | yes | 8 |
| how does Madhur want to hear about plans | english | changed | 0.841 | 5 | yes | 2 |
| Zumvik watch में क्या दिक्कत थी? | hindi | eleven months old | 0.853 | 10 | yes | 7 |
| when does the Fevzuk lamp usually get switched on | english | eleven months old | 0.846 | 2 | yes | 0 |
| Did I book anything for the Pizvom massager? I forgot which slot. | english | eleven months old | 0.857 | 17 | yes | 8 |
| Sefira notun kon sokh dhoreche? | bengali | eleven months old | 0.850 | 260 | yes | 8 |
| Am I supposed to see Piyali sometime? which day was it | english | eleven months old | 0.846 | 3 | yes | 2 |
| in which language is Ruvina most at home | english | the rest | 0.810 | 8 | yes | 0 |
| Owzimik mein iske baad kaunsa kaam uthana hai? | hindi | the rest | 0.843 | 2415 | yes | 2 |
| When does the Inzuvek group get together? | english | the rest | 0.836 | 5 | yes | 0 |
| what are we spending the Kezvomi pot on | english | the rest | 0.846 | 2 | yes | 0 |
| what was I hoping to do at Hazvim Ford | english | the rest | 0.851 | 38 | yes | 8 |
| Ilvazok Valley theke ki kinechilam bolo to? | bengali | the rest | 0.833 | 21 | yes | 1 |
| Wivzom mouse টা আমি সাধারণত কখন চালাই? | bengali | the rest | 0.870 | 9 | yes | 8 |
| what did Vanya and I say we would give a go | english | the rest | 0.801 | 343 | yes | 0 |
| Evren ko kab phone karoon toh baat ho payegi? | hindi | the rest | 0.869 | 26 | yes | 8 |
| Rishan er sathe kon bhashay kotha bolle subidha? | bengali | the rest | 0.854 | 17 | yes | 8 |
| Where is the Rivzum team writing down who does what? | english | the rest | 0.825 | 3 | yes | 0 |

The likely causes:

- 9 × english, word rule: shares a word, but its meaning is below the limit for that
- 3 × hindi, crowded out: it passes the limits, and 8 others came first
- 1 × hindi, token estimate, or not among the 20 nearest of a list: it passes the limits, and fewer than 8 notes were given
- 2 × english, crowded out: it passes the limits, and 8 others came first
- 2 × bengali, word rule: shares a word, but its meaning is below the limit for that
- 1 × hindi, word rule: shares a word, but its meaning is below the limit for that
- 2 × bengali, crowded out: it passes the limits, and 8 others came first

## Time and memory

- A lookup with the process running, its answer included: 112 ms in the middle, 132 ms at worst, over 70 messages. Target: 200 ms.
- The first lookup after the process has ended: 2,138 ms at worst over 3 starts, 0 of them without an answer of the model. The wait is 3,500 ms.
- Loading the year took 574 s. The table with its indexes takes 67 MB.
- The process of the meaning model took at most 558 MiB of memory.

## What the vector indexes miss

From here on everything was made by hand on 2026-12-28, by scripts that are not kept, and the command above
does not repeat it. Each part names the limits it was made with, in the order `wordLikeness`,
`meaningWithWord`, `meaningAlone`, `meaningGap` and `strengthWeight`. All of it, the two runs of the command
included, ran on the server Gengar runs on, against the development container, which is limited to 512 MB of
memory.

The limits of this part are 0.6, 0.8, 0.86, 0.04 and 0.05. It is about the same year, with `iterative_scan`
off and pgvector 1.0.0; 0.6.0 was not measured. The indexes were built three times, as migration `0014`
builds them, over the 9,230 current memories. Each lookup ran through the settings and the query of
`memory-search.ts`, and the value of `hnsw.ef_search` was read back inside its transaction. A miss is a text whose nearest memory, by a
comparison with every one of them, is not found. The texts are the 80 answers of the year, asked as
questions, and the 30 questions for tuning. A range is over the three builds.

| `hnsw.ef_search` | Texts | Index on the texts alone | Index on the search words alone | Both together | The whole lookup, words included |
|---|---|---|---|---|---|
| 40, the default | 80 answers | 35 to 39 | 11 to 18 | 18 to 21 | 0 |
| 40, the default | 30 questions | 7 | 8 to 12 | 5 to 7 | 1 to 2 |
| 1,000, as the lookup sets it | 80 answers | 19 to 22 | 0 | 9 to 10 | 0 |
| 1,000, as the lookup sets it | 30 questions | 0 | 0 | 0 | 0 |

So the indexes stay in use. The lookup lost no nearest memory, and none of the misses above comes from
an index as far as the questions for tuning show. The index on the texts does miss memories even at 1,000,
the most it can be set to, and the words of the message make up for it. A message that shares no word
with its answer has only the vectors.

The other way is one pass that compares every current memory. It misses nothing and needs no index, but
takes longer. Times of the lookup without the model, for 120 texts on their second round, with a load
average of 0.9 to 1.1 and no other meaning process on the machine:

| Saves | With the indexes | Comparing every memory |
|---|---|---|
| 10,000 | 86 ms in the middle, 104 ms at worst | 125 ms, 153 ms |
| 40,000 | 257 ms, 460 ms | 436 ms, 502 ms |

The 40,000 are the year four times, with the vectors of the copies moved a little (0.98 close to the
original). There neither way holds the 200 ms, and one lookup of the first round with the indexes passed
the limit of 1.5 s and gave nothing. At 10,000 saves a year this comes in the years after the first.

## What costs the answers

The rows use the first run's grid, which still had several values for `wordLikeness` and `meaningAlone`.
Each row changes one rule of `memory-search.ts` and chooses the five numbers again over the same grid,
on the 30 questions and 10 other messages for tuning alone. None of these changes is in the lookup. Each
row chose 0.7, 0.85, 0.85, 0.03 and 0.02, but for `strengthWeight`: 0.05 without the limit of tokens alone,
and 0.01 with shared words in the order.

| Rule | Answers of 30 | Quiet of 10 |
|---|---|---|
| as it is | 16 | 9 |
| 100 candidates from each list and not 20 | 16 | 9 |
| no limit of 600 tokens | 17 | 9 |
| no limit of 600 tokens, and 20 notes and not 8 | 22 | 9 |
| shared words count in the order of the matches, as they do in the agent's search | 19 | 9 |

The limit of 8 notes costs most. The matches are put in order by meaning, and a memory about another
person on the same topic is often as close as the one about the person asked about: the name counts for
whether a memory matches, and not for its place. The number of candidates costs nothing.

The other cause is the limit on the meaning. Unrelated messages come as close to a memory (0.80 to
0.88) as questions to their answer (0.81 to 0.90), so no value parts the two. With no such limit for a
memory that shares a word, 19 answers are found, and 5 of the 10 other messages get notes.

## Why two numbers are not chosen on the tuning part

With 0.85, 0.03 and 0.02 for `meaningWithWord`, `meaningGap` and `strengthWeight`, each of these values gives
the same result on the tuning part: 16 of 30 answers, and 9 of 10 other messages without a note.

- `wordLikeness` 0.6, 0.7 and 0.8, with `meaningAlone` 0.85. The questions name their subject in the spelling
  of the year. At 0.7 "khaana" is no longer like "khana".
- `meaningAlone` from 0.84 to 0.92, with `wordLikeness` 0.6. Every question for tuning shares a word with its
  answer. No question of the year tests a match by meaning alone, so what 0.87 costs there is not known.

## The held-out part was asked twice

The first run chose all five numbers on the grid: `wordLikeness` 0.7 and `meaningAlone` 0.85 besides the
three that are still in use. It found 30 of 50 answers, 11 of 15 changed facts and 19 of 30 in English, 5 of
10 in Hindi and 6 of 10 in Bengali, and 17 of 20 other messages got no note.

Both of those values had only won a tie, and each does harm outside the held-out part: 0.7 parts common
spellings of one word, and 0.85 lets unrelated memories in while there are few. 0.6 and 0.87 are set for
those reasons alone. With them the held-out part gives the same counts and misses the same questions.

## Few memories

The year has 9,230 current memories, and the feature starts with none. 25 messages that need no memory were
asked against 6 samples of the year of each size. Of these 150, so many got a note, with
0.6, 0.85 and 0.02 for the three numbers that the table does not name:

| Memories | `meaningAlone` 0.85, `meaningGap` 0.03 | 0.86, 0.04 | 0.87, 0.03, in use |
|---|---|---|---|
| 5 | 13 | 2 | 0 |
| 9 | 17 | 3 | 0 |
| 12 | 5 | 0 | 0 |
| 20 | 1 | 0 | 0 |
| 50 | 2 | 0 | 0 |
| 200 | 8 | 8 | 8 |

At 200 the count stays the same up to 0.90, so another limit lets those in.

## Everyday facts

Ten invented everyday facts were added to the year and each was asked about once in the right spelling and
once with one word respelled. The table names `wordLikeness`, and the others are 0.85, 0.85, 0.03 and 0.02.
In the right spelling 3 of the ten were found with the model, at both values. With one word respelled, so
many were found:

| Asked | `wordLikeness` 0.6 | 0.7 |
|---|---|---|
| with the model | 2 | 0 |
| by words alone, as while the model is down | 8 | 0 |

In the right spelling a `meaningWithWord` of 0.83 finds 5 and not 3. On the tuning part that value finds 19
of 30 answers, and only 5 of the 10 other messages get no note; 0.84 finds 17 with 6 quiet, 0.85 finds 16
with 9, and 0.86 finds 12 with 9.

Some pairs of different words are alike at 0.6 too: person and personal (0.600), hospital and hospitality
(0.615), desert and dessert (0.667). Many respellings are apart at both values, such as mulakat and mulaqat
(0.455), and 0.5 costs a message its silence, so a lower limit is no remedy.
