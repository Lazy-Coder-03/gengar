import { randomUUID } from 'node:crypto';
import {
  type APIRequestContext,
  test as base,
  expect,
  type Locator,
  type Page,
} from '@playwright/test';

export const WHOLE_REPLY = 'This is a scripted reply.';
// Five pieces, 600 ms apart, and time for a slow machine.
export const REPLY_TIMEOUT = { timeout: 15_000 };

/** Every test fails when the page does something its policy forbids, unless it names that. */
export const test = base.extend<{ violations: string[]; expectedViolations: string[] }>({
  expectedViolations: [[], { option: true }],
  violations: [
    async ({ context, expectedViolations }, use) => {
      const violations: string[] = [];
      // On the context, so that a page opened later in a test is watched too.
      await context.exposeFunction('reportViolation', (blocked: string) => {
        violations.push(blocked);
      });
      await context.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          Reflect.get(window, 'reportViolation')(`${event.violatedDirective} ${event.blockedURI}`);
        });
      });
      await use(violations);
      expect(violations).toEqual(expectedViolations);
    },
    { auto: true },
  ],
});

/** A chat with one message, whose reply starts to run. */
export async function makeChat(request: APIRequestContext, text: string): Promise<string> {
  const headers = { origin: 'http://localhost' };
  const created = await request.post('/api/chats', { headers });
  const { id } = await created.json();
  const data = { text, sendId: randomUUID() };
  const sent = await request.post(`/api/chats/${id}/messages`, { headers, data });
  expect(sent.status()).toBe(202);
  return id;
}

/** For a chat that a test answers for: the chat with that number in the database can have memories. */
export async function answerNoMemories(page: Page, chat: string) {
  await page.route(`**/api${chat}/memory-saves`, (route) =>
    route.fulfill({ json: { memorySaves: [] } }),
  );
}

export async function placeOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${locator}`);
  return { left: box.x, right: box.x + box.width, bottom: box.y + box.height };
}

/**
 * Waits for a frame that the browser draws, also where the test holds the clock: frames asked for in
 * the page are then only as real as that clock. By the end of it the page has got the scroll events
 * and the changes of size from before this call.
 */
export async function nextDrawnFrame(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          resolve();
        });
        observer.observe(document.documentElement);
      }),
  );
}
