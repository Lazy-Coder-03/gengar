import { expect, type Page } from '@playwright/test';
import { test } from './page-test.ts';

const CHAT = '/chats/1';
const RUNNING_REPLY = '4';
const STEPS = 300;
const TEXT_EVENTS = 200;
const TEXT_EVENT_EVERY_MILLISECONDS = 25;
const MOST_MILLISECONDS = 1500;

function step(id: string, name: string, textPosition: number, status = 'done') {
  const input = { inputText: '{"file_path":"notes/leeks.md"}', isInputCut: false };
  return { id, parentToolCallId: null, name, status, textPosition, ...input, result: null };
}

/** Texts with a step after each. Neighbours have different kinds. */
function textWithSteps(count: number, firstId: number) {
  let text = '';
  const toolCalls = [];
  for (let index = 0; index < count; index += 1) {
    text += `I look at bed ${index + 1}, and **water** it.\n\n`;
    const name = index % 2 === 0 ? 'Read' : 'Grep';
    toolCalls.push({ ...step(String(firstId + index), name, text.length), isResultCut: false });
  }
  return { text, toolCalls };
}

/** The test answers for the server, with a reply that has ended and one that still runs. */
async function openChatWithHundredsOfSteps(page: Page) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const shared = { error: null, lastEventNumber: null, createdAt, toolCalls: [], commands: [] };
  const sent = { ...shared, role: 'user', status: null };
  const reply = { ...shared, role: 'assistant', sendId: null };
  const ended = textWithSteps(STEPS, 1000);
  const running = textWithSteps(STEPS, 2000);
  const messages = [
    { ...sent, id: '1', text: 'Water the beds', sendId: 'a-1' },
    { ...reply, id: '2', status: 'done', ...ended },
    { ...sent, id: '3', text: 'And once more', sendId: 'a-2' },
    { ...reply, id: RUNNING_REPLY, status: 'running', ...running, lastEventNumber: 0 },
  ];
  await page.route(`**/api${CHAT}`, (route) => route.fulfill({ json: { messages } }));
  await page.addInitScript(sendTextEvents, {
    count: TEXT_EVENTS,
    every: TEXT_EVENT_EVERY_MILLISECONDS,
  });
  await page.goto(CHAT);
}

/** Runs in the page. An answer of `page.route` comes in one go, and these events come in turn. */
function sendTextEvents({ count, every }: { count: number; every: number }) {
  const record = { sent: 0, longestFrame: 0 };
  Reflect.set(window, 'textEvents', record);
  window.EventSource = class extends EventTarget {
    static readonly OPEN = 1;
    readyState = 1;
    timer = setInterval(() => this.sendNext(), every);

    constructor() {
      super();
      setTimeout(() => this.dispatchEvent(new Event('open')));
    }

    sendNext() {
      if (record.sent === count) return;
      if (record.sent === 0) watchFrames();
      record.sent += 1;
      const data = JSON.stringify({ text: `Leek ${record.sent} is **green**. ` });
      const lastEventId = String(record.sent);
      this.dispatchEvent(new MessageEvent('text', { data, lastEventId }));
    }

    close() {
      clearInterval(this.timer);
    }
  } as unknown as typeof EventSource;

  function watchFrames() {
    let last = performance.now();
    const look = () => {
      const now = performance.now();
      record.longestFrame = Math.max(record.longestFrame, now - last);
      last = now;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }
}

function textEvents(page: Page): Promise<{ sent: number; longestFrame: number }> {
  return page.evaluate(() => Reflect.get(window, 'textEvents'));
}

test('a reply with hundreds of steps keeps a press answered', async ({ page }) => {
  await openChatWithHundredsOfSteps(page);
  await expect(page.locator('.step-line')).toHaveCount(2 * STEPS);
  await expect.poll(async () => (await textEvents(page)).sent).toBeGreaterThan(TEXT_EVENTS / 4);

  const pressedAt = performance.now();
  await page.getByRole('button', { name: 'New chat' }).click();
  await page.getByRole('heading', { level: 1, name: 'New chat' }).waitFor();
  const milliseconds = Math.round(performance.now() - pressedAt);
  const { sent, longestFrame } = await textEvents(page);
  console.log(`New chat ${milliseconds} ms after its press, after ${sent} text events`);
  console.log(`The longest frame until then took ${Math.round(longestFrame)} ms`);
  expect(sent, 'text events sent at the press').toBeLessThan(TEXT_EVENTS);
  expect(milliseconds, 'milliseconds until New chat').toBeLessThanOrEqual(MOST_MILLISECONDS);
});
