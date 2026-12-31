import type { Pool, PoolClient } from 'pg';
import { replaceUnseen } from './code-texts.ts';
import { inTransaction } from './database.ts';
import { clockAt, firstTimeAfter, instantOf, type ReminderRule } from './reminder-calendar.ts';
import { repeatInWords, timeInWords } from './reminder-words.ts';

const TIME_ZONE = 'Asia/Kolkata';
const WORDS_LIMIT = 200;
const NOT_ENDED_LIMIT = 200;
const LISTED_LIMIT = 500;
const MINUTE_MILLISECONDS = 60_000;
/** The key of the lock that a make and a change hold, so two at once never pass the limit. */
const COUNT_LOCK = 4311;

const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]/u;
// They turn the order of the letters after them, so the owner would read other words.
const TURNS_TEXT = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
// Nobody sees them, and a model reads them. Some flags hold them too, and are refused with them.
const TAG = /[\u{E0000}-\u{E007F}]/u;
// Assigned to nothing, private, or drawn as nothing.
const WITHOUT_SIGN = /[\uFFFC\p{Co}\p{Cn}]/u;
// Bengali keyboards end a word such as বাহ্ with U+200C, and nothing shows it there. U+200D can change
// how the last letter is drawn, as in Malayalam, and the word stays readable without it. The joiner
// after an emoji or its form selector belongs to the emoji, also where that is a letter, such as ℹ.
const JOINER_AFTER_WORD =
  /(?<=[[\p{L}\p{M}]--[\p{DI}\p{ExtPict}]])[\u200c\u200d](?![\p{L}\p{M}])/gv;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;
const REPEATS: ReminderRule['repeat'][] = ['none', 'day', 'week', 'month', 'year'];

export type SnoozeLength = '30-minutes' | '2-hours' | 'tomorrow-morning';

/** What the owner asks for, at a make and at a change. */
export type ReminderWish = {
  words: string;
  /** As `2027-01-31`. */
  day: string;
  /** As `09:00`. */
  timeOfDay: string;
  repeat: ReminderRule['repeat'];
  /** From 1 for Monday to 7 for Sunday, and only for a week. */
  weekDays?: number[];
};

type StoredReminder = ReminderRule & {
  id: string;
  words: string;
  nextDueAt: Date | null;
  /** The newest time that came due, also when it is no longer due. */
  dueAt: Date | null;
  isDue: boolean;
  isLate: boolean;
  doneAt: Date | null;
  notifyAt: Date | null;
  sendResult: 'sent' | 'no_device' | 'not_delivered' | null;
  pausedAt: Date | null;
  endedAt: Date | null;
  madeBesideOtherText: boolean;
};

export type Reminder = StoredReminder & {
  state: 'due' | 'snoozed' | 'coming' | 'paused' | 'done' | 'deleted';
  /** Those that end before the reminder comes again by itself. */
  snoozeLengths: SnoozeLength[];
};

export type ReminderRefusal = {
  refused: 'unknown_reminder' | 'wrong_field' | 'not_possible';
  sentence: string;
};

export type Reminders = {
  /** In the order of the page: due, coming, paused, ended. */
  list(): Promise<{ nowWords: string; reminders: Reminder[] }>;
  /** With a `createId` that is known it gives the reminder that was made with it. */
  make(
    wish: ReminderWish & { createId?: string },
  ): Promise<{ reminder: Reminder; isNew: boolean } | ReminderRefusal>;
  /** Also brings back one that has ended. */
  change(id: string, wish: ReminderWish): Promise<Reminder | ReminderRefusal>;
  delete(id: string): Promise<Reminder | ReminderRefusal>;
  markDone(
    id: string,
    dueAt: Date,
  ): Promise<{ reminder: Reminder; wasDoneAlready: boolean } | ReminderRefusal>;
  snooze(
    id: string,
    wish: { dueAt: Date; length: SnoozeLength },
  ): Promise<Reminder | ReminderRefusal>;
  pause(id: string): Promise<Reminder | ReminderRefusal>;
  resume(id: string): Promise<Reminder | ReminderRefusal>;
};

const COLUMNS = `id, words, to_char(day, 'YYYY-MM-DD') as day,
  to_char(time_of_day, 'HH24:MI') as "timeOfDay", time_zone as "timeZone", repeat,
  week_days as "weekDays", next_due_at as "nextDueAt", due_at as "dueAt", is_due as "isDue",
  is_late as "isLate", done_at as "doneAt", notify_at as "notifyAt", send_result as "sendResult",
  paused_at as "pausedAt", ended_at as "endedAt",
  made_beside_other_text as "madeBesideOtherText"`;

// The mark stays only while the words are the same: on the right, `words` is still the stored text.
const NEW_WORDS = 'words = $2, made_beside_other_text = made_beside_other_text and words = $2';

const UNKNOWN: ReminderRefusal = {
  refused: 'unknown_reminder',
  sentence: 'This reminder does not exist.',
};
const TOO_MANY = notPossible(
  `Not saved: there are ${NOT_ENDED_LIMIT} reminders already. Delete one first.`,
);

export function createReminders({ pool, now }: { pool: Pool; now: () => Date }): Reminders {
  /** Runs a statement on one reminder. Undefined when it met none. */
  async function readOne(
    database: Pool | PoolClient,
    statement: string,
    values: unknown[],
  ): Promise<Reminder | undefined> {
    const { rows } = await database.query<StoredReminder>(statement, values);
    return rows[0] && withState(rows[0], now());
  }

  const find = (id: string) =>
    readOne(pool, `select ${COLUMNS} from reminders where id = $1`, [id]);

  const lock = (client: PoolClient, id: string) =>
    readOne(client, `select ${COLUMNS} from reminders where id = $1 for update`, [id]);

  /** Changes a row that `lock` has given, so it is there. */
  async function changeLocked(
    client: PoolClient,
    changes: string,
    values: unknown[],
  ): Promise<Reminder> {
    const statement = `update reminders set ${changes} where id = $1 returning ${COLUMNS}`;
    const changed = await readOne(client, statement, values);
    if (!changed) throw new Error('A locked reminder is gone');
    return changed;
  }

  const findMadeWith = (createId: string | undefined) =>
    readOne(pool, `select ${COLUMNS} from reminders where create_id = $1`, [createId]);

  return {
    async list() {
      const at = now();
      const { rows } = await pool.query<StoredReminder>(
        `select ${COLUMNS} from reminders
         order by ended_at desc nulls first,
           case when is_due and notify_at <= $1 then due_at end desc nulls last,
           case when is_due then notify_at when paused_at is null then next_due_at end,
           id
         limit ${LISTED_LIMIT}`,
        [at],
      );
      return {
        nowWords: timeInWords(at, TIME_ZONE),
        reminders: rows.map((row) => withState(row, at)),
      };
    },

    async make({ createId, ...wish }) {
      const wrong = whyWrong(wish);
      if (wrong !== undefined) return wrongField(wrong);
      // Asked first, because the time can have passed since the first request.
      const known = await findMadeWith(createId);
      if (known) return { reminder: known, isNew: false };

      const at = now();
      const rule = ruleOf(wish, TIME_ZONE);
      const next = nextTime(rule, { now: at, dueAt: null });
      if ('refused' in next) return next;
      const made = await inTransaction(pool, async (client) => {
        await lockCount(client);
        if (await isFull(client)) return undefined;
        return readOne(
          client,
          `insert into reminders
             (words, day, time_of_day, time_zone, repeat, week_days, next_due_at, made_at, create_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           on conflict (create_id) do nothing
           returning ${COLUMNS}`,
          [
            storedWords(wish.words),
            rule.day,
            rule.timeOfDay,
            rule.timeZone,
            rule.repeat,
            rule.weekDays,
            next.time,
            at,
            createId,
          ],
        );
      });
      if (made) return { reminder: made, isNew: true };
      const madeMeanwhile = await findMadeWith(createId);
      return madeMeanwhile ? { reminder: madeMeanwhile, isNew: false } : TOO_MANY;
    },

    async change(id, wish) {
      const wrong = whyWrong(wish);
      if (wrong !== undefined) return wrongField(wrong);
      return inTransaction(pool, async (client) => {
        await lockCount(client);
        const kept = await lock(client, id);
        if (!kept) return UNKNOWN;
        const words = storedWords(wish.words);
        const rule = ruleOf(wish, kept.timeZone);
        if (kept.endedAt === null && isSameRule(kept, rule)) {
          // What came due while the owner wrote stays due and is still sent.
          return changeLocked(client, NEW_WORDS, [id, words]);
        }

        const next = nextTime(rule, { now: now(), dueAt: kept.dueAt });
        if ('refused' in next) return next;
        if (kept.endedAt !== null && (await isFull(client))) return TOO_MANY;
        return changeLocked(
          client,
          `${NEW_WORDS}, day = $3, time_of_day = $4, repeat = $5, week_days = $6, next_due_at = $7,
             paused_at = case when $5 = 'none' then null else paused_at end,
             ended_at = null, is_due = false, is_late = false, done_at = null, notify_at = null,
             send_started_at = null, send_result = null`,
          [id, words, rule.day, rule.timeOfDay, rule.repeat, rule.weekDays, next.time],
        );
      });
    },

    async delete(id) {
      const deleted = await readOne(
        pool,
        `update reminders set ended_at = $2, is_due = false, notify_at = null
         where id = $1 and ended_at is null returning ${COLUMNS}`,
        [id, now()],
      );
      // One that had ended keeps the time of its end, so it goes when the page said.
      return deleted ?? (await find(id)) ?? UNKNOWN;
    },

    async markDone(id, dueAt) {
      const done = await readOne(
        pool,
        `update reminders set done_at = $3, is_due = false, notify_at = null,
           ended_at = case when repeat = 'none' then $3 else ended_at end
         where id = $1 and due_at = $2 and is_due returning ${COLUMNS}`,
        [id, dueAt, now()],
      );
      if (done) return { reminder: done, wasDoneAlready: false };
      const reminder = await find(id);
      if (!reminder) return UNKNOWN;
      const isDone = reminder.doneAt !== null && reminder.dueAt?.getTime() === dueAt.getTime();
      if (isDone) return { reminder, wasDoneAlready: true };
      return notPossible('Not marked as done: this time of the reminder is no longer due.');
    },

    snooze(id, { dueAt, length }) {
      return inTransaction(pool, async (client) => {
        const kept = await lock(client, id);
        if (!kept) return UNKNOWN;
        if (!kept.isDue || kept.dueAt?.getTime() !== dueAt.getTime()) {
          return notPossible('Not snoozed: this time of the reminder is no longer due.');
        }
        const at = now();
        if (!snoozeLengthsOf(kept, at).includes(length)) {
          return notPossible('Not snoozed: the reminder comes again before that.');
        }
        return changeLocked(client, 'notify_at = $2, send_started_at = null, send_result = null', [
          id,
          snoozeEnd(length, at, kept.timeZone),
        ]);
      });
    },

    async pause(id) {
      const paused = await readOne(
        pool,
        `update reminders set paused_at = coalesce(paused_at, $2)
         where id = $1 and repeat <> 'none' and ended_at is null returning ${COLUMNS}`,
        [id, now()],
      );
      if (paused) return paused;
      if (!(await find(id))) return UNKNOWN;
      return notPossible(
        'Not paused: only a reminder that repeats and has not ended can be paused.',
      );
    },

    resume(id) {
      return inTransaction(pool, async (client) => {
        const kept = await lock(client, id);
        if (!kept) return UNKNOWN;
        if (kept.endedAt !== null) {
          return notPossible('Not resumed: this reminder is done or deleted.');
        }
        // Counting anew would jump over a time that has come and that no tick has claimed yet.
        if (kept.pausedAt === null) return kept;
        const next = nextTime(kept, { now: now(), dueAt: kept.dueAt });
        if ('refused' in next) return next;
        return changeLocked(client, 'paused_at = null, next_due_at = $2', [id, next.time]);
      });
    },
  };
}

/**
 * All that a tool of the agent may tell of a reminder. `isChatMarked` is whether its chat holds text
 * that is not the owner's. Null for one that has ended.
 */
export function toolView(reminder: Reminder, isChatMarked: boolean) {
  if (reminder.endedAt !== null) return null;
  const time = reminder.isDue ? reminder.dueAt : reminder.nextDueAt;
  // Words set beside a stranger's text can be the stranger's, so they reach no chat
  // that holds only the owner's.
  const words =
    reminder.madeBesideOtherText && !isChatMarked
      ? { wordsNotShown: "words not shown: set beside text that is not the owner's" }
      : { words: reminder.words };
  return {
    id: reminder.id,
    ...words,
    time: time && timeInWords(time, reminder.timeZone),
    repeat: repeatInWords(reminder),
    state: reminder.state,
  };
}

function withState(reminder: StoredReminder, now: Date): Reminder {
  return {
    ...reminder,
    state: stateOf(reminder, now),
    snoozeLengths: snoozeLengthsOf(reminder, now),
  };
}

function stateOf(reminder: StoredReminder, now: Date): Reminder['state'] {
  const { repeat, doneAt, endedAt, isDue, notifyAt, pausedAt } = reminder;
  if (endedAt !== null) return repeat === 'none' && doneAt !== null ? 'done' : 'deleted';
  if (isDue) return notifyAt !== null && notifyAt > now ? 'snoozed' : 'due';
  return pausedAt === null ? 'coming' : 'paused';
}

function snoozeLengthsOf(reminder: StoredReminder, now: Date): SnoozeLength[] {
  if (!reminder.isDue) return [];
  const lengths: SnoozeLength[] = ['30-minutes', '2-hours', 'tomorrow-morning'];
  const { nextDueAt, pausedAt, timeZone } = reminder;
  if (nextDueAt === null || pausedAt !== null) return lengths;
  return lengths.filter((length) => snoozeEnd(length, now, timeZone) < nextDueAt);
}

function snoozeEnd(length: SnoozeLength, now: Date, zone: string): Date {
  switch (length) {
    case '30-minutes':
      return new Date(now.getTime() + 30 * MINUTE_MILLISECONDS);
    case '2-hours':
      return new Date(now.getTime() + 120 * MINUTE_MILLISECONDS);
    case 'tomorrow-morning': {
      const tomorrow = clockAt(now, zone);
      tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      return instantOf(tomorrow.toISOString().slice(0, 10), '09:00', zone);
    }
  }
}

/** The sentence for the first thing that is wrong, or undefined. */
function whyWrong(wish: ReminderWish): string | undefined {
  return whyWrongWords(wish.words) ?? whyWrongRule(wish);
}

/** The words as they are checked and kept. */
function storedWords(words: string): string {
  return words.replace(JOINER_AFTER_WORD, '').trim();
}

function whyWrongWords(words: string): string | undefined {
  const stored = storedWords(words);
  if (stored === '') return 'Not saved: the reminder has no words.';
  // Counted as the database counts them, where an emoji is one and not two.
  if ([...stored].length > WORDS_LIMIT) {
    return `Not saved: the words are longer than ${WORDS_LIMIT} characters. Shorten them.`;
  }
  if (NOT_ONE_LINE.test(stored)) {
    return 'Not saved: the words hold a line break or a control character. Write them in one line.';
  }
  if (TURNS_TEXT.test(stored)) {
    return 'Not saved: the words hold a hidden character that turns the direction of text. Leave it out.';
  }
  if (TAG.test(stored)) return 'Not saved: the words hold a hidden tag character. Leave it out.';
  // The joiners of a word and of an emoji stay.
  if (WITHOUT_SIGN.test(stored) || replaceUnseen(stored, () => '') !== stored) {
    return 'Not saved: the words hold a hidden character that shows nothing. Leave it out.';
  }
  return undefined;
}

function whyWrongRule({ day, timeOfDay, repeat, weekDays }: ReminderWish): string | undefined {
  if (!isRealDay(day)) return 'Not saved: this day does not exist.';
  if (!TIME_OF_DAY.test(timeOfDay)) {
    return 'Not saved: this time does not exist. A time is written as 09:00.';
  }
  if (!REPEATS.includes(repeat)) {
    return 'Not saved: a reminder repeats every day, week, month or year, or not at all.';
  }
  if (repeat === 'week' && !weekDays?.length) return 'Not saved: choose at least one weekday.';
  if (repeat !== 'week' && weekDays !== undefined) {
    return 'Not saved: weekdays go only with a reminder that repeats every week.';
  }
  if (weekDays?.some((weekDay) => ![1, 2, 3, 4, 5, 6, 7].includes(weekDay))) {
    return 'Not saved: a weekday is a number from 1 for Monday to 7 for Sunday.';
  }
  return undefined;
}

function isRealDay(day: string): boolean {
  // The calendar of the database has no year 0.
  if (!DAY.test(day) || day.startsWith('0000')) return false;
  const date = new Date(`${day}T00:00:00Z`);
  // A date takes the 30th of February for the 2nd of March.
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
}

function ruleOf({ day, timeOfDay, repeat, weekDays }: ReminderWish, timeZone: string) {
  const inOrder = weekDays && [...new Set(weekDays)].sort((one, other) => one - other);
  return { day, timeOfDay, timeZone, repeat, weekDays: inOrder ?? null };
}

function isSameRule(one: ReminderRule, other: ReminderRule): boolean {
  return (
    one.day === other.day &&
    one.timeOfDay === other.timeOfDay &&
    one.repeat === other.repeat &&
    one.weekDays?.join() === other.weekDays?.join()
  );
}

/**
 * The next time of the rule. It lies after now and after the newest time that came due, which can be
 * ahead when the clock was set back: the schedule claims no time before that one.
 */
function nextTime(
  rule: ReminderRule,
  { now, dueAt }: { now: Date; dueAt: Date | null },
): { time: Date } | ReminderRefusal {
  const after = dueAt !== null && dueAt > now ? dueAt : now;
  const time = firstTimeAfter(rule, after);
  if (time !== null) return { time };
  const afterWords = timeInWords(after, rule.timeZone);
  return wrongField(`Not saved: this time has passed. Choose one after ${afterWords}.`);
}

async function lockCount(client: PoolClient): Promise<void> {
  await client.query("select pg_advisory_xact_lock($1, hashtext(coalesce(current_schema(), '')))", [
    COUNT_LOCK,
  ]);
}

async function isFull(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query(
    `select count(*) >= ${NOT_ENDED_LIMIT} as "isFull" from reminders where ended_at is null`,
  );
  return rows[0].isFull;
}

function wrongField(sentence: string): ReminderRefusal {
  return { refused: 'wrong_field', sentence };
}

function notPossible(sentence: string): ReminderRefusal {
  return { refused: 'not_possible', sentence };
}
