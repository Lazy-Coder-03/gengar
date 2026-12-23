import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('the page loads under its policy', async ({ page }) => {
  const violations: string[] = [];
  await page.exposeFunction('reportViolation', (blocked: string) => violations.push(blocked));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      Reflect.get(window, 'reportViolation')(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });

  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  expect(response?.headers()['content-security-policy']).toContain("default-src 'none'");
  await expect(page).toHaveTitle(/Gengar/);
  expect(violations).toEqual([]);

  // The policy refuses this script. Its report comes after any the page caused, and shows that
  // reports arrive at all.
  await page.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'document.title = "changed"';
    document.head.append(script);
  });
  await expect.poll(() => violations).not.toEqual([]);
  expect(violations).toEqual(['script-src-elem inline']);
});

test('a reply is still running after its first words', async ({ request }) => {
  const headers = { origin: 'http://localhost' };
  const created = await request.post('/api/chats', { headers });
  const { id: chatId } = await created.json();
  const data = { text: 'What can I cook with leeks?', sendId: randomUUID() };
  const sent = await request.post(`/api/chats/${chatId}/messages`, { headers, data });
  expect(sent.status()).toBe(202);
  const { replyId } = await sent.json();

  async function readReply() {
    const read = await request.get(`/api/chats/${chatId}`);
    const { messages } = await read.json();
    return messages.at(-1);
  }
  await expect.poll(async () => (await readReply()).text, { intervals: [100] }).not.toBe('');
  // Without the pause every word is saved at once, up to the full stop.
  expect(await readReply()).toMatchObject({
    id: replyId,
    status: 'running',
    text: expect.stringMatching(/^This [^.]*$/),
  });
});
