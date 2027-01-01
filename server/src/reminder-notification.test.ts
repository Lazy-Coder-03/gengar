import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { sealedMessage } from './push-message.ts';
import { type DueReminder, notificationFor } from './reminder-notification.ts';
import { createStandInDevice } from './stand-in-push-service.ts';

const ADDRESS = 'https://gengar.example.com';
const DAY_SECONDS = 24 * 60 * 60;
const kolkata = (dayAndTime: string) => new Date(`${dayAndTime}:00+05:30`);

const reminder: DueReminder = {
  id: '7',
  words: 'Call the electrician',
  timeZone: 'Asia/Kolkata',
  dueAt: kolkata('2027-01-01T09:00'),
  nextDueAt: null,
  pausedAt: null,
  isLate: false,
  sendStartedAt: kolkata('2027-01-01T09:00'),
};
const shown = { hideWords: false };

/** The text that the device reads, once sealed and opened again. */
function opened(change: Partial<DueReminder>, settings = shown): string {
  const device = createStandInDevice();
  const { payload } = notificationFor({ ...reminder, ...change }, settings, ADDRESS);
  return device.open(sealedMessage(payload, device));
}

test('on time and late', () => {
  const notification = {
    title: 'Due Fri 1 Jan 2027, 09:00',
    body: 'Call the electrician',
    navigate: 'https://gengar.example.com/reminders/7',
    tag: createHash('sha256').update('7').digest('base64url').slice(0, 32),
    data: { reminderId: '7', dueAt: '2027-01-01T03:30:00.000Z' },
  };
  expect(JSON.parse(opened({}))).toEqual({ web_push: 8030, notification });
  expect(JSON.parse(opened({ isLate: true }))).toEqual({
    web_push: 8030,
    notification: { ...notification, title: 'Late, was due Fri 1 Jan 2027, 09:00' },
  });
});

test('the tag of a reminder is its topic, and no other has it', () => {
  const first = notificationFor(reminder, shown, ADDRESS);
  const other = notificationFor({ ...reminder, id: '8' }, shown, ADDRESS);
  // A push service takes a topic of at most 32 characters of this kind.
  expect(first.topic).toMatch(/^[\w-]{32}$/);
  expect(first.topic).toBe(JSON.parse(first.payload).notification.tag);
  expect(other.topic).not.toBe(first.topic);
});

test('hidden words are not sent', () => {
  const text = opened({}, { hideWords: true });
  expect(JSON.parse(text).notification).toMatchObject({
    title: 'Due Fri 1 Jan 2027, 09:00',
    body: 'Open Gengar to read it.',
  });
  for (const word of reminder.words.split(' ')) expect(text).not.toContain(word);
});

test('the longest words fit', () => {
  const device = createStandInDevice();
  for (const letter of ['😀', '"', '𝔊']) {
    const words = letter.repeat(200);
    const { payload } = notificationFor({ ...reminder, words, isLate: true }, shown, ADDRESS);
    expect(sealedMessage(payload, device).length).toBeLessThan(4_096);
    expect(JSON.parse(payload).notification.body).toBe(words);
  }
});

test.each<[string, Partial<DueReminder>, number]>([
  ['one without a repeat', {}, 28 * DAY_SECONDS],
  ['one of tomorrow', { nextDueAt: kolkata('2027-01-02T09:00') }, DAY_SECONDS],
  ['one of next year', { nextDueAt: kolkata('2028-01-01T09:00') }, 28 * DAY_SECONDS],
  [
    'one that comes again in 20 seconds',
    { nextDueAt: new Date(reminder.sendStartedAt.getTime() + 20_000) },
    60,
  ],
  ['part of a second', { nextDueAt: new Date(reminder.sendStartedAt.getTime() + 90_500) }, 90],
  [
    'a paused one, whose next time does not come',
    { nextDueAt: kolkata('2027-01-01T08:00'), pausedAt: kolkata('2026-12-31T09:00') },
    28 * DAY_SECONDS,
  ],
])('a push service keeps it until the next time: %s', (_name, change, seconds) => {
  expect(notificationFor({ ...reminder, ...change }, shown, ADDRESS).ttlSeconds).toBe(seconds);
});
