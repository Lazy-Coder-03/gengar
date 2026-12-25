import { expect, type Locator, type Page } from '@playwright/test';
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

/** A chat whose reply runs. What it does next comes from the test, by `sendEvent`. */
async function openRunningChat(page: Page) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const shared = { error: null, lastEventNumber: null, createdAt, toolCalls: [], commands: [] };
  const text = 'I look at every bed in turn, and tell you which of them needs water.\n\n'.repeat(
    20,
  );
  const messages = [
    { ...shared, id: '1', role: 'user', status: null, text: 'Water the beds', sendId: 'a-1' },
    { ...shared, id: RUNNING_REPLY, role: 'assistant', sendId: null, status: 'running', text },
  ].map((message) => ({ ...message, lastEventNumber: message.status === 'running' ? 0 : null }));
  await page.route(`**/api${CHAT}`, (route) => route.fulfill({ json: { messages } }));
  await page.addInitScript(() => {
    let number = 0;
    window.EventSource = class extends EventTarget {
      static readonly OPEN = 1;
      readyState = 1;

      constructor() {
        super();
        setTimeout(() => this.dispatchEvent(new Event('open')));
        Reflect.set(window, 'sendEvent', (name: string, data: object) => {
          number += 1;
          const event = { data: JSON.stringify(data), lastEventId: String(number) };
          this.dispatchEvent(new MessageEvent(name, event));
        });
      }

      close() {}
    } as unknown as typeof EventSource;
  });
  await page.goto(CHAT);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => 'sendEvent' in window);
  await page.getByRole('button', { name: 'Go to latest' }).click();
  return { textPosition: text.length };
}

function sendEvent(page: Page, name: string, data: object) {
  return page.evaluate(
    ([eventName, eventData]) => Reflect.get(window, 'sendEvent')(eventName, eventData),
    [name, data] as const,
  );
}

async function takeStep(page: Page, id: string, name: string, textPosition: number) {
  const running = { ...step(id, name, textPosition, 'running'), isResultCut: false };
  await sendEvent(page, 'tool_call_started', running);
  await sendEvent(page, 'tool_call_finished', { ...running, status: 'done', result: 'Leeks' });
}

/** Where the last paragraph above the step lines stands, once the list has come to rest. */
async function placeOfTextAbove(page: Page) {
  const paragraph = page.locator('.reply-markdown > p').nth(19);
  let last = Number.NaN;
  let top = (await paragraph.boundingBox())?.y;
  while (top !== last) {
    last = top ?? Number.NaN;
    await page.waitForTimeout(300);
    top = (await paragraph.boundingBox())?.y;
  }
  return last;
}

test('the text above keeps its place when the lines become one', async ({ page }) => {
  const { textPosition } = await openRunningChat(page);
  await takeStep(page, '10', 'Read', textPosition);
  await takeStep(page, '11', 'Bash', textPosition);
  await takeStep(page, '12', 'Grep', textPosition);
  await expect(page.locator('.step-line')).toHaveCount(3);
  const before = await placeOfTextAbove(page);

  await takeStep(page, '13', 'WebSearch', textPosition);
  await expect(page.locator('.step-line')).toHaveCount(1);
  expect(await placeOfTextAbove(page)).toBeCloseTo(before, 0);

  // A short answer does not fill the room, which stays when the reply ends.
  await sendEvent(page, 'text', { text: 'The north bed is dry.' });
  await sendEvent(page, 'finished', { status: 'done' });
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
  expect(await placeOfTextAbove(page)).toBeCloseTo(before, 0);

  // Scrolled a little up, the list gives back what is out of view, and nothing else moves.
  await page.locator('.message-list').evaluate((list) => list.scrollBy(0, -30));
  expect(await placeOfTextAbove(page)).toBeCloseTo(before + 30, 0);
});

test('lines that become one do not lead a list back that was scrolled up', async ({ page }) => {
  const { textPosition } = await openRunningChat(page);
  await takeStep(page, '10', 'Read', textPosition);
  await takeStep(page, '11', 'Bash', textPosition);
  await takeStep(page, '12', 'Grep', textPosition);
  await placeOfTextAbove(page);
  await page.locator('.message-list').evaluate((list) => list.scrollBy(0, -80));
  await expect(page.locator('.message-list-latest')).toHaveAttribute('data-shown', 'true');
  const before = await placeOfTextAbove(page);

  await takeStep(page, '13', 'WebSearch', textPosition);
  await expect(page.locator('.step-line')).toHaveCount(1);
  await sendEvent(page, 'text', { text: 'Bed 3 is dry. '.repeat(120) });
  expect(await placeOfTextAbove(page)).toBeCloseTo(before, 0);
});

const EXPLANATION =
  'It lists the files in the folder notes and sorts the lines. It changes nothing, so there is nothing to undo.';

/** A chat with a command that ran, and maybe one that waits, above a long text. */
async function openChatToExplain(page: Page, hasCard: boolean) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const shared = { error: null, lastEventNumber: null, createdAt, toolCalls: [], commands: [] };
  const reply = { ...shared, role: 'assistant', sendId: null, status: 'done' };
  const input = { inputText: '{"command":"ls notes | sort"}', isResultCut: false };
  const waiting = {
    id: '5',
    replyId: '2',
    askedByToolCallId: null,
    command: 'rm old.txt',
    timeout: null,
    status: 'waiting',
    isSudo: false,
    protectedService: null,
    waitsBecause: 'delete',
    warning: null,
    cannotRunMessage: null,
    canAlwaysAllow: true,
    explanation: null,
    usedByToolCallId: null,
    createdAt,
    decidedAt: null,
  };
  const long = 'I look at every bed in turn, and tell you which of them needs water.\n\n'.repeat(
    40,
  );
  const messages = [
    { ...shared, id: '1', role: 'user', status: null, text: 'Water the beds', sendId: 'a-1' },
    {
      ...reply,
      id: '2',
      text: 'I look.',
      toolCalls: [{ ...step('10', 'Bash', 0), ...input }],
      commands: hasCard ? [waiting] : [],
    },
    { ...reply, id: '3', text: long },
  ];
  await page.route(`**/api${CHAT}`, (route) => route.fulfill({ json: { messages } }));
  let answerStep = () => {};
  let answerCard = () => {};
  const mayAnswerStep = new Promise<void>((resolve) => {
    answerStep = resolve;
  });
  const mayAnswerCard = new Promise<void>((resolve) => {
    answerCard = resolve;
  });
  await page.route('**/api/tool-calls/10/explanation', async (route) => {
    await mayAnswerStep;
    await route.fulfill({ json: { explanation: EXPLANATION } });
  });
  await page.route('**/api/commands/5/explanation', async (route) => {
    await mayAnswerCard;
    await route.fulfill({ json: { explanation: EXPLANATION } });
  });
  await page.goto(CHAT);
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Ran a command' }).click();
  return { answerStep: () => answerStep(), answerCard: () => answerCard() };
}

/** The most that the text moves away from its place in any frame, while something happens. */
async function mostMoved(text: Locator, happens: () => void) {
  await text.evaluate((element) => {
    const placeNow = () => element.getBoundingClientRect().top;
    const record = { start: placeNow(), most: 0, frames: 0 };
    Reflect.set(window, 'moves', record);
    const look = () => {
      record.most = Math.max(record.most, Math.abs(placeNow() - record.start));
      record.frames += 1;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const explained = text.page().locator('.explanation-text');
  const before = await explained.count();
  happens();
  await expect(explained).toHaveCount(before + 1);
  // Longer than a glide, and time for a scroll of the browser's own.
  await text.page().waitForTimeout(600);
  const { most, frames } = await text.page().evaluate(() => Reflect.get(window, 'moves'));
  expect(frames).toBeGreaterThan(10);
  return most;
}

test('an explanation that arrives above the view leaves the text in it where it is', async ({
  page,
}) => {
  const { answerStep, answerCard } = await openChatToExplain(page, true);
  const list = page.locator('.message-list');
  const read = page.locator('.reply-markdown > p').nth(20);
  await read.evaluate((paragraph) => paragraph.scrollIntoView({ block: 'center' }));
  await expect(page.getByText('The explanation is on its way.')).toHaveCount(2);

  // The one of the step, and the one of the waiting card.
  for (const answer of [answerStep, answerCard]) {
    const before = await list.evaluate((element) => element.scrollTop);
    const moved = await mostMoved(read, answer);
    const went = (await list.evaluate((element) => element.scrollTop)) - before;
    console.log(`The text moved ${moved} px at most, and the list went ${went} px on`);
    expect(went).toBeGreaterThan(20);
    expect(moved).toBeLessThan(1);
  }
});

test('an explanation that arrives above the end of the chat leaves the end where it is', async ({
  page,
}) => {
  // Decision buttons in the list would take every glide away.
  const { answerStep } = await openChatToExplain(page, false);
  const list = page.locator('.message-list');
  await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.locator('.message-list-latest')).toHaveAttribute('data-shown', 'false');
  const moved = await mostMoved(page.locator('.reply-markdown > p').last(), answerStep);
  console.log(`At the end the text moved ${moved} px at most`);
  expect(moved).toBeLessThan(1);
  const below = await list.evaluate(
    ({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight,
  );
  expect(below).toBeLessThan(1);
});
