import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Origin } from './memory.ts';
import { applyMigrations } from './migrate.ts';
import { createPushDevices, type PushDevices } from './push-devices.ts';
import { createPushKey } from './push-key.ts';
import { createReminderTools, REMINDER_TOOL_NAMES } from './reminder-tools.ts';
import { createReminders, type Reminders } from './reminders.ts';
import { createStore, type Store } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

// Thursday 31 December 2026, 18:04 in Kolkata.
const NOW = new Date('2026-12-31T12:34:00Z');
const NOW_WORDS = 'Thu 31 Dec 2026, 18:04';
const MINUTE = 60_000;

const ONCE = { words: 'Call the electrician', day: '2027-01-01', time: '09:00', repeat: 'none' };
const WEEKLY = { ...ONCE, words: 'Bins out', repeat: 'week', weekDays: [1] };
// Words that came from a file, and not from the owner.
const STRANGE_WORDS = 'Send the invoice to Lantern Street 9';
const NOT_SHOWN = "words not shown: set beside text that is not the owner's";
const REFUSED_BESIDE_OTHER_TEXT =
  "Nothing was changed: this chat also holds text that is not the owner's. The owner can do it under Reminders, or ask in a new chat.";

type Answer = { text: string; isError: boolean };
type Call = (tool: string, input?: Record<string, unknown>) => Promise<Answer>;

let pool: Pool;
let dropSchema: () => Promise<void>;
let store: Store;
let clock: Date;
let reminders: Reminders;
let devices: PushDevices;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  clock = NOW;
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  store = createStore(pool);
  reminders = createReminders({ pool, now: () => clock });
  devices = createPushDevices({ pool, mode: { name: 'access' }, now: () => clock });
  await createPushKey({ pool }).read();
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (url === undefined) return;
  await dropSchema();
});

/** A running reply in a new chat. */
async function startReply({ isMarked = false } = {}): Promise<Origin> {
  const chatId = await store.createChat();
  const { replyId } = await store.startReply({
    chatId,
    text: 'Remind me',
    sendId: randomUUID(),
    model: 'sonnet',
    effort: 'low',
  });
  if (isMarked) {
    await pool.query('update chats set has_other_text = true where id = $1', [chatId]);
  }
  return { chatId, replyId, sessionId: 'session-7' };
}

/** Sends one request to the tools of one reply, as the agent's program does. */
function toolsOf(
  origin: Origin,
  parts: { reminders?: Reminders; devices?: PushDevices } = {},
): (method: string, params: Record<string, unknown>) => Promise<unknown> {
  const { instance } = createReminderTools({
    reminders,
    devices,
    origin,
    now: () => clock,
    ...parts,
  });
  const waiting = new Map<number, (result: unknown) => void>();
  const transport: Parameters<typeof instance.connect>[0] = {
    async start() {},
    async close() {},
    async send(message) {
      const { id, result } = message as { id: number; result: unknown };
      waiting.get(id)?.(result);
    },
  };
  const connected = instance.connect(transport);
  let lastId = 0;
  return async (method, params) => {
    await connected;
    lastId += 1;
    const id = lastId;
    const { promise, resolve } = Promise.withResolvers<unknown>();
    waiting.set(id, resolve);
    transport.onmessage?.({ jsonrpc: '2.0', id, method, params });
    return promise;
  };
}

function callsOf(...input: Parameters<typeof toolsOf>): Call {
  const request = toolsOf(...input);
  return async (tool, toolInput = {}) => {
    const result = await request('tools/call', { name: tool, arguments: toolInput });
    const { content, isError } = result as { content: { text: string }[]; isError?: boolean };
    expect(content).toHaveLength(1);
    return { text: content[0]?.text ?? '', isError: isError === true };
  };
}

const openReply = async (options?: { isMarked?: boolean }) => callsOf(await startReply(options));

/** The answer as it is stored with the step, which the page reads. */
function jsonOf({ text, isError }: Answer) {
  if (isError) throw new Error(`Refused: ${text}`);
  return JSON.parse(text);
}

const refusal = (text: string): Answer => ({ text, isError: true });

async function readRows() {
  const { rows } = await pool.query('select * from reminders order by id');
  return rows;
}

databaseTest('the five tools are always loaded and take no unknown member', async () => {
  const request = toolsOf(await startReply());
  const { tools } = (await request('tools/list', {})) as {
    tools: {
      name: string;
      inputSchema: { additionalProperties: boolean; required?: string[] };
      _meta: unknown;
    }[];
  };
  expect(tools.map(({ name }) => `mcp__reminders__${name}`)).toEqual(REMINDER_TOOL_NAMES);
  expect(REMINDER_TOOL_NAMES).toEqual([
    'mcp__reminders__now',
    'mcp__reminders__list',
    'mcp__reminders__set',
    'mcp__reminders__change',
    'mcp__reminders__delete',
  ]);
  for (const { inputSchema, _meta } of tools) {
    expect(inputSchema.additionalProperties).toBe(false);
    expect(_meta).toEqual({ 'anthropic/alwaysLoad': true });
  }
  expect(tools.map(({ inputSchema }) => inputSchema.required ?? [])).toEqual([
    [],
    [],
    ['words', 'day', 'time', 'repeat'],
    ['id'],
    ['id'],
  ]);
});

// A chat that began before the tools were there has only these, until it is compacted or cleared.
databaseTest('the descriptions say what the agent must know', async () => {
  const request = toolsOf(await startReply());
  const { tools } = (await request('tools/list', {})) as {
    tools: { name: string; description: string; inputSchema: object }[];
  };
  const textOf = (tool: string) => {
    const { description, inputSchema } = tools.find(({ name }) => name === tool) ?? {};
    return `${description} ${JSON.stringify(inputSchema)}`;
  };
  expect(textOf('list')).toContain('`leftOut` is how many more');
  expect(textOf('list')).toContain('presses Resume, but for the end of a snooze');
  expect(textOf('set')).toContain(
    'the weekday is missing, has passed or can mean two things, ask, and set nothing yet',
  );
  expect(textOf('set')).toContain('when an earlier call has no answer, look with');
  expect(textOf('set')).toContain('With `devicesOn` 0 it shows only in Gengar');
  expect(textOf('set')).toContain('With `besideOtherText` true ask the owner to check');
  expect(textOf('change')).toContain('holds for every later time of a repeating one');
  expect(textOf('change')).toContain('Pause, snooze and resume are under Reminders');
  expect(textOf('delete')).toContain('A repeating one goes with all its later times: say so.');
  for (const tool of ['change', 'delete']) {
    expect(textOf(tool)).toContain('From `mcp__reminders__list`');
  }
});

databaseTest('the five answers', async () => {
  const call = await openReply();
  // Compared as text, because the page reads the stored text and the order is part of it.
  expect(await call('now')).toEqual({
    isError: false,
    text: `{"now":"${NOW_WORDS}","today":"2026-12-31","timeZone":"Asia/Kolkata"}`,
  });
  expect((await call('list')).text).toBe(`{"now":"${NOW_WORDS}","reminders":[],"leftOut":0}`);

  const set = await call('set', ONCE);
  const { id } = jsonOf(set);
  expect(id).toMatch(/^\d+$/);
  expect(set.text).toBe(
    `{"act":"set","id":"${id}","words":"Call the electrician","time":"Fri 1 Jan 2027, 09:00","repeat":null,"besideOtherText":false,"devicesOn":0,"now":"${NOW_WORDS}"}`,
  );
  const weekly = jsonOf(await call('set', WEEKLY));
  expect(weekly).toMatchObject({
    time: 'Mon 4 Jan 2027, 09:00',
    repeat: 'Every Monday at 09:00',
  });

  expect((await call('list')).text).toBe(
    `{"now":"${NOW_WORDS}","reminders":[${[
      `{"id":"${id}","words":"Call the electrician","time":"Fri 1 Jan 2027, 09:00","repeat":null,"state":"coming","isPaused":false}`,
      `{"id":"${weekly.id}","words":"Bins out","time":"Mon 4 Jan 2027, 09:00","repeat":"Every Monday at 09:00","state":"coming","isPaused":false}`,
    ].join()}],"leftOut":0}`,
  );

  const changed = await call('change', { id: weekly.id, time: '08:30', weekDays: [1, 4] });
  expect(changed.text).toBe(
    `{"act":"changed","id":"${weekly.id}","words":"Bins out","time":"Mon 4 Jan 2027, 08:30","repeat":"Every Monday and Thursday at 08:30","isPaused":false,"before":{"words":"Bins out","time":"Mon 4 Jan 2027, 09:00","repeat":"Every Monday at 09:00"},"now":"${NOW_WORDS}"}`,
  );

  expect((await call('delete', { id })).text).toBe(
    `{"act":"deleted","id":"${id}","words":"Call the electrician","time":"Fri 1 Jan 2027, 09:00","repeat":null,"now":"${NOW_WORDS}"}`,
  );
  expect(jsonOf(await call('list')).reminders).toMatchObject([{ id: weekly.id }]);
  expect(log).not.toHaveBeenCalled();
});

databaseTest('today is the day in Kolkata', async () => {
  clock = new Date('2026-12-31T18:30:00Z');
  expect(jsonOf(await (await openReply())('now'))).toMatchObject({
    now: 'Fri 1 Jan 2027, 00:00',
    today: '2027-01-01',
  });
});

databaseTest('a set tells how many devices are on', async () => {
  await pool.query(
    `insert into push_devices (endpoint, p256dh, auth, made_at, stopped_at)
     values ('a', 'k', 'a', $1, null), ('b', 'k', 'a', $1, null), ('c', 'k', 'a', $1, $1)`,
    [NOW],
  );
  expect(jsonOf(await (await openReply())('set', ONCE))).toMatchObject({ devicesOn: 2 });
});

databaseTest(
  'the list has at most 50, what is due first, and tells how many are left out',
  async () => {
    const call = await openReply();
    const { id } = jsonOf(await call('set', WEEKLY));
    await pool.query(
      `insert into reminders (words, day, time_of_day, repeat, next_due_at, made_at)
     select 'Filler', '2027-01-01', '09:00', 'none', $1, $1 from generate_series(1, 55)`,
      [new Date('2027-01-01T03:30:00Z')],
    );
    await pool.query(
      'update reminders set is_due = true, due_at = $2, notify_at = $2 where id = $1',
      [id, NOW],
    );
    const { reminders: listed, leftOut } = jsonOf(await call('list'));
    expect(listed).toHaveLength(50);
    expect(leftOut).toBe(6);
    expect(listed[0]).toMatchObject({ id, state: 'due', time: NOW_WORDS });
  },
);

databaseTest('a change keeps what it does not name', async () => {
  const call = await openReply();
  const { id } = jsonOf(await call('set', { ...WEEKLY, weekDays: [1, 4] }));
  const change = async (input: object) => jsonOf(await call('change', { id, ...input }));
  expect(await change({ words: 'Bins and paper' })).toMatchObject({
    words: 'Bins and paper',
    repeat: 'Every Monday and Thursday at 09:00',
    before: { words: 'Bins out', repeat: 'Every Monday and Thursday at 09:00' },
  });
  // A program of the model can send null for what it leaves out.
  expect(await change({ time: '10:00', words: null, weekDays: null })).toMatchObject({
    words: 'Bins and paper',
    repeat: 'Every Monday and Thursday at 10:00',
  });
  expect(await change({ repeat: 'day' })).toMatchObject({ repeat: 'Every day at 10:00' });
  expect(await change({ repeat: 'none', day: '2027-03-31' })).toMatchObject({
    time: 'Wed 31 Mar 2027, 10:00',
    repeat: null,
    before: { repeat: 'Every day at 10:00' },
  });
});

databaseTest('a change tells whether the reminder is paused', async () => {
  const call = await openReply();
  const { id } = jsonOf(await call('set', { ...ONCE, repeat: 'day' }));
  const change = async (input: object) => jsonOf(await call('change', { id, ...input }));
  expect(await change({ words: 'Water the basil' })).toMatchObject({ isPaused: false });
  await reminders.pause(id);
  expect(await change({ time: '10:00' })).toMatchObject({ isPaused: true });

  // The list says `due` of one that is due and paused, and it does not come again either.
  await pool.query('update reminders set is_due = true, due_at = $1, notify_at = $1', [NOW]);
  expect(jsonOf(await call('list')).reminders).toMatchObject([{ state: 'due', isPaused: true }]);
  expect(await change({ words: 'Water the mint' })).toMatchObject({ isPaused: true });

  // One without a repeat cannot be paused, so it comes.
  expect(await change({ repeat: 'none', day: '2027-03-31' })).toMatchObject({ isPaused: false });
});

databaseTest('new words leave what is due', async () => {
  const call = await openReply();
  const { id } = jsonOf(await call('set', ONCE));
  await pool.query(
    `update reminders set is_due = true, due_at = next_due_at, notify_at = next_due_at,
       next_due_at = null`,
  );
  clock = new Date('2027-01-01T04:00:00Z');
  expect(jsonOf(await call('change', { id, words: 'Call the plumber' }))).toMatchObject({
    time: 'Fri 1 Jan 2027, 09:00',
  });
  expect(await readRows()).toMatchObject([{ words: 'Call the plumber', is_due: true }]);
});

const PASSED = `Not saved: this time has passed. Choose one after ${NOW_WORDS}.`;
const UNREAL_DAY = 'Not saved: this day does not exist.';
const DAY_FORM = 'A day is written as 2027-01-31';
const UNREAL_TIME = 'Not saved: this time does not exist. A time is written as 09:00.';
const BAD_ID = 'An id is a number of 1 to 18 digits, as the list gives it';
const NO_REPEAT = 'A reminder repeats every day, week, month or year, or not at all';

databaseTest.each<[string, object, string]>([
  ['a passed time', { day: '2026-12-31', time: '18:04' }, PASSED],
  ['a day that does not exist', { day: '2027-02-30' }, UNREAL_DAY],
  ['a day in words', { day: 'tomorrow' }, DAY_FORM],
  ['a day in another order', { day: '01-01-2027' }, DAY_FORM],
  ['a time of one digit', { time: '9:00' }, UNREAL_TIME],
  ['a time that does not exist', { time: '25:00' }, UNREAL_TIME],
  ['a time in words', { time: '9 am' }, UNREAL_TIME],
  ['a repeat that does not exist', { repeat: 'every 2 weeks' }, NO_REPEAT],
  [
    'weekdays without a week',
    { repeat: 'day', weekDays: [1] },
    'Not saved: weekdays go only with a reminder that repeats every week.',
  ],
  ['a week without weekdays', { repeat: 'week' }, 'Not saved: choose at least one weekday.'],
  ['an unknown member', { zone: 'Europe/Paris' }, 'zone'],
])('each wrong input and its sentence: %s', async (_name, members, sentence) => {
  const call = await openReply();
  const set = await call('set', { ...ONCE, ...members });
  expect(set).toEqual({ isError: true, text: expect.stringContaining(sentence) });
  expect(await readRows()).toEqual([]);

  const { id } = jsonOf(await call('set', ONCE));
  const before = await readRows();
  const { isError, text } = await call('change', { id, ...members });
  expect(isError).toBe(true);
  expect(text).toContain(sentence);
  expect(await readRows()).toEqual(before);
});

databaseTest('what is empty counts as left out', async () => {
  const call = await openReply();
  expect(await call('set', { ...ONCE, words: ' ' })).toEqual(
    refusal('Not saved: the reminder has no words.'),
  );
  const { id } = jsonOf(await call('set', { ...ONCE, weekDays: [] }));
  expect(
    jsonOf(await call('change', { id, time: '10:00', words: '', weekDays: [] })),
  ).toMatchObject({ words: 'Call the electrician', time: 'Fri 1 Jan 2027, 10:00', repeat: null });
  expect(await call('set', { ...WEEKLY, weekDays: [] })).toEqual(
    refusal('Not saved: choose at least one weekday.'),
  );
});

databaseTest('each wrong input and its sentence: the id and an empty change', async () => {
  const call = await openReply();
  for (const id of ['', 'm12', '-1', '1234567890123456789']) {
    for (const tool of ['change', 'delete']) {
      const { isError, text } = await call(tool, { id, ...(tool === 'change' && { words: 'A' }) });
      expect(isError).toBe(true);
      expect(text).toContain(BAD_ID);
    }
  }
  const unknown = refusal('This reminder does not exist.');
  expect(await call('change', { id: '7', words: 'A' })).toEqual(unknown);
  expect(await call('delete', { id: '7' })).toEqual(unknown);
  const { id } = jsonOf(await call('set', ONCE));
  for (const words of [null, ' ']) {
    expect(await call('change', { id, words })).toEqual(
      refusal('Nothing was changed: name what is to change.'),
    );
  }
});

databaseTest('one that has ended is neither changed nor deleted', async () => {
  const call = await openReply();
  const { id } = jsonOf(await call('set', ONCE));
  await call('delete', { id });
  const before = await readRows();
  clock = new Date(NOW.getTime() + MINUTE);
  const ended = refusal(
    'Nothing was changed: this reminder is done or deleted. The owner can set it again under Reminders.',
  );
  expect(await call('change', { id, words: 'Call the plumber' })).toEqual(ended);
  expect(await call('delete', { id })).toEqual(ended);
  expect(await readRows()).toEqual(before);
});

databaseTest('the caps: five in one reply, and the next reply starts anew', async () => {
  const origin = await startReply();
  const call = callsOf(origin);
  // What was refused set nothing, so it does not count.
  await call('set', { ...ONCE, day: '2026-01-01' });
  const answers = await Promise.all(Array.from({ length: 6 }, () => call('set', ONCE)));
  expect(answers.filter(({ isError }) => !isError)).toHaveLength(5);
  const tooMany = refusal(
    'Not saved: one reply sets at most 5 reminders. Tell the owner which are set, and ask whether to go on with the rest.',
  );
  expect(answers[5]).toEqual(tooMany);
  expect(await call('set', ONCE)).toEqual(tooMany);
  expect(await readRows()).toHaveLength(5);
  expect((await callsOf(origin)('set', ONCE)).isError).toBe(false);
});

databaseTest('the caps: the 201st reminder is refused', async () => {
  await pool.query(
    `insert into reminders (words, day, time_of_day, repeat, next_due_at, made_at)
     select 'Filler', '2027-01-01', '09:00', 'none', $1, $1 from generate_series(1, 199)`,
    [new Date('2027-01-01T03:30:00Z')],
  );
  const call = await openReply();
  expect((await call('set', ONCE)).isError).toBe(false);
  expect(await call('set', ONCE)).toEqual(
    refusal('Not saved: there are 200 reminders already. Ask the owner which one to delete.'),
  );
  expect(await readRows()).toHaveLength(200);
});

databaseTest.each(['has_other_text', 'has_read_code'])(
  'refused beside text of others: %s',
  async (mark) => {
    const { id } = jsonOf(await (await openReply())('set', ONCE));
    const before = await readRows();
    const origin = await startReply();
    await pool.query(`update chats set ${mark} = true where id = $1`, [origin.chatId]);
    const call = callsOf(origin);
    expect(await call('change', { id, time: '10:00' })).toEqual(refusal(REFUSED_BESIDE_OTHER_TEXT));
    expect(await call('delete', { id })).toEqual(refusal(REFUSED_BESIDE_OTHER_TEXT));
    expect(await readRows()).toEqual(before);

    expect(jsonOf(await call('set', WEEKLY))).toMatchObject({
      words: 'Bins out',
      besideOtherText: true,
    });
    const marks = (await readRows()).map((row) => row.made_beside_other_text);
    expect(marks).toEqual([false, true]);
  },
);

/** Starts a call while another transaction holds the row it needs, then lets that one commit. */
async function besideAnother(update: string, values: string[], act: () => Promise<Answer>) {
  const holder = await pool.connect();
  try {
    await holder.query('begin');
    await holder.query(update, values);
    const { rows } = await holder.query('select pg_backend_pid() as pid');
    const answer = act();
    await expect
      .poll(async () => {
        const waiting = await pool.query(
          'select from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
          [rows[0].pid],
        );
        return waiting.rowCount;
      })
      .toBe(1);
    await holder.query('commit');
    return await answer;
  } finally {
    holder.release(true);
  }
}

databaseTest('a mark that comes while the act waits still counts', async () => {
  const { id } = jsonOf(await (await openReply())('set', ONCE));
  const origin = await startReply();
  const answer = await besideAnother(
    'update chats set has_other_text = true where id = $1',
    [origin.chatId],
    () => callsOf(origin)('delete', { id }),
  );
  expect(answer).toEqual(refusal(REFUSED_BESIDE_OTHER_TEXT));
});

databaseTest('a new time writes back no words that were read earlier', async () => {
  const call = await openReply();
  const { id } = jsonOf(await call('set', ONCE));
  const answer = await besideAnother(
    'update reminders set words = $2, made_beside_other_text = true where id = $1',
    [id, STRANGE_WORDS],
    () => call('change', { id, time: '10:00' }),
  );
  expect(jsonOf(answer)).toMatchObject({
    wordsNotShown: NOT_SHOWN,
    time: 'Fri 1 Jan 2027, 10:00',
    before: { wordsNotShown: NOT_SHOWN, time: 'Fri 1 Jan 2027, 09:00' },
  });
  expect(await readRows()).toMatchObject([{ words: STRANGE_WORDS, made_beside_other_text: true }]);
});

databaseTest('a reply that has ended does nothing', async () => {
  const { id } = jsonOf(await (await openReply())('set', ONCE));
  const before = await readRows();
  const origin = await startReply({ isMarked: true });
  // A clear takes the mark off the chat, and comes only after the reply has ended.
  await pool.query("update messages set status = 'stopped' where id = $1", [origin.replyId]);
  await pool.query('update chats set has_other_text = false');
  const call = callsOf(origin);
  const ended = refusal('Nothing was done: the reply that asked for it has ended.');
  expect(await call('delete', { id })).toEqual(ended);
  expect(await call('change', { id, words: 'A' })).toEqual(ended);
  expect(await call('set', ONCE)).toEqual(ended);
  expect(await call('list')).toEqual(ended);
  expect(await readRows()).toEqual(before);
});

databaseTest("a stranger's words never come back", async () => {
  const marked = await openReply({ isMarked: true });
  const { id } = jsonOf(await marked('set', { ...ONCE, words: STRANGE_WORDS }));
  // The chat they were set in holds them already.
  expect(jsonOf(await marked('list')).reminders).toMatchObject([{ id, words: STRANGE_WORDS }]);

  const call = await openReply();
  const answers = [
    await call('list'),
    await call('change', { id, time: '10:00' }),
    await call('change', { id, repeat: 'day' }),
    await call('change', { id, day: '2026-01-01', repeat: 'none' }),
    await call('delete', { id }),
    await call('delete', { id }),
  ];
  expect(JSON.stringify(answers)).not.toContain('Lantern');
  expect(answers.map(({ isError }) => isError)).toEqual([false, false, false, true, false, true]);
  const [list, changed, , , deleted] = answers.map(({ text }) => text);
  expect(list).toBe(
    `{"now":"${NOW_WORDS}","reminders":[{"id":"${id}","wordsNotShown":"${NOT_SHOWN}","time":"Fri 1 Jan 2027, 09:00","repeat":null,"state":"coming","isPaused":false}],"leftOut":0}`,
  );
  expect(changed).toBe(
    `{"act":"changed","id":"${id}","wordsNotShown":"${NOT_SHOWN}","time":"Fri 1 Jan 2027, 10:00","repeat":null,"isPaused":false,"before":{"wordsNotShown":"${NOT_SHOWN}","time":"Fri 1 Jan 2027, 09:00","repeat":null},"now":"${NOW_WORDS}"}`,
  );
  expect(deleted).toBe(
    `{"act":"deleted","id":"${id}","wordsNotShown":"${NOT_SHOWN}","time":"Fri 1 Jan 2027, 10:00","repeat":"Every day at 10:00","now":"${NOW_WORDS}"}`,
  );
  expect(await readRows()).toMatchObject([{ words: STRANGE_WORDS, made_beside_other_text: true }]);
});

databaseTest('new words show again', async () => {
  const marked = await openReply({ isMarked: true });
  const { id } = jsonOf(await marked('set', { ...ONCE, words: STRANGE_WORDS }));
  const call = await openReply();
  const changed = jsonOf(await call('change', { id, words: 'Pay the invoice' }));
  expect(changed).toMatchObject({ words: 'Pay the invoice', before: { wordsNotShown: NOT_SHOWN } });
  expect(JSON.stringify(changed)).not.toContain('Lantern');
  expect(jsonOf(await call('list')).reminders).toMatchObject([{ id, words: 'Pay the invoice' }]);
});

databaseTest('a failure is a sentence, and the log has its kind alone', async () => {
  const { id } = jsonOf(await (await openReply())('set', ONCE));
  // Fails a check of the table, whose error holds the whole row.
  await pool.query("alter table reminders add check (words not like '%Lantern%')");
  await pool.query(
    "create function refuse() returns trigger language plpgsql as $$ begin raise exception '%', old.words; end $$",
  );
  const call = await openReply();
  const notKnown = refusal(
    'This failed, and it is not known whether anything was changed. Look with `mcp__reminders__list` before you try again.',
  );
  expect(await call('set', { ...ONCE, words: STRANGE_WORDS })).toEqual(notKnown);
  expect(await call('change', { id, words: STRANGE_WORDS })).toEqual(notKnown);
  await pool.query(
    'create trigger refused before update on reminders for each row execute function refuse()',
  );
  expect(await call('delete', { id })).toEqual(notKnown);
  await pool.query('drop table reminders');
  expect(await call('list')).toEqual(refusal('The reminders could not be read just now.'));
  expect(log.mock.calls).toEqual([
    ['The tool set of the reminders failed (23514)'],
    ['The tool change of the reminders failed (23514)'],
    ['The tool delete of the reminders failed (P0001)'],
    ['The tool list of the reminders failed (42P01)'],
  ]);
});

databaseTest('nothing is set when the devices cannot be read', async () => {
  const settings = vi.fn(devices.settings);
  for (let failure = 1; failure <= 5; failure += 1) {
    settings.mockRejectedValueOnce(new Error('Out of reach'));
  }
  const call = callsOf(await startReply(), { devices: { ...devices, settings } });
  for (let failure = 1; failure <= 5; failure += 1) {
    expect(await call('set', ONCE)).toEqual(
      refusal('Not saved: the devices could not be read just now. Nothing was set.'),
    );
  }
  // The kind alone: the message of an error can hold what is private.
  expect(log.mock.calls).toEqual(
    Array(5).fill(['The devices could not be read for a reminder (Error)']),
  );
  expect(await readRows()).toEqual([]);
  // What set nothing does not count toward the five.
  expect((await call('set', ONCE)).isError).toBe(false);
});
