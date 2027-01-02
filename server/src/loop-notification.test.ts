import { expect, test } from 'vitest';
import { type LoopToTell, notificationForLoop, type TellKind } from './loop-notification.ts';
import { type ShownState, stateInWords } from './loop-words.ts';
import { sealedMessage } from './push-message.ts';
import { notificationFor } from './reminder-notification.ts';
import { createStandInDevice } from './stand-in-push-service.ts';

const ADDRESS = 'https://gengar.example.com';
const ZONE = 'Asia/Kolkata';
const KINDS: TellKind[] = ['said', 'waits', 'limit', 'ended', 'paused'];

const loop: LoopToTell = {
  id: '7',
  name: 'Free disk space',
  runId: '31',
  words: 'Disk C is nearly full',
  lastDay: '2027-01-31',
  stateLine: 'At its limit of $5.00. Goes on Mon 1 Feb 2027.',
  madeBesideOtherText: false,
};
const shown = { hideWords: false };
const hidden = { hideWords: true };

/** What the device reads, once sealed and opened again. */
function opened(kind: TellKind, change: Partial<LoopToTell> = {}, settings = shown) {
  const device = createStandInDevice();
  const { payload } = notificationForLoop(kind, { ...loop, ...change }, settings, ADDRESS);
  const { web_push: mark, notification } = JSON.parse(device.open(sealedMessage(payload, device)));
  expect(mark).toBe(8030);
  return notification;
}

const tag = expect.stringMatching(/^[\w-]{32}$/);
const ofLoop = { navigate: `${ADDRESS}/loops/7`, tag };
const ofRun = { navigate: `${ADDRESS}/loops/7/31`, tag };

test('said', () => {
  const title = 'Loop: Free disk space';
  expect(opened('said')).toEqual({ ...ofRun, title, body: 'Disk C is nearly full' });
  // Such a run ended without the call that gives its words.
  const body = 'Ended without a result. Read the run.';
  expect(opened('said', { words: null })).toEqual({ ...ofRun, title, body });
  expect(opened('said', {}, hidden)).toEqual({
    ...ofRun,
    title: 'A loop has something to say',
    body: 'Open Gengar to read it.',
  });
});

test('waits', () => {
  expect(opened('waits')).toEqual({
    ...ofRun,
    title: 'Loop waits: Free disk space',
    body: 'A command needs your answer. Open Gengar to see it.',
  });
  expect(opened('waits', {}, hidden)).toEqual({
    ...ofRun,
    title: 'A loop waits for you',
    body: 'A command needs your answer.',
  });
});

const atLimit = { state: 'at_limit', limitUsd: 5, lastDay: '2027-01-31' } as const;
const goesOnAt = new Date('2027-02-01T00:00:00Z');

test.each<[string, ShownState, string]>([
  ['own', { ...atLimit, limit: 'own', goesOnAt }, 'At its limit of $5.00. Goes on Mon 1 Feb 2027.'],
  [
    'all loops',
    { ...atLimit, limit: 'all', limitUsd: 50, goesOnAt },
    'All loops are at their limit of $50.00. Goes on Mon 1 Feb 2027.',
  ],
  [
    'the credit',
    { ...atLimit, limit: 'credit', goesOnAt },
    'The month’s credit is used up. Goes on Mon 1 Feb 2027.',
  ],
  [
    'no more runs',
    { ...atLimit, limit: 'own', goesOnAt: null },
    'At its limit of $5.00. No more runs before its last day, Sun 31 Jan 2027.',
  ],
])('a limit names the limit that holds: %s', (_name, state, body) => {
  const stateLine = stateInWords(state, ZONE);
  const title = 'Loop at its limit: Free disk space';
  // It opens the loop, also when a run was cut off at the limit.
  expect(opened('limit', { stateLine })).toEqual({ ...ofLoop, title, body });
  expect(opened('limit', { stateLine, runId: null })).toEqual({ ...ofLoop, title, body });
  expect(opened('limit', { stateLine }, hidden)).toEqual({
    ...ofLoop,
    title: 'A loop is at its limit',
    body: 'Open Gengar to see it.',
  });
});

test('ended', () => {
  expect(opened('ended', { runId: null })).toEqual({
    ...ofLoop,
    title: 'Loop ended: Free disk space',
    body: 'Its last day was Sun 31 Jan 2027.',
  });
  expect(opened('ended', { runId: null }, hidden)).toEqual({
    ...ofLoop,
    title: 'A loop has ended',
    body: 'Open Gengar to see it.',
  });
});

test('paused', () => {
  const body = '3 runs in a row failed.';
  expect(opened('paused')).toEqual({ ...ofLoop, title: 'Loop paused: Free disk space', body });
  expect(opened('paused', {}, hidden)).toEqual({ ...ofLoop, title: 'A loop is paused', body });
});

test('hidden words', () => {
  for (const kind of KINDS) {
    const { payload } = notificationForLoop(kind, loop, hidden, ADDRESS);
    for (const word of `${loop.name} ${loop.words}`.split(' ')) {
      // A whole word, since `is` of the words stands in the titles too.
      if (word !== 'is') expect(payload).not.toMatch(new RegExp(`\\b${word}\\b`, 'i'));
    }
  }
});

test('a loop that the owner never confirmed has the hidden texts', () => {
  const marked = { ...loop, madeBesideOtherText: true };
  for (const kind of KINDS) {
    expect(notificationForLoop(kind, marked, shown, ADDRESS)).toEqual(
      notificationForLoop(kind, loop, hidden, ADDRESS),
    );
  }
});

test('no command in any notification', () => {
  const withCommand = { ...loop, command: 'rm old.txt' };
  for (const kind of KINDS) {
    for (const settings of [shown, hidden]) {
      const { payload } = notificationForLoop(kind, withCommand, settings, ADDRESS);
      expect(payload).not.toContain('rm old.txt');
      // No button either, since those come only with the data of a reminder.
      expect(JSON.parse(payload).notification).not.toHaveProperty('data');
    }
  }
});

test('a loop has one place for all it tells, apart from a reminder with its id', () => {
  const topics = KINDS.map((kind) => notificationForLoop(kind, loop, shown, ADDRESS).topic);
  expect(new Set(topics).size).toBe(1);
  expect(opened('said').tag).toBe(topics[0]);
  const other = notificationForLoop('said', { ...loop, id: '8' }, shown, ADDRESS);
  expect(other.topic).not.toBe(topics[0]);
  const at = new Date('2027-01-01T03:30:00Z');
  const reminder = {
    id: loop.id,
    words: 'Call the electrician',
    timeZone: ZONE,
    dueAt: at,
    nextDueAt: null,
    pausedAt: null,
    isLate: false,
    sendStartedAt: at,
  };
  expect(notificationFor(reminder, shown, ADDRESS).topic).not.toBe(topics[0]);
});

test('the longest name and words fit', () => {
  const device = createStandInDevice();
  for (const letter of ['😀', '"', '𝔊']) {
    const long = { ...loop, name: letter.repeat(80), words: letter.repeat(200) };
    const { payload } = notificationForLoop('said', long, shown, ADDRESS);
    expect(sealedMessage(payload, device).length).toBeLessThan(4_096);
    expect(JSON.parse(payload).notification).toMatchObject({
      title: `Loop: ${long.name}`,
      body: long.words,
    });
  }
});

test('what is missing is not made up', () => {
  const make = (kind: TellKind, change: Partial<LoopToTell>) => () =>
    notificationForLoop(kind, { ...loop, ...change }, shown, ADDRESS);
  expect(make('said', { runId: null })).toThrow('No run is noted for what loop 7 tells');
  expect(make('waits', { runId: null })).toThrow('No run is noted for what loop 7 tells');
  expect(make('limit', { stateLine: null })).toThrow('The state of loop 7 was not read');
});
