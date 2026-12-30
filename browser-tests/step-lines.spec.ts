import { expect, type Locator, type Page } from '@playwright/test';
import { answerNoMemories, test } from './page-test.ts';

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
  const shared = {
    error: null,
    lastEventNumber: null,
    createdAt,
    files: [],
    toolCalls: [],
    commands: [],
  };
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
  await answerNoMemories(page, CHAT);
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

type Press = { pressedAt: number; shownAt: number; wasWhole: boolean };

/** Where to press New chat, found before the page is busy. */
async function placeOfNewChat(page: Page) {
  const box = await page.getByRole('button', { name: 'New chat' }).boundingBox();
  if (!box) throw new Error('New chat is not drawn');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Presses New chat and says when it was pressed and when its page was drawn. The page keeps the time
 * itself: a locator of Playwright's reads the whole page, which in a large chat takes longer than the
 * answer to the press.
 */
async function pressNewChat(page: Page, { x, y }: { x: number; y: number }): Promise<Press> {
  await page.evaluate(() => {
    const record = { pressedAt: Number.NaN, shownAt: Number.NaN, wasWhole: false };
    Reflect.set(window, 'press', record);
    const note = (event: Event) => {
      record.pressedAt = event.timeStamp;
      record.wasWhole = document.querySelector('.text-block-button[data-whole="true"]') !== null;
    };
    document.addEventListener('pointerdown', note, { capture: true, once: true });
    const observer = new MutationObserver(() => {
      if (document.querySelector('h1')?.textContent !== 'New chat') return;
      observer.disconnect();
      requestAnimationFrame(() => setTimeout(() => (record.shownAt = performance.now())));
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.mouse.click(x, y);
  await page.waitForFunction(() => Reflect.get(window, 'press').shownAt > 0, undefined, {
    timeout: 60_000,
  });
  return page.evaluate(() => Reflect.get(window, 'press'));
}

test('a reply with hundreds of steps keeps a press answered', async ({ page }) => {
  // Loading so many takes most of the usual limit on a slow machine, which should still measure.
  test.setTimeout(120_000);
  await openChatWithHundredsOfSteps(page);
  await expect(page.locator('.step-line')).toHaveCount(2 * STEPS);
  // A busy machine takes its time to draw so many.
  const sent = async () => (await textEvents(page)).sent;
  await expect.poll(sent, { timeout: 60_000 }).toBeGreaterThan(TEXT_EVENTS / 4);

  const newChat = await placeOfNewChat(page);
  const { pressedAt, shownAt } = await pressNewChat(page, newChat);
  const milliseconds = Math.round(shownAt - pressedAt);
  const { sent: sentAtPress, longestFrame } = await textEvents(page);
  console.log(`New chat ${milliseconds} ms after its press, after ${sentAtPress} text events`);
  console.log(`The longest frame until then took ${Math.round(longestFrame)} ms`);
  expect(sentAtPress, 'text events sent at the press').toBeLessThan(TEXT_EVENTS);
  expect(milliseconds, 'milliseconds until New chat').toBeLessThanOrEqual(MOST_MILLISECONDS);
});

const MESSAGE = {
  error: null,
  lastEventNumber: null as number | null,
  sendId: null as string | null,
  createdAt: '2026-01-05T09:30:00.000Z',
  files: [] as object[],
  toolCalls: [] as object[],
  commands: [] as object[],
};

function userMessage(id: string, text: string) {
  return { ...MESSAGE, id, role: 'user', status: null, text, sendId: `a-${id}` };
}

function replyMessage(id: string, text: string, changes: Partial<typeof MESSAGE> = {}) {
  return { ...MESSAGE, id, role: 'assistant', status: 'done', text, ...changes };
}

function runningReply(text: string, changes: Partial<typeof MESSAGE> = {}) {
  return { ...replyMessage(RUNNING_REPLY, text, changes), status: 'running', lastEventNumber: 0 };
}

function toolCall(id: string, name: string, textPosition: number, changes: object = {}) {
  return { ...step(id, name, textPosition), isResultCut: false, ...changes };
}

/** The test answers for the server. What a running reply does next comes from `sendEvent`. */
async function openChatWithSteps(page: Page, messages: object[]) {
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: [] } }));
  await answerNoMemories(page, CHAT);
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
}

const LONG_TEXT = 'I look at every bed in turn, and tell you which of them needs water.\n\n'.repeat(
  20,
);

/** A chat whose reply runs, scrolled to its end. */
async function openRunningChat(page: Page, changes: Partial<typeof MESSAGE> = {}) {
  const messages: object[] = [userMessage('1', 'Water the beds'), runningReply(LONG_TEXT, changes)];
  await openChatWithSteps(page, messages);
  await page.waitForFunction(() => 'sendEvent' in window);
  const latest = page.getByRole('button', { name: 'Go to latest' });
  await expect(latest).toBeVisible();
  // For 400 ms after the strip of a waiting command came, its buttons take no press.
  if (changes.commands) await page.waitForTimeout(400);
  await latest.click();
  /** The page reads the chat once more after the end, and then the server has the ended reply. */
  const endReply = async (text: string, toolCalls: object[]) => {
    messages[1] = replyMessage(RUNNING_REPLY, LONG_TEXT + text, { toolCalls });
    const read = page.waitForResponse(`**/api${CHAT}`);
    await sendEvent(page, 'finished', { status: 'done' });
    await read;
  };
  return { textPosition: LONG_TEXT.length, endReply };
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
  const finished = { ...running, status: 'done', result: 'Leeks' };
  await sendEvent(page, 'tool_call_finished', finished);
  return finished;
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
  const { textPosition, endReply } = await openRunningChat(page);
  const steps = [
    await takeStep(page, '10', 'Read', textPosition),
    await takeStep(page, '11', 'Bash', textPosition),
    await takeStep(page, '12', 'Grep', textPosition),
  ];
  await expect(page.locator('.step-line')).toHaveCount(3);
  const before = await placeOfTextAbove(page);

  steps.push(await takeStep(page, '13', 'WebSearch', textPosition));
  await expect(page.locator('.step-line')).toHaveCount(1);
  expect(await placeOfTextAbove(page)).toBeCloseTo(before, 0);

  // A short answer does not fill the room, which stays when the reply ends.
  await sendEvent(page, 'text', { text: 'The north bed is dry.' });
  await endReply('The north bed is dry.', steps);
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
  const shared = {
    error: null,
    lastEventNumber: null,
    createdAt,
    files: [],
    toolCalls: [],
    commands: [],
  };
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
  await answerNoMemories(page, CHAT);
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

const WAITING_COMMAND = {
  id: '5',
  replyId: RUNNING_REPLY,
  askedByToolCallId: '4',
  command: 'rm old.txt',
  timeout: null,
  status: 'waiting',
  isSudo: false,
  protectedService: null,
  waitsBecause: 'delete',
  warning: null,
  cannotRunMessage: null,
  canAlwaysAllow: true,
  explanation: EXPLANATION,
  usedByToolCallId: null,
  createdAt: MESSAGE.createdAt,
  decidedAt: null,
};

test('a reply shows its steps in reading order', async ({ page }) => {
  const texts = ['First I look.', 'Now the rest.', 'All is done.'];
  const text = texts.join('\n\n');
  const afterFirst = text.indexOf('Now');
  const afterSecond = text.indexOf('All');
  const input = { inputText: '{"command":"rm old.txt"}' };
  const toolCalls = [
    toolCall('10', 'Read', afterFirst),
    toolCall('11', 'Read', afterFirst),
    ...['Read', 'Bash', 'Grep', 'WebSearch', 'Write'].map((name, index) =>
      toolCall(String(20 + index), name, afterSecond),
    ),
    toolCall('4', 'Bash', afterSecond, { ...input, status: 'failed' }),
    toolCall('30', 'compact', afterSecond, { inputText: '{}' }),
  ];
  await openChatWithSteps(page, [
    userMessage('1', 'Water the beds'),
    { ...MESSAGE, id: '2', role: 'clear', status: null, text: '' },
    userMessage('3', 'Water them again'),
    replyMessage('6', text, { toolCalls, commands: [{ ...WAITING_COMMAND, replyId: '6' }] }),
  ]);

  const parts = page
    .locator('.message-list-contents')
    .locator('.marker, .reply-markdown, .step-line, .reply-card');
  await expect(parts).toHaveText([
    'Chat cleared. Gengar starts anew from here.',
    texts[0] ?? '',
    /^Read 2\s+files/,
    texts[1] ?? '',
    /^5\s+steps/,
    /^Gengar wants to run a command/,
    /^Chat compacted\./,
    texts[2] ?? '',
  ]);
  const tops = [];
  for (const part of await parts.all()) tops.push((await part.boundingBox())?.y ?? Number.NaN);
  expect(tops).toEqual([...tops].sort((one, other) => one - other));
  const sideways = await page.evaluate(() =>
    [document.documentElement, document.querySelector('.message-list')].map(
      (element) => (element?.scrollWidth ?? Number.NaN) - (element?.clientWidth ?? Number.NaN),
    ),
  );
  expect(sideways).toEqual([0, 0]);
});

const LAST_LINE = 'This is the last line of the result.';

/** 130,000 characters: the unit again and again, then one line that tells the end. */
function wholeResult(unit: string) {
  const end = `\n${LAST_LINE}`;
  const length = 130_000 - end.length;
  return `${unit.repeat(Math.ceil(length / unit.length)).slice(0, length)}${end}`;
}

const ORDINARY_LINES = 'Water the leeks and the mint early in the day.\n';

/** A reply with two reads, the first of which has a result that came cut. Answers the read of it. */
async function openChatWithCutResult(page: Page, result: string) {
  const cut = { result: result.slice(0, 200), isResultCut: true };
  const toolCalls = [toolCall('10', 'Read', 7, cut), toolCall('11', 'Read', 7)];
  await openChatWithSteps(page, [
    userMessage('1', 'Water the beds'),
    // Long after the steps, or the browser itself would bring a closed block back into view.
    replyMessage('2', `I look.\n\n${LONG_TEXT.repeat(2)}`, { toolCalls }),
  ]);
  const reads = { count: 0 };
  await page.route('**/api/tool-calls/10', (route) => {
    reads.count += 1;
    const whole = { replyId: '2', input: { file_path: 'notes/leeks.md' }, result };
    return route.fulfill({ json: { ...toolCall('10', 'Read', 7), ...whole } });
  });
  return reads;
}

function partsOfOpenedStep(page: Page) {
  const line = page.getByRole('button', { name: 'Read 2 files' });
  const row = page.locator('.step-line-rows .step-line').first();
  const block = page.locator('.step-details .text-block').last();
  const showAll = page.getByRole('button', { name: 'Show all' });
  const showLess = page.getByRole('button', { name: 'Show less' });
  return { line, row, block, showAll, showLess };
}

async function expectTargetHeight(target: Locator) {
  expect((await target.boundingBox())?.height).toBeGreaterThanOrEqual(44);
}

test('one thumb opens and closes a step', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'Taps are for the phone');
  const reads = await openChatWithCutResult(page, wholeResult(ORDINARY_LINES));
  const { line, row, block, showAll, showLess } = partsOfOpenedStep(page);

  await expectTargetHeight(line);
  await line.tap();
  await expectTargetHeight(row);
  await row.tap();
  await expectTargetHeight(showAll);
  await showAll.tap();
  await expect(block.locator('.text-block-piece').last()).toContainText(LAST_LINE);
  await expect(showLess).toBeInViewport({ ratio: 1 });
  await expectTargetHeight(showLess);
  expect(reads.count).toBe(1);

  // Far from its top, with the button still in view.
  await page.locator('.message-list').evaluate((list) => list.scrollBy(0, 3_000));
  await expect(block.locator('.text-block-top')).not.toBeInViewport();
  await showLess.tap();
  await expect(block.locator('.text-block-piece').first()).toBeInViewport();

  await row.tap();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expectTargetHeight(row);
  await line.tap();
  await expect(line).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.step-details')).toHaveCount(0);
});

async function tabTo(page: Page, target: Locator, key = 'Tab') {
  const isThere = () => target.evaluate((element) => element === document.activeElement);
  for (let presses = 0; presses < 30 && !(await isThere()); presses += 1) {
    await page.keyboard.press(key);
  }
  await expect(target).toBeFocused();
}

test('the keyboard alone opens and closes a step', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'A keyboard is for the desktop');
  const reads = await openChatWithCutResult(page, wholeResult(ORDINARY_LINES));
  const { line, row, block, showAll, showLess } = partsOfOpenedStep(page);

  await tabTo(page, line);
  await page.keyboard.press('Enter');
  await tabTo(page, row);
  await page.keyboard.press('Enter');
  await tabTo(page, showAll);
  await expectTargetHeight(showAll);
  await page.keyboard.press('Enter');
  await expect(block.locator('.text-block-piece').last()).toContainText(LAST_LINE);
  await expect(showLess).toBeInViewport({ ratio: 1 });
  await expect(showLess).toBeFocused();
  await expectTargetHeight(showLess);
  expect(reads.count).toBe(1);

  await page.locator('.message-list').evaluate((list) => list.scrollBy(0, 3_000));
  await expect(block.locator('.text-block-top')).not.toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(block.locator('.text-block-piece').first()).toBeInViewport();

  await tabTo(page, row, 'Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await tabTo(page, line, 'Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator('.step-details')).toHaveCount(0);
});

for (const { name, unit } of [
  { name: 'ordinary lines', unit: ORDINARY_LINES },
  { name: 'Burmese vowel signs', unit: 'ကိုကူကဲကေကာကံ' },
  { name: 'Javanese without a blank', unit: 'ꦲꦤꦕꦫꦏꦢꦠꦱꦮꦭꦥ꧀ꦝꦗꦪꦚꦩꦒꦧꦛꦔ' },
  { name: 'Mongolian without a blank', unit: 'ᠮᠣᠩᠭᠣᠯᠪᠢᠴᠢᠭ' },
  { name: 'one-letter lines', unit: 'a\n' },
]) {
  test(`the page stays usable with a whole result of ${name}`, async ({ page }) => {
    // Enough for a page that stands still to be measured, rather than to end the test.
    test.setTimeout(90_000);
    await openChatWithCutResult(page, wholeResult(unit));
    const { line, row, showAll } = partsOfOpenedStep(page);
    await line.click();
    await row.click();
    const newChat = await placeOfNewChat(page);
    await showAll.scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      const note = (event: Event) => Reflect.set(window, 'shownAllAt', event.timeStamp);
      document.addEventListener('click', note, { capture: true, once: true });
    });
    const answered = page.waitForResponse('**/api/tool-calls/10');
    await showAll.click();
    await (await answered).finished();

    const { pressedAt, shownAt, wasWhole } = await pressNewChat(page, newChat);
    const milliseconds = Math.round(shownAt - pressedAt);
    const shownAllAt: number = await page.evaluate(() => Reflect.get(window, 'shownAllAt'));
    const sinceShowAll = Math.round(shownAt - shownAllAt);
    console.log(`New chat ${milliseconds} ms after its press, ${sinceShowAll} ms after Show all`);

    expect(wasWhole, 'the whole result was drawn at the press').toBe(true);
    // The press can come after the drawing. All since Show all holds the longest that it could wait.
    expect(sinceShowAll, 'milliseconds since Show all').toBeLessThanOrEqual(MOST_MILLISECONDS);
  });
}

function scrolledBelow(page: Page) {
  return page
    .locator('.message-list')
    .evaluate(
      ({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight,
    );
}

/** Where the top of an element stands, once it has come to rest. */
async function restingTop(element: Locator) {
  let last = Number.NaN;
  let top = (await element.boundingBox())?.y ?? Number.NaN;
  while (top !== last) {
    last = top;
    await element.page().waitForTimeout(300);
    top = (await element.boundingBox())?.y ?? Number.NaN;
  }
  return last;
}

test('what was opened stays under the thumb while text arrives', async ({ page }) => {
  test.setTimeout(60_000);
  let { textPosition } = await openRunningChat(page);
  const latest = page.locator('.message-list-latest');
  const lines = page.locator('.step-line');
  for (let round = 1; round <= 10; round += 1) {
    await takeStep(page, String(20 + round), 'Read', textPosition);
    await expect(lines).toHaveCount(round);
    if ((await latest.getAttribute('data-shown')) === 'true') await latest.click();
    await expect.poll(() => scrolledBelow(page)).toBeLessThan(1);
    const line = lines.last();
    const before = await restingTop(line);

    // The text comes in the very event of the press.
    const text = `Bed ${round} is dry, and needs water before the sun is high. `.repeat(6);
    await page.evaluate((words) => {
      const send = () => Reflect.get(window, 'sendEvent')('text', { text: words });
      document.addEventListener('click', send, { capture: true, once: true });
    }, text);
    if (test.info().project.name === 'phone') await line.tap();
    else await line.click();
    textPosition += text.length;

    await expect(line).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.reply-markdown').last()).toContainText(`Bed ${round} is dry`);
    expect(await restingTop(line), `press ${round}`).toBeCloseTo(before, 0);
  }
});

test('Deny becomes ready while steps come and go', async ({ page }) => {
  const asking = toolCall('4', 'Bash', LONG_TEXT.length, { status: 'failed' });
  const { textPosition } = await openRunningChat(page, {
    toolCalls: [asking],
    commands: [WAITING_COMMAND],
  });
  const deny = page.getByRole('button', { name: 'Deny' });
  await expect(deny).toBeInViewport();
  const running = toolCall('', 'Read', textPosition, { status: 'running' });

  const { ready, frames, steps } = await page.evaluate(async (read) => {
    const button = document.querySelector('[data-decision="deny"]');
    const record = { ready: 0, frames: 0, steps: 0 };
    const send = (name: string, data: object) => Reflect.get(window, 'sendEvent')(name, data);
    const startAndFinishStep = () => {
      record.steps += 1;
      const started = { ...read, id: String(100 + record.steps) };
      send('tool_call_started', started);
      setTimeout(() => send('tool_call_finished', { ...started, status: 'done' }), 300);
    };
    startAndFinishStep();
    const timer = setInterval(startAndFinishStep, 600);
    const end = performance.now() + 10_000;
    await new Promise<void>((resolve) => {
      const look = () => {
        record.frames += 1;
        if (button?.getAttribute('aria-disabled') === 'false') record.ready += 1;
        if (performance.now() < end) requestAnimationFrame(look);
        else resolve();
      };
      requestAnimationFrame(look);
    });
    clearInterval(timer);
    return record;
  }, running);
  const share = ready / frames;
  console.log(`Deny was ready for ${Math.round(share * 100)} % of 10 s, over ${steps} steps`);

  expect(share).toBeGreaterThan(0.5);
  await expect(page.locator('.step-line')).toHaveCount(1);
  await expect(deny).toBeInViewport();
});

/** How many pixels of two pictures differ by more than the shade of a round corner does. */
async function changedPixels(page: Page, one: Buffer, other: Buffer) {
  const pictures = [one.toString('base64'), other.toString('base64')];
  return page.evaluate(async (encoded) => {
    const colours = async (picture = '') => {
      const bytes = Uint8Array.from(atob(picture), (character) => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
      if (!context) throw new Error('This browser cannot read a picture');
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const before = await colours(encoded[0]);
    const after = await colours(encoded[1]);
    if (before.length !== after.length) return Number.POSITIVE_INFINITY;
    let changed = 0;
    for (let pixel = 0; pixel < before.length; pixel += 4) {
      const differs = [0, 1, 2].some(
        (channel) => Math.abs((before[pixel + channel] ?? 0) - (after[pixel + channel] ?? 0)) > 4,
      );
      if (differs) changed += 1;
    }
    return changed;
  }, pictures);
}

// Tibetan signs, since in the code font the marks of Latin letters all stand in one place. Each sign
// stands further up than the one before, and each letter below `ཀ` further down.
function stacked(text: string, count = 90) {
  const above = '\u0F7C'.repeat(count);
  const below = `ཀ${'\u0F92'.repeat(count)}`;
  return text.replaceAll(/[a-z]/g, `$&${above}${below}`);
}

/** How many times higher than one letter the text stands with its marks, in the font of this device. */
function heightOfStack(page: Page) {
  return page.evaluate((text) => {
    const pen = document.createElement('canvas').getContext('2d');
    if (!pen) throw new Error('This browser draws nothing');
    pen.font = '16px monospace';
    const heightOf = (words: string) => {
      const { actualBoundingBoxAscent, actualBoundingBoxDescent } = pen.measureText(words);
      return actualBoundingBoxAscent + actualBoundingBoxDescent;
    };
    return heightOf(text) / heightOf('q');
  }, stacked('q'));
}

type Marks = (text: string, count?: number) => string;

// One of the agent's words beside a waiting card: the steps before or after it, and what is pressed
// so that the word is on screen.
const BESIDE_A_CARD: {
  name: string;
  before?(mark: Marks): object[];
  after?(mark: Marks): object[];
  presses?: string[];
}[] = [
  {
    name: 'a subject',
    after: (mark) => [
      toolCall('12', 'Read', 7, {
        status: 'running',
        inputText: JSON.stringify({ file_path: mark('q') }),
      }),
    ],
  },
  // A name is cut after 40 characters.
  { name: 'a tool’s name', after: (mark) => [toolCall('12', mark('q', 18), 7)] },
  {
    name: 'a row',
    before: (mark) =>
      ['10', '11'].map((id) =>
        toolCall(id, 'Read', 0, { inputText: JSON.stringify({ file_path: mark('q') }) }),
      ),
    presses: ['.step-line'],
  },
  {
    name: 'an input',
    before: (mark) => [
      toolCall('10', 'Read', 0, { inputText: JSON.stringify({ file_path: mark('q') }) }),
    ],
    presses: ['.step-line'],
  },
  {
    name: 'a result',
    before: (mark) => [toolCall('10', 'Read', 0, { result: mark('q') })],
    presses: ['.step-line'],
  },
];

test('text of a step never covers a card', async ({ page }) => {
  test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
  test.setTimeout(120_000);
  // Without a font that stacks the marks they cover nothing, and the pictures prove nothing.
  expect(await heightOfStack(page), 'a font that stacks Tibetan signs').toBeGreaterThan(20);
  const asking = toolCall('4', 'Bash', 7, { status: 'failed' });
  for (const { width, textSize } of [
    { width: 390, textSize: '100%' },
    { width: 320, textSize: '200%' },
  ]) {
    // High enough for the card and what stands beside it, without a scroll. With doubled text and
    // wide letters the card alone takes 1,530 px.
    await page.setViewportSize({ width, height: 3_000 });
    for (const { name, before, after, presses = [] } of BESIDE_A_CARD) {
      const pictureOfCard = async (mark: Marks) => {
        const toolCalls = [...(before?.(mark) ?? []), asking, ...(after?.(mark) ?? [])];
        await openChatWithSteps(page, [
          userMessage('1', 'Water the beds'),
          runningReply('I look.', { toolCalls, commands: [WAITING_COMMAND] }),
        ]);
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size;
        }, textSize);
        for (const pressed of presses) await page.locator(pressed).first().click();
        await expect(page.getByRole('button', { name: 'Deny' })).toHaveAttribute(
          'aria-disabled',
          'false',
        );
        const card = page.locator('.reply-card');
        // The title or the strip over an end of the card would be in the picture too.
        const list = page.locator('.message-list');
        expect(await list.evaluate((box) => box.scrollHeight - box.clientHeight)).toBe(0);
        await expect(card).toBeInViewport({ ratio: 1 });
        const picture = await card.screenshot({ animations: 'disabled' });
        const words = await page.locator('.message-list-contents').textContent();
        return { picture, words };
      };
      // The same letters with no mark on them, so that the lines break at the same places.
      const alone = await pictureOfCard((text) => stacked(text, 0));
      const beside = await pictureOfCard(stacked);
      expect(beside.words, `${name} has its marks on screen`).toContain('\u0F92\u0F92');
      const changed = await changedPixels(page, alone.picture, beside.picture);
      console.log(
        `${changed} pixels of the card changed by ${name}, ${width} px, text ${textSize}`,
      );
      expect.soft(changed, `${name} at ${width} px`).toBe(0);
    }
  }
});
