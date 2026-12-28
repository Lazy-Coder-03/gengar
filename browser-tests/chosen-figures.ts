import type { Page } from '@playwright/test';

/** What a test chooses of a chat's figures. The rest is the development server's own. */
export type ChosenFigures = {
  // Of each reply that has ended. One that runs has no cost or context use yet.
  reply?: {
    model?: string;
    effort?: string;
    costUsd?: number | null;
    usage?: object | null;
    contextUse?: { tokens: number; limitTokens: number; parts: object[] } | null;
  };
  credit?: { usedUsd: number; sizeUsd: number; cycleStart: string; cycleEnd: string };
  // Every message is refused with this and does not reach the server.
  refusedSend?: { status: number; sentence: string };
};

/** The page reads the object at each request, so a test may change it between two of them. */
export async function chooseFigures(page: Page, figures: ChosenFigures) {
  await page.route(/\/api\/chats\/\d+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const chat = await response.json();
    for (const message of chat.messages) {
      const hasEnded = message.role === 'assistant' && message.status !== 'running';
      if (hasEnded) Object.assign(message, figures.reply);
    }
    await route.fulfill({ response, json: chat });
  });
  await page.route('**/api/credit', async (route) => {
    if (!figures.credit) return route.fallback();
    await route.fulfill({ json: figures.credit });
  });
  await page.route('**/api/chats/*/messages', async (route) => {
    if (!figures.refusedSend) return route.fallback();
    const { status, sentence } = figures.refusedSend;
    await route.fulfill({ status, json: { error: sentence } });
  });
}
