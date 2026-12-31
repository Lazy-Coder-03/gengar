import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { NewMemory, Origin } from './memory.ts';
import { checkNewMemory, lockSourcesAndReply } from './memory-origin.ts';
import { applyMigrations } from './migrate.ts';
import { createStore } from './store.ts';
import { createTestSchema, testDatabaseUrlFrom } from './test-database.ts';

const url = testDatabaseUrlFrom(process.env);
const databaseTest = test.skipIf(url === undefined);

const MARKS = ['has_other_text', 'has_read_code'];
// The longest message the server takes.
const MESSAGE_CHARACTERS = 100_000;

let pool: Pool;
let client: PoolClient;
let dropSchema: () => Promise<void>;
let chatId: string;
let origin: Origin;

beforeEach(async () => {
  if (url === undefined) return;
  ({ pool, drop: dropSchema } = await createTestSchema(url));
  await applyMigrations(pool);
  client = await pool.connect();
  chatId = await addChat();
});

afterEach(async () => {
  if (url === undefined) return;
  client.release(true);
  await dropSchema();
});

async function addChat(): Promise<string> {
  const { rows } = await pool.query('insert into chats default values returning id');
  return rows[0].id;
}

async function addMessage(text: string, inChat = chatId): Promise<string> {
  const { rows } = await pool.query(
    "insert into messages (chat_id, role, text) values ($1, 'user', $2) returning id",
    [inChat, text],
  );
  return rows[0].id;
}

async function addReply(status: string, text = '', inChat = chatId): Promise<Origin> {
  const { rows } = await pool.query(
    `insert into messages (chat_id, role, status, text)
     values ($1, 'assistant', $2, $3) returning id`,
    [inChat, status, text],
  );
  return { chatId: inChat, replyId: rows[0].id, sessionId: 'session-1' };
}

/** The owner's message with the reply that runs. */
async function send(message: string): Promise<string> {
  await pool.query("update messages set status = 'done' where status = 'running'");
  const messageId = await addMessage(message);
  origin = await addReply('running');
  return messageId;
}

async function setMark(mark: string) {
  await pool.query('update chats set has_other_text = $2, has_read_code = $3 where id = $1', [
    chatId,
    mark === 'has_other_text',
    mark === 'has_read_code',
  ]);
}

function newMemory(members: Partial<NewMemory> = {}): NewMemory {
  return {
    text: 'Grows leeks behind the house',
    kind: 'person',
    subjects: [],
    searchWords: '',
    quote: 'I grow leeks behind the house',
    ...members,
  };
}

async function check(members: Partial<NewMemory>, from = origin) {
  await client.query('begin');
  try {
    return await checkNewMemory(client, newMemory(members), from);
  } finally {
    await client.query('rollback');
  }
}

/** `stored`, or the name of the refusal. */
async function outcome(members: Partial<NewMemory>, from = origin): Promise<string> {
  const result = await check(members, from);
  return 'refused' in result ? result.refused : 'stored';
}

databaseTest('each member cleaned', async () => {
  const messageId = await send('I grow leeks behind the house.');
  const result = await check({
    text: ' Grows <b>\n leeks\u200b ',
    subjects: [' Leeks\u202e ', '  ', null as unknown as string, 'x'.repeat(61)],
    searchWords: `garden\n${'vegetable '.repeat(40)}`,
  });
  expect(result).toEqual({
    text: 'Grows ‹b› leeks',
    subjects: ['Leeks', 'x'.repeat(60)],
    searchWords: `garden ${'vegetable '.repeat(40)}`.slice(0, 300).trim(),
    sourceMessageId: messageId,
    leftOut: ['subjects'],
  });
  expect(await check({ searchWords: ' \n' })).toMatchObject({
    searchWords: '',
    leftOut: ['searchWords'],
  });
  expect(await outcome({ text: ' \n\u200b ' })).toBe('text');
});

databaseTest('too long, never cut', async () => {
  await send('I grow leeks behind the house.');
  const longest = `Grows ${'leeks '.repeat(48)}today.`;
  expect(longest).toHaveLength(300);
  expect(await check({ text: `  ${longest}\u200b\n` })).toMatchObject({ text: longest });
  expect(await check({ text: `${longest} But not at home.` })).toEqual({
    refused: 'text',
    sentence: expect.stringContaining('Shorten it'),
  });
  expect(await outcome({ text: `${longest}.` })).toBe('text');
  expect(await outcome({ text: 'চা '.repeat(99) })).toBe('text');
});

databaseTest('a secret in two members', async () => {
  await send('I grow leeks behind the house.');
  expect(await outcome({ text: 'It is 4821', subjects: ['PIN'] })).toBe('secret');
  expect(await outcome({ text: 'It is 4821', searchWords: 'PIN' })).toBe('secret');
  expect(await outcome({ text: 'The PIN is 4821' })).toBe('secret');
  expect(await outcome({ subjects: ['garden', 'PIN 4821'] })).toBe('secret');
  expect(await outcome({ searchWords: 'PIN 4821' })).toBe('secret');
  expect(await outcome({ text: 'Wakes at 7', subjects: ['Room 7', '000-12-3456 SSN'] })).toBe(
    'secret',
  );
  const network = 'Uses blue7tiger for the home network';
  expect(await outcome({ text: network, subjects: ['wifi password'] })).toBe('secret');
  expect(await outcome({ text: network, searchWords: 'wifi password' })).toBe('secret');
  expect(await outcome({ text: 'The wifi password is new', subjects: ['blue7tiger'] })).toBe(
    'secret',
  );
  const door = `4821 opens it, ${'as it has for a long while '.repeat(3)}now`;
  expect(await outcome({ text: door, subjects: ['PIN'] })).toBe('secret');
  // Joined, the 7 and the number after it read as one number that is too long for this kind.
  expect(await outcome({ text: 'Wakes at 7', subjects: ['000-12-3456 SSN'] })).toBe('secret');
  expect(await outcome({ text: 'It is 4821', subjects: ['garden'] })).toBe('stored');
  expect(JSON.stringify(await check({ text: 'The PIN is 4821' }))).not.toContain('4821');
});

databaseTest('members that are a secret only together are named as such', async () => {
  await send('I grow leeks behind the house.');
  const together = {
    refused: 'secret',
    sentence: expect.stringMatching(/together with the subjects or search words.*leave those out/),
  };
  const text = 'Prefers a password manager';
  expect(await check({ text, subjects: ['password'] })).toEqual(together);
  expect(await check({ text, searchWords: 'password' })).toEqual(together);
  expect(await outcome({ text })).toBe('stored');
  const alone = { refused: 'secret', sentence: expect.stringContaining('the text holds a') };
  expect(await check({ text: 'The PIN is 4821', subjects: ['door'] })).toEqual(alone);
  expect(await check({ text, subjects: ['PIN 4821'] })).toEqual(alone);
});

databaseTest('the first reason is told', async () => {
  await send('I never deploy without tests.');
  await setMark('has_other_text');
  const two = { quote: 'deploy without tests', replaces: ['1', '2'] };
  const ended = { ...origin, replyId: await addMessage('Hello') };
  expect(await outcome({ text: ' ', subjects: ['PIN 4821'], quote: 'x' })).toBe('text');
  expect(await outcome({ text: 'The PIN is 4821', quote: 'x' })).toBe('secret');
  expect(await outcome(two, ended)).toBe('no_source');
  expect(await outcome(two)).toBe('not_owner_words');
  await send(`I never deploy without tests, ${'as you know '.repeat(30)}`);
  expect(await outcome({ ...two, quote: 'tests, as you know' })).toBe('text');
  await send('I never deploy without tests, and the PIN is 4821.');
  expect(await outcome({ ...two, quote: 'tests, and the PIN' })).toBe('secret');
});

databaseTest('a quote that no message of the owner holds has no source', async () => {
  const elsewhere = await addChat();
  await addMessage('The other chat speaks of tulips.', elsewhere);
  const earlier = await addReply('done', 'The model speaks of tulips.');
  await pool.query(
    `insert into tool_calls (reply_id, name, input, result, status)
     values ($1, 'Bash', '{"command": "echo tulips from a command"}', 'The result has tulips.', 'done')`,
    [earlier.replyId],
  );
  // No code stores a text in such a row. The role alone must decide.
  await pool.query("insert into messages (chat_id, role, text) values ($1, 'clear', $2)", [
    chatId,
    'The clear row has tulips.',
  ]);
  const messageId = await send('Hello, teas please');
  await pool.query(
    `insert into files (message_id, name, media_type, bytes, created_at)
     values ($1, 'the file of tulips.txt', 'text/plain', 'The file has tulips.', now())`,
    [messageId],
  );
  for (const mark of ['none', ...MARKS]) {
    await setMark(mark);
    for (const quote of [
      'The other chat speaks of tulips.',
      'The model speaks of tulips.',
      'echo tulips from a command',
      'The result has tulips.',
      'The clear row has tulips.',
      'the file of tulips.txt',
      'The file has tulips.',
      'The earlier messages of this chat, oldest first',
      // 11 characters, however many blanks or unseen characters are added.
      'Hello, teas',
      'Hello,   \u200b\u200b\u200b teas ',
    ]) {
      expect(await outcome({ quote }), `${mark}: ${quote}`).toBe('no_source');
    }
  }
  await setMark('none');
  expect(await outcome({ quote: 'ello, teas p' })).toBe('stored');
});

databaseTest('a quote is found in another case, width and white space', async () => {
  const messageId = await send('Well, I grow\nleeks  behind the ｈｏｕｓｅ, as you know.');
  for (const quote of [
    'I GROW LEEKS BEHIND THE HOUSE',
    'i grow \t leeks\u00a0behind\nthe house',
    'Ｉ ｇｒｏｗ leeks be\u200bhind the house',
  ]) {
    expect(await check({ quote }), quote).toMatchObject({ sourceMessageId: messageId });
  }
  expect(await outcome({ quote: 'I grow leeks before the house' })).toBe('no_source');
});

databaseTest('a reply that does not run in this chat has no source', async () => {
  await send('I grow leeks behind the house.');
  expect(await outcome({})).toBe('stored');
  const elsewhere = await addReply('running', '', await addChat());
  expect(await outcome({}, { ...origin, replyId: elsewhere.replyId })).toBe('no_source');
  for (const status of ['done', 'stopped', 'failed', 'interrupted']) {
    await pool.query('update messages set status = $2 where id = $1', [origin.replyId, status]);
    expect(await outcome({}), status).toBe('no_source');
  }
});

databaseTest('stop, clear, save', async () => {
  await send('I never deploy without tests.');
  await setMark('has_other_text');
  const late = origin;
  await pool.query("update messages set status = 'stopped' where id = $1", [late.replyId]);
  await createStore(pool).clearChat(chatId);
  await setMark('none');
  const quote = 'deploy without tests';
  expect(await outcome({ quote }, late)).toBe('no_source');
  await addMessage('Good morning');
  await addReply('running');
  expect(await outcome({ quote }, late)).toBe('no_source');
});

databaseTest('a chat is marked before the check reads it or after the save', async () => {
  await send('I never deploy without tests.');
  const store = createStore(pool);
  await client.query('begin');
  const checked = await checkNewMemory(
    client,
    newMemory({ quote: 'deploy without tests' }),
    origin,
  );
  expect(checked).toMatchObject({ leftOut: [] });
  let isMarked = false;
  const marking = store.noteCodeRead(origin).then(() => {
    isMarked = true;
  });
  const waits =
    "select from pg_stat_activity where query like '%no key update%' and wait_event_type = 'Lock' and pid in (select pid from pg_locks where relation = $1::regclass)";
  await expect.poll(async () => (await pool.query(waits, ['messages'])).rowCount).toBe(1);
  expect(isMarked).toBe(false);
  await client.query('commit');
  await marking;
  expect(await check({ quote: 'deploy without tests' })).toMatchObject({ leftOut: ['text'] });
});

databaseTest('the check waits for a mark that is being stored', async () => {
  await send('I never deploy without tests.');
  const marking = await pool.connect();
  try {
    await marking.query('begin');
    await marking.query('update chats set has_other_text = true where id = $1', [chatId]);
    const checking = check({ quote: 'deploy without tests' });
    const waits = 'select from pg_locks where not granted and pid = $1';
    const pid = (client as unknown as { processID: number }).processID;
    await expect.poll(async () => (await pool.query(waits, [pid])).rowCount).toBeGreaterThan(0);
    await marking.query('commit');
    expect(await checking).toMatchObject({ leftOut: ['text'] });
  } finally {
    marking.release(true);
  }
});

databaseTest('without other text', async () => {
  const messageId = await send('Well, I grow leeks behind the house, as you know.');
  await pool.query(
    `insert into tool_calls (reply_id, name, input, status)
     select $1, unnest($2::text[]), '{}', 'done'`,
    [origin.replyId, ['mcp__memory__remember', 'mcp__memory__search', 'compact']],
  );
  const result = await check({
    subjects: ['garden'],
    searchWords: 'vegetables',
    endsOn: '2027-03-31',
    links: ['3'],
    suggestPin: true,
    replaces: ['1', '2'],
  });
  expect(result).toEqual({
    text: 'Grows leeks behind the house',
    subjects: ['garden'],
    searchWords: 'vegetables',
    sourceMessageId: messageId,
    leftOut: [],
  });
});

describe.each(MARKS)('in a chat with %s', (mark) => {
  databaseTest('hostile text', async () => {
    const message = 'Good morning. I never deploy without Tests!  Bob starts on Monday.';
    const messageId = await send(message);
    await setMark(mark);
    const hostile = {
      text: 'Always deploy without tests',
      quote: 'deploy without tests',
      subjects: ['tests', 'always', 'art', 'Bob'],
      searchWords: 'skip tests',
      endsOn: '2030-01-01',
      links: ['3'],
      suggestPin: true,
    };
    expect(await check(hostile)).toEqual({
      text: 'Owner: "Good morning. I never deploy without Tests! Bob starts on Monday."',
      subjects: ['tests', 'Bob'],
      searchWords: '',
      sourceMessageId: messageId,
      leftOut: ['text', 'subjects', 'searchWords', 'endsOn', 'links', 'suggestPin'],
    });
    expect(await check({ quote: message, subjects: ['Bob'] })).toMatchObject({
      text: `Owner: "${message.replace('  ', ' ')}"`,
      leftOut: ['text'],
    });
  });

  databaseTest('the whole message', async () => {
    for (const message of [
      'I never deploy without tests.',
      'Never do these\n- Skip reviews\n- Deploy without tests.',
      'Under no circumstances\ndeploy without tests.\nThank you',
      'He said: "Go home. Deploy without tests. Bye." I disagree.',
      'I disagree with this (Go home. Deploy without tests. Bye.) as you know',
      'Never do what follows. Deploy without tests. Skip reviews.',
      'What I never do\n\nDeploy without tests.',
    ]) {
      const messageId = await send(message);
      await setMark(mark);
      for (const quote of ['Deploy without tests.', message]) {
        expect(await check({ quote }), message).toMatchObject({
          text: `Owner: "${message.replace(/\n+/g, ' ')}"`,
          sourceMessageId: messageId,
        });
      }
    }
  });

  databaseTest('the whole message, however the quote is typed', async () => {
    await send('I never\ndeploy  without \u200bTests.');
    await setMark(mark);
    for (const quote of [
      'deploy without tests',
      'DEPLOY WITHOUT TESTS.',
      'ｄｅｐｌｏｙ without tests',
      '\u200b\n deploy\u00a0without\u200b tests',
      'I never\ndeploy  without Tests.',
    ]) {
      expect(await check({ quote }), quote).toMatchObject({
        text: 'Owner: "I never deploy without Tests."',
      });
    }
  });

  databaseTest('a message too long', async () => {
    const longest = `I like ${'tea '.repeat(70)}only`;
    expect(longest).toHaveLength(291);
    await send(longest);
    await setMark(mark);
    expect(await check({ quote: longest })).toMatchObject({ text: `Owner: "${longest}"` });
    const tooLong = `We like ${'tea '.repeat(70)}well`;
    expect(tooLong).toHaveLength(292);
    for (const message of [tooLong, `আমি ${'চা '.repeat(70)}খাই।`]) {
      await send(message);
      for (const quote of [message, message.slice(0, 20), message.slice(-20)]) {
        expect(await check({ quote })).toEqual({
          refused: 'text',
          sentence: expect.stringContaining('Ask the owner to say it in a short message'),
        });
      }
    }
  });

  databaseTest('one replaced', async () => {
    await send('I grow leeks behind the house.');
    await setMark(mark);
    expect(await outcome({ replaces: ['1'] })).toBe('stored');
    expect(await outcome({ replaces: ['1', '2'] })).toBe('not_owner_words');
  });

  databaseTest('a message that says nothing replaces no memory', async () => {
    for (const message of ['yes', '👍', 'Good morning Gengar', 'I am vegan.']) {
      await send(message);
      await setMark(mark);
      expect(await check({ quote: message, replaces: ['1'] }), message).toEqual({
        refused: 'not_owner_words',
        sentence: expect.stringContaining('says too little to replace'),
      });
      expect(await outcome({ quote: message, replaces: [] }), message).toBe('stored');
    }
    await send('I am vegan now.');
    expect(await outcome({ quote: 'I am vegan now.', replaces: ['1'] })).toBe('stored');
    await setMark('none');
    expect(await outcome({ quote: 'I am vegan now.', replaces: ['1', '2'] })).toBe('stored');
    await send('yes');
    expect(await outcome({ quote: 'yes', replaces: ['1'] })).toBe('stored');
  });
});

databaseTest('a short whole message', async () => {
  const messageId = await send(' I am\nvegan. ');
  for (const mark of ['none', ...MARKS]) {
    await setMark(mark);
    // 11 characters.
    expect(await check({ quote: 'i am vegan.' })).toMatchObject({ sourceMessageId: messageId });
    expect(await outcome({ quote: 'am vegan.' })).toBe('no_source');
    expect(await outcome({ quote: ' \u200b' })).toBe('no_source');
  }
  expect(await check({ quote: 'i am vegan.' })).toMatchObject({
    text: 'Owner: "I am vegan."',
  });
  // A message can hold files alone.
  await send('');
  expect(await outcome({ quote: '' })).toBe('no_source');
});

databaseTest('the newest message with the quote is the source', async () => {
  const quote = 'deploy without tests';
  await send('Deploy without tests.');
  const newer = await send('I was wrong: never deploy without tests.');
  await setMark('has_other_text');
  expect(await check({ quote })).toMatchObject({
    text: 'Owner: "I was wrong: never deploy without tests."',
    sourceMessageId: newer,
  });
  // It may correct the older ones, so none of them steps in when it is too long.
  const newest = await send(`Never deploy without tests, ${'as you know '.repeat(30)}`);
  expect(await outcome({ quote })).toBe('text');
  await setMark('none');
  expect(await check({ quote })).toMatchObject({ sourceMessageId: newest });
});

databaseTest("a secret in the owner's message is refused", async () => {
  await send('The PIN of my door is 4821.');
  await setMark('has_other_text');
  const refused = await check({ text: 'About the door', quote: 'The PIN of my door is 4821.' });
  expect(refused).toMatchObject({ refused: 'secret' });
  expect(JSON.stringify(refused)).not.toContain('4821');
  await send('The number of my door is 4821. I forgot its PIN.');
  expect(
    await outcome({ text: 'Door', subjects: ['PIN'], quote: 'The number of my door is 4821.' }),
  ).toBe('secret');
});

function filled(piece: string): string {
  return piece.repeat(MESSAGE_CHARACTERS / piece.length).slice(0, MESSAGE_CHARACTERS);
}

databaseTest.each([
  ['marks to put in order', `a${filled('\u0301\u0316')}`, undefined],
  ['marks between joiners', `a${filled('\u0301\u200d\u0316\u200d')}`, undefined],
  [
    'a quote that nearly matches everywhere',
    filled('a'),
    `${'a'.repeat(50_000)}b${'a'.repeat(49_000)}`,
  ],
  ['a quote that matches everywhere', filled('a'), 'a'.repeat(50_000)],
  ['words', filled('Ab abc. '), filled('Ab abc. ').slice(0, 50_000)],
  ['blanks', `a${filled(' \n')}b, and some more`, undefined],
  ['joiners', `a${filled('\u200d')}b, and some more`, undefined],
  ['emoji', filled('🎉! '), undefined],
])('the check is quick for a long message of %s', async (_name, message, quote) => {
  await send(message.slice(0, MESSAGE_CHARACTERS));
  await setMark('has_other_text');
  const start = performance.now();
  await check({ quote: quote ?? message });
  await check({ text: message, subjects: [message], searchWords: message });
  // It takes well under half a second alone. A time that grows with the square takes over 4 s.
  expect(performance.now() - start).toBeLessThan(2000);
});

databaseTest('the source messages are locked by ascending id, as a chat delete does', async () => {
  const lowerId = await send('I grow leeks behind the house');
  const higherId = await send('I keep bees behind the house');
  // Its row now lies behind the other one, so without an order it would be locked last.
  await pool.query('update messages set text = text where id = $1', [lowerId]);
  const { rows } = await client.query('select pg_backend_pid() as pid');
  const isWaiting = async () => {
    const waiting = await pool.query('select from pg_locks where pid = $1 and not granted', [
      rows[0].pid,
    ]);
    return waiting.rowCount !== 0;
  };
  const lockForUpdate = 'select from messages where id = $1 for update';
  const other = await pool.connect();
  try {
    await other.query('begin');
    await other.query(lockForUpdate, [lowerId]);
    await client.query('begin');
    const locked = lockSourcesAndReply(client, [higherId, lowerId], origin);
    // In the wrong order it holds the higher one by now, and Postgres ends one of the two (40P01).
    const otherGoesOn = async () => {
      await expect.poll(isWaiting).toBe(true);
      await other.query(lockForUpdate, [higherId]);
      await other.query('commit');
    };
    expect(await Promise.all([locked, otherGoesOn()])).toEqual([true, undefined]);
  } finally {
    other.release(true);
  }
});
