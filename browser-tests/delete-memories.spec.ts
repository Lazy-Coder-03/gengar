import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test';
import { createDatabasePool } from '../server/src/database.ts';
import { makeMemoryChats } from '../server/src/memory-chats.ts';
import { makeChat, REPLY_TIMEOUT, test } from './page-test.ts';

const LOOKING = 'Looking for the memories of this chat';
const LONG_LIST = 24;
// Where the list that has changed gets its new row. Enough rows stand under it to scroll to it.
const NEW_ROW = 15;

// For this long after the menu closed or opened no press counts.
const AFTER_THE_MENU_MILLISECONDS = 500;

let startedAt = 0;

test.beforeAll(() => {
  startedAt = Date.now();
});

test.afterAll(() => {
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  console.log(`delete-memories.spec.ts, ${test.info().project.name}: ${seconds} s`);
});

// Tibetan signs, each standing further up than the one before, and below `ཀ` further down.
function stacked(text: string) {
  const above = '\u0F7C'.repeat(90);
  const below = `ཀ${'\u0F92'.repeat(90)}`;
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

function memory(id: number, text = `Waters bed ${id} of the garden on dry days`) {
  return {
    id: String(id),
    text,
    kind: 'preference',
    isPinned: false,
    isReplaced: false,
    createdAt: '2026-12-20T10:00:00.000Z',
  };
}

function listsOf(deleted: ReturnType<typeof memory>[]) {
  return { deleted, staying: [], olderVersionsNote: 'Older versions are deleted with a memory.' };
}

function longList() {
  const deleted = Array.from({ length: LONG_LIST }, (_, index) => memory(index + 1));
  deleted[1] = { ...memory(2, stacked('keeps bees')), isPinned: true };
  deleted[3] = memory(4, 'Pays \u202Eeht\u2066 rent on Fridays');
  return deleted;
}

/** A chat whose reply is over, so that no sentence of the question changes under a test. */
async function makeQuietChat(request: APIRequestContext, name: string) {
  const chatId = await makeChat(request, name);
  await expect
    .poll(async () => (await request.get(`/api/chats/${chatId}`)).text(), REPLY_TIMEOUT)
    .not.toMatch(/"status":"running"/);
  return chatId;
}

async function setTextSize(page: Page, textSize: string) {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = size;
  }, textSize);
}

async function askToDelete(page: Page) {
  await page.getByRole('button', { name: 'Menu for this chat' }).click();
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  await page.locator('dialog.chat-menu').getByRole('button', { name: 'Delete' }).click();
  return page.getByRole('alertdialog');
}

function partsOf(page: Page) {
  const question = page.getByRole('alertdialog');
  return {
    question,
    middle: question.locator('.delete-question-middle'),
    number: question.locator('.chat-memories-number'),
    keep: question.locator('.delete-question-button[data-act="keep"]'),
    deleteButton: question.locator('.delete-question-button[data-act="delete"]'),
    rows: question.locator('.chat-memories-row'),
    rowKeeps: question.locator('.chat-memories-keep'),
  };
}

/** Whether the upper and the lower edge of an element are on the screen with nothing over them. */
function isSeen(element: Locator) {
  return element.evaluate((each) => {
    const { left, width, top, bottom } = each.getBoundingClientRect();
    return [top + 2, bottom - 2].every((y) =>
      each.contains(document.elementFromPoint(left + width / 2, y)),
    );
  });
}

/** The places of the scrolling part at which the number or a button of the foot is not seen. */
function placesThatHide(middle: Locator) {
  return middle.evaluate((band) => {
    const dialog = band.closest('dialog');
    const parts = [
      band.querySelector('.chat-memories-number'),
      ...(dialog?.querySelectorAll('.delete-question-button') ?? []),
    ];
    const hidden: number[] = [];
    const last = band.scrollHeight - band.clientHeight;
    const step = Math.max(Math.floor(band.clientHeight / 2), 1);
    for (let place = 0; place < last + step; place += step) {
      band.scrollTop = place;
      const isEachSeen = parts.every((part) => {
        if (!part) return false;
        const { left, width, top, bottom } = part.getBoundingClientRect();
        return [top + 2, bottom - 2].every((y) =>
          part.contains(document.elementFromPoint(left + width / 2, y)),
        );
      });
      if (!isEachSeen) hidden.push(place);
    }
    band.scrollTop = 0;
    return hidden;
  });
}

/** Goes with Tab through every Keep of the list and back, and each one is in sight when it stands. */
async function expectFocusedKeepsInSight(page: Page) {
  const { rowKeeps } = partsOf(page);
  const count = await rowKeeps.count();
  await rowKeeps.first().focus();
  for (let index = 0; index < count; index += 1) {
    if (index > 0) await page.keyboard.press('Tab');
    await expect(rowKeeps.nth(index)).toBeFocused();
    expect(await isSeen(rowKeeps.nth(index)), `Keep ${index + 1} going down`).toBe(true);
  }
  for (let index = count - 2; index >= 0; index -= 1) {
    await page.keyboard.press('Shift+Tab');
    await expect(rowKeeps.nth(index)).toBeFocused();
    expect(await isSeen(rowKeeps.nth(index)), `Keep ${index + 1} going up`).toBe(true);
  }
}

/** The marks of the second row draw nothing on the rows beside it or on its own word Pinned. */
async function expectMarksStayInTheirRow(page: Page) {
  const { rows } = partsOf(page);
  expect(await heightOfStack(page), 'a font that stacks Tibetan signs').toBeGreaterThan(20);
  const row = rows.nth(1);
  const around = [rows.nth(0), row.locator('.chat-memories-marks'), rows.nth(2)];
  await row.evaluate((each) => each.scrollIntoView({ block: 'center' }));
  const text = row.locator('bdi');
  for (const part of around) {
    const withMarks = await part.screenshot({ animations: 'disabled' });
    await text.evaluate((bdi: HTMLElement) => {
      bdi.style.visibility = 'hidden';
    });
    const without = await part.screenshot({ animations: 'disabled' });
    await text.evaluate((bdi: HTMLElement) => {
      bdi.style.visibility = '';
    });
    expect(withMarks.equals(without), `the marks stay off ${part}`).toBe(true);
  }
}

/** A long list, then the same with one more memory, which the server refuses the delete for. */
async function checkLongList(
  page: Page,
  request: APIRequestContext,
  size: { width: number; height: number; textSize: string; hasRoomForFailure?: boolean },
) {
  const chatId = await makeQuietChat(request, `Weed the plot, ${size.width}x${size.height}`);
  const before = longList();
  const after = [...before.slice(0, NEW_ROW), memory(99), ...before.slice(NEW_ROW)];
  await page.route(`**/api/chats/${chatId}/memories`, (route) =>
    route.fulfill({ json: listsOf(before) }),
  );
  await page.route(`**/api/chats/${chatId}`, (route) => {
    if (route.request().method() !== 'DELETE') return route.continue();
    const json = { error: 'The memories of this chat have changed', ...listsOf(after) };
    return route.fulfill({ status: 409, json });
  });
  await page.setViewportSize(size);
  await page.goto(`/chats/${chatId}`);
  await setTextSize(page, size.textSize);
  await askToDelete(page);
  const { middle, number, keep, deleteButton, rows } = partsOf(page);
  await expect(number).toHaveText(`${LONG_LIST} memories go`);
  expect(await placesThatHide(middle)).toEqual([]);
  await expectMarksStayInTheirRow(page);
  await expect(rows.nth(3).locator('bdi')).toHaveText('Pays [U+202E]eht[U+2066] rent on Fridays');
  expect(await middle.evaluate((band) => band.scrollWidth - band.clientWidth)).toBe(0);
  await expectFocusedKeepsInSight(page);

  await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
  await deleteButton.click();
  await expect(number).toHaveText(`${LONG_LIST + 1} memories go`);
  const newRow = rows.nth(NEW_ROW);
  await expect(newRow).toContainText('New in this list');
  // The list scrolls to it: it stands right under the number, with room for a number of two lines.
  const line = await number.evaluate((each) =>
    Number.parseFloat(getComputedStyle(each).lineHeight),
  );
  const gap = async () => {
    const above = await number.boundingBox();
    const below = await newRow.boundingBox();
    if (!above || !below) throw new Error('The list is not drawn');
    return below.y - above.y - above.height;
  };
  await expect.poll(gap).toBeLessThanOrEqual(line + 4);
  expect(await gap()).toBeGreaterThanOrEqual(-1);
  expect(await isSeen(keep)).toBe(true);
  expect(await isSeen(deleteButton)).toBe(true);
  // Without room for the failure the whole question scrolls, and the number may go with it.
  if (size.hasRoomForFailure !== false) expect(await placesThatHide(middle)).toEqual([]);
}

for (const size of [
  { width: 390, height: 844, textSize: '100%' },
  { width: 320, height: 480, textSize: '200%', hasRoomForFailure: false },
]) {
  test(`a long list at ${size.width} by ${size.height}, text ${size.textSize}`, async ({
    page,
    request,
  }) => {
    test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
    await checkLongList(page, request, size);
  });
}

test('a failure at 320 by 568 with text of 200 %, and Home from a row', async ({
  page,
  request,
}) => {
  test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
  await checkLongList(page, request, { width: 320, height: 568, textSize: '200%' });
  const { rowKeeps } = partsOf(page);
  await rowKeeps.nth(NEW_ROW + 4).focus();
  await page.keyboard.press('Home');
  const focused = page.locator('.chat-memories-keep:focus');
  await expect(focused).toHaveCount(1);
  await expect(rowKeeps.first()).toBeFocused();
  expect(await isSeen(focused)).toBe(true);
});

test('a long list and a failure without a scrollbar at 1280 by 800', async ({ page, request }) => {
  test.skip(test.info().project.name !== 'desktop', 'A desktop size');
  await checkLongList(page, request, { width: 1280, height: 800, textSize: '100%' });
  const failure = page.locator('.delete-question-failure');
  await expect(failure).toContainText('Look at the list');
  expect(await failure.evaluate((box) => box.scrollHeight - box.clientHeight)).toBe(0);
});

test('on its way, not loaded and late, the buttons and the name are in sight', async ({
  page,
  request,
}) => {
  test.skip(test.info().project.name !== 'phone', 'The sizes are those of a phone');
  const chatId = await makeQuietChat(request, 'Turn the compost');
  const reads: Route[] = [];
  await page.route(`**/api/chats/${chatId}/memories`, (route) => {
    reads.push(route);
  });
  const nextRead = async () => {
    await expect.poll(() => reads.length).toBeGreaterThan(0);
    return reads.shift() as Route;
  };
  const { question, middle, number, keep, deleteButton } = partsOf(page);
  const tryAgain = question.getByRole('button', { name: 'Try again' });

  for (const { width, height, textSize } of [
    { width: 844, height: 390, textSize: '100%' },
    { width: 320, height: 568, textSize: '200%' },
    { width: 320, height: 480, textSize: '200%' },
  ]) {
    const size = `${width} by ${height}`;
    await page.setViewportSize({ width, height });
    await page.goto(`/chats/${chatId}`);
    await setTextSize(page, textSize);
    await askToDelete(page);
    const first = await nextRead();
    await expect(question.getByText(LOOKING, { exact: true }).last()).toBeVisible();
    expect(await isSeen(keep), `Keep while on its way, ${size}`).toBe(true);
    expect(await isSeen(deleteButton), `Delete while on its way, ${size}`).toBe(true);

    await first.fulfill({ status: 500, json: { error: 'No list' } });
    await expect(tryAgain).toBeVisible();
    expect(await isSeen(keep), `Keep when not loaded, ${size}`).toBe(true);
    expect(await isSeen(tryAgain), `Try again, ${size}`).toBe(true);
    const view = await middle.boundingBox();
    const button = await tryAgain.boundingBox();
    if (!view || !button) throw new Error('The question is not drawn');
    expect(button.y, `top of Try again, ${size}`).toBeGreaterThanOrEqual(view.y);
    expect(button.y + button.height).toBeLessThanOrEqual(view.y + view.height + 0.5);
    // To the end at once, whichever part scrolls: a scroll by a key can still be under way.
    await question.evaluate((dialog) => {
      for (const part of [dialog, dialog.querySelector('.delete-question-middle')]) {
        if (part) part.scrollTop = part.scrollHeight;
      }
    });
    await page.keyboard.press('Shift+Tab');
    await expect(tryAgain).toBeFocused();
    expect(await isSeen(tryAgain), `Try again with the focus, ${size}`).toBe(true);

    // A press in the first moment of the question counts nowhere.
    await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
    await tryAgain.click();
    const second = await nextRead();
    await expect(question.getByText(LOOKING, { exact: true }).last()).toBeVisible();
    await second.fulfill({ json: listsOf(longList()) });
    await expect(number).toBeVisible();
    await expect.poll(() => middle.evaluate((band) => band.scrollTop), size).toBe(0);
    await expect(question.getByRole('heading', { level: 2 })).toBeInViewport();
  }
});

/** The chat list in view: the drawer on a phone, the column on a desktop. */
async function openChatList(page: Page) {
  if (test.info().project.name === 'desktop') return page.locator('.frame-column');
  await page.getByRole('button', { name: 'Open the chat list' }).click();
  return page.getByRole('dialog', { name: 'Chat list' });
}

test('a real delete keeps what was kept', async ({ page, request }) => {
  const url = process.env.GENGAR_DATABASE_URL;
  if (!url) throw new Error('GENGAR_DATABASE_URL is not set');
  const pool = createDatabasePool(url);
  const { manyMemoriesChatId } = await makeMemoryChats(pool).finally(() => pool.end());
  const chatId = manyMemoriesChatId;
  const listed = await (await request.get(`/api/chats/${chatId}/memories`)).json();
  const listedIds: string[] = listed.deleted.map((each: { id: string }) => each.id);
  expect(listedIds).toHaveLength(200);

  await page.goto(`/chats/${chatId}`);
  await askToDelete(page);
  const { middle, number, rowKeeps, deleteButton } = partsOf(page);
  await expect(number).toHaveText('200 memories go');
  expect(await placesThatHide(middle)).toEqual([]);
  const keptIds = [0, 99, 199].map((index) => listedIds[index]);
  // A press in the first moment of the question counts nowhere, so this waits for Delete to be ready.
  await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
  for (const index of [0, 99, 199]) {
    await rowKeeps.nth(index).click();
    await expect(rowKeeps.nth(index), `row ${index + 1}`).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(number).toHaveText('197 memories go, 3 kept');
  await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
  const answered = page.waitForResponse((response) => response.request().method() === 'DELETE');
  await deleteButton.click();
  const answer = await answered;
  expect(answer.status()).toBe(204);
  const sent = answer.request().postDataJSON();
  expect(sent.keptMemoryIds.toSorted()).toEqual(keptIds.toSorted());
  expect(sent.deletedMemoryIds.toSorted()).toEqual(
    listedIds.filter((id) => !keptIds.includes(id)).toSorted(),
  );
  await expect(page).toHaveURL('/');
  // A press in the first moment after the question closed counts nowhere.
  await page.waitForTimeout(AFTER_THE_MENU_MILLISECONDS);
  const list = await openChatList(page);
  await expect(list.locator('.chat-list-item').first()).toBeVisible();
  await expect(list.locator(`a[href="/chats/${chatId}"]`)).toHaveCount(0);

  const plainId = await makeQuietChat(request, `Rinse the cans, ${test.info().project.name}`);
  await page.goto(`/chats/${plainId}`);
  const question = await askToDelete(page);
  await expect(question.getByRole('button', { name: 'Keep', exact: true })).toBeFocused();
  await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
  await expect(number).toHaveCount(0);
  await deleteButton.click();
  await expect(question).toBeHidden();
  expect((await request.get(`/api/chats/${plainId}`)).status()).toBe(404);
});

for (const width of [320, 360, 375]) {
  test(`steady taps and a held Enter send one delete: ${width} px`, async ({ page, request }) => {
    test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
    await page.setViewportSize({ width, height: 740 });
    await page.clock.install();
    // The clock leaves the time of a press as it is, and the page compares the two.
    await page.addInitScript(() => {
      Object.defineProperty(Event.prototype, 'timeStamp', { get: () => performance.now() });
    });
    const sent: Route[] = [];
    let by = 'taps';
    await page.route('**/api/chats/*/memories', (route) =>
      route.fulfill({ json: listsOf([memory(1), memory(2)]) }),
    );
    await page.route(/\/api\/chats\/\d+$/, (route) => {
      if (route.request().method() !== 'DELETE') return route.continue();
      sent.push(route);
      // Taps meet a question that stands at Deleting. A held key meets a failed delete, after which
      // Delete can be pressed anew.
      if (by === 'a held Enter') return route.fulfill({ status: 500, json: { error: 'No' } });
    });

    for (by of ['taps', 'a held Enter']) {
      const chatId = await makeQuietChat(request, `Sort the pots, ${width}, ${by}`);
      await page.goto(`/chats/${chatId}`);
      await page.getByRole('button', { name: 'Menu for this chat' }).click();
      await page.clock.runFor(AFTER_THE_MENU_MILLISECONDS);
      await page.locator('dialog.chat-menu').getByRole('button', { name: 'Delete' }).click();
      const { deleteButton, number } = partsOf(page);
      await expect(number).toHaveText('2 memories go');
      // Delete starts its wait again when the movement that placed it ends. The clock of the test
      // does not move that movement, so it has to be over before the clock runs on.
      const { question } = partsOf(page);
      const waitForMovements = () =>
        expect
          .poll(() => question.evaluate((dialog) => dialog.getAnimations({ subtree: true }).length))
          .toBe(0);
      await waitForMovements();
      const before = sent.length;
      if (by === 'taps') {
        const box = await deleteButton.boundingBox();
        if (!box) throw new Error('Delete is not drawn');
        for (let taps = 0; taps < 16; taps += 1) {
          await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
          await page.clock.runFor(200);
        }
        await expect(deleteButton).toHaveText('Deleting');
      } else {
        await page.clock.runFor(1000);
        await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
        await page.keyboard.press('Tab');
        await expect(deleteButton).toBeFocused();
        await page.keyboard.down('Enter');
        await expect(question.locator('.delete-question-failure')).not.toBeEmpty();
        await waitForMovements();
        await page.clock.runFor(1000);
        await expect(deleteButton).toHaveAttribute('aria-disabled', 'false');
        for (let repeats = 0; repeats < 8; repeats += 1) {
          await page.keyboard.down('Enter');
          await page.clock.runFor(200);
        }
        await page.keyboard.up('Enter');
        await expect(deleteButton).toHaveText('Delete');
      }
      expect(sent.length - before, by).toBe(1);
    }
  });
}
