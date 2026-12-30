import { expect, type Page } from '@playwright/test';
import { answerNoMemories, test } from './page-test.ts';

const CHAT = '/chats/1';
const MOST_MILLISECONDS = 1500;
const letters = 'aא'.repeat(30_000);
const bengali = 'গাছে জল দিই। '.repeat(7600);
const alphabets = 'aж'.repeat(49_000);
const bar = '\u001b[2K\u001b[1G\u001b[32m#\u001b[0m 12% '.repeat(4260);
const lines = `${'aא bב\n'.repeat(10_000)}end`;

/** The test answers for the server. `sentAt` is when it first did. */
async function answerWith(page: Page, sent: string, reply: string) {
  const shared = {
    error: null,
    lastEventNumber: null,
    createdAt: '2026-01-05T09:30:00.000Z',
    files: [],
    toolCalls: [],
    commands: [],
  };
  const messages = [
    { ...shared, id: '1', role: 'user', text: sent, status: null, sendId: 'a-1' },
    { ...shared, id: '2', role: 'assistant', text: reply, status: 'done', sendId: null },
  ];
  const answer = { sentAt: Number.NaN };
  await answerNoMemories(page, CHAT);
  await page.route(`**/api${CHAT}`, (route) => {
    if (Number.isNaN(answer.sentAt)) answer.sentAt = performance.now();
    return route.fulfill({ json: { messages } });
  });
  return answer;
}

for (const { name, sent, reply } of [
  { name: 'a reply', sent: 'Say it back', reply: letters },
  { name: 'two alphabets in a reply', sent: 'Say it back', reply: alphabets },
  { name: 'code in a reply', sent: 'Say it back', reply: `\`\`\`\n${lines}\n\`\`\`` },
  { name: 'a sent message', sent: letters, reply: 'Done.' },
  { name: 'a pasted progress bar', sent: bar, reply: 'Done.' },
  { name: 'a sent message in Bengali', sent: bengali, reply: 'Done.' },
]) {
  test(`long text that is slow to lay out does not hold the page: ${name}`, async ({ page }) => {
    test.setTimeout(90_000);
    const answer = await answerWith(page, sent, reply);
    await page.goto(CHAT);
    await page.locator('article[data-role="assistant"]').waitFor({ timeout: 60_000 });
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.getByRole('heading', { level: 1, name: 'New chat' }).waitFor();
    const milliseconds = Math.round(performance.now() - answer.sentAt);
    console.log(`New chat ${milliseconds} ms after the answer: ${name}`);
    expect(milliseconds).toBeLessThanOrEqual(MOST_MILLISECONDS);
  });
}

test('such text is copied unchanged', async ({ page }) => {
  for (const text of [letters, bengali.trim(), bar.trim(), lines]) {
    await answerWith(page, text, 'Done.');
    await page.goto(CHAT);
    const words = page.locator('.messages-words');
    await words.waitFor();
    const copied = await words.evaluate((element) => {
      getSelection()?.selectAllChildren(element);
      return getSelection()?.toString();
    });
    expect(copied === text, `${copied?.length} of ${text.length} characters`).toBe(true);
    await page.unroute(`**/api${CHAT}`);
  }
});
