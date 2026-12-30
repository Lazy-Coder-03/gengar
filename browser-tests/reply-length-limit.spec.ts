import { expect, type Page } from '@playwright/test';
import { answerNoMemories, test } from './page-test.ts';

const CHAT = '/chats/1';
const NOTE = 'This reply is too long or too complex to format, so it is shown as plain text.';
const MOST_MILLISECONDS = 1500;

function nestedImages(length: number): string {
  const depth = Math.floor(length / 6);
  return `${'!['.repeat(depth)}a${'](b)'.repeat(depth)}`;
}

function repeated(unit: string, length: number): string {
  return unit.repeat(Math.floor(length / unit.length));
}

const longCode = `\`\`\`ts\n${repeated('const a = b(c);\n', 20_000)}\`\`\``;

const ordinaryReply = [
  '# Plans for the garden',
  ...Array<string>(8).fill(repeated('Water the **leeks** and the `mint` early. ', 700)),
  repeated('- one bed of leeks\n', 1500),
  `| Bed | Plant |\n|---|---|\n${repeated('| north | leeks and mint |\n', 1500)}`,
  `\`\`\`ts\n${repeated('const a = b(c);\n', 1500)}\`\`\``,
].join('\n\n');

const longList = Array.from(
  { length: 40 },
  (_, index) => `${index + 1}. ${repeated('Water the **leeks** and the `mint` early. ', 200)}`,
).join('\n\n');

/** The test answers for the server. `sentAt` is when it first did. */
async function answerWithReply(page: Page, text: string) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const shared = {
    error: null,
    lastEventNumber: null,
    createdAt,
    files: [],
    toolCalls: [],
    commands: [],
  };
  const messages = [
    { ...shared, id: '1', role: 'user', text: 'Sum it up', status: null, sendId: 'a-1' },
    { ...shared, id: '2', role: 'assistant', text, status: 'done', sendId: null },
  ];
  const answer = { sentAt: Number.NaN };
  await answerNoMemories(page, CHAT);
  await page.route(`**/api${CHAT}`, (route) => {
    if (Number.isNaN(answer.sentAt)) answer.sentAt = performance.now();
    return route.fulfill({ json: { messages } });
  });
  return answer;
}

/** Opens the chat and leaves it at once. A page that stands still answers the press late. */
async function expectPageStaysUsable(page: Page, address: string, text: string) {
  // Enough for a page that stands still to be measured, rather than to end the test.
  test.setTimeout(90_000);
  const answer = await answerWithReply(page, text);
  await page.goto(address);
  await page.locator('article[data-role="assistant"]').waitFor({ timeout: 60_000 });
  const noteIsShown = await page.getByText(NOTE, { exact: true }).isVisible();
  await page.getByRole('button', { name: 'New chat' }).click();
  await page.getByRole('heading', { level: 1, name: 'New chat' }).waitFor();
  const milliseconds = Math.round(performance.now() - answer.sentAt);
  console.log(`New chat ${milliseconds} ms after the answer: ${test.info().title}`);

  expect.soft(noteIsShown, 'the note is shown').toBe(true);
  expect.soft(milliseconds, 'milliseconds until New chat').toBeLessThanOrEqual(MOST_MILLISECONDS);
}

for (const { name, text } of [
  { name: '20,000 characters of nested images', text: nestedImages(20_000) },
  {
    name: '20,000 characters of a web address with signs',
    text: `www.a.b${repeated('&a;', 19_992)}x`,
  },
  { name: '20,000 characters of open emphasis', text: repeated('*a_', 20_000) },
  { name: '5,900 closing brackets', text: ']'.repeat(5900) },
  { name: '99,000 characters of words after a bracket', text: `[${repeated('a ', 99_000)}` },
  {
    name: '40,000 characters in pieces of nested images',
    text: Array<string>(41).fill(nestedImages(990)).join('\n\n'),
  },
  {
    name: '100,000 characters of code with underlined headings under it',
    text: `\`\`\`\n${repeated('a\n', 100_000)}\`\`\`\n${repeated('a\n=\n', 5900)}`,
  },
  { name: '36,000 characters of one-letter paragraphs', text: repeated('a\n\n', 36_000) },
]) {
  test(`the page stays usable with a reply of ${name}`, async ({ page }) => {
    await expectPageStaysUsable(page, CHAT, text);
  });
}

test('the page stays usable when it opens the last chat with a slow reply', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('gengar.lastChat', '1'));
  await expectPageStaysUsable(page, '/', nestedImages(20_000));
});

test('an ordinary long reply, a long list and long code keep their look', async ({ page }) => {
  await answerWithReply(page, ordinaryReply);
  await page.goto(CHAT);
  const reply = page.locator('.reply-markdown');
  await expect(reply.getByRole('group', { name: 'Table' })).toBeVisible();
  await expect(reply.getByRole('group', { name: 'Code' })).toBeVisible();
  await expect(page.getByText(NOTE)).toHaveCount(0);

  await page.unroute(`**/api${CHAT}`);
  await answerWithReply(page, longList);
  await page.reload();
  await expect(reply.getByRole('listitem')).toHaveCount(40);
  await expect(page.getByText(NOTE)).toHaveCount(0);

  await page.unroute(`**/api${CHAT}`);
  await answerWithReply(page, longCode);
  await page.reload();
  await expect(reply).toHaveText(/^const a/);
  await expect(reply.getByRole('group', { name: 'Code' })).toBeVisible();
  await expect(page.getByText(NOTE)).toHaveCount(0);
});
