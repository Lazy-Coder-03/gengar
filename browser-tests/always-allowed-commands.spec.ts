import { expect, type Locator, type Page } from '@playwright/test';
import { placeOf, test } from './page-test.ts';

const VIEW = 'Always allowed commands';
// From this width the chat list is a column of the page, and below it a drawer.
const WIDE = 900;

/** The test answers for the server. The first command is the newest, and its id is 1. */
async function openPageWith(page: Page, ...commands: string[]) {
  const createdAt = '2026-01-05T09:30:00.000Z';
  const entries = commands.map((command, place) => ({ id: `${place + 1}`, command, createdAt }));
  const removedIds: string[] = [];
  await page.route('**/api/chats', (route) => route.fulfill({ json: { chats: [] } }));
  await page.route('**/api/always-allowed-commands', (route) => {
    const left = entries.filter(({ id }) => !removedIds.includes(id));
    return route.fulfill({ json: { alwaysAllowedCommands: left.toReversed() } });
  });
  await page.route('**/api/always-allowed-commands/*', (route) => {
    removedIds.push(route.request().url().split('/').at(-1) ?? '');
    return route.fulfill({ status: 204 });
  });
  await page.goto('/');
  return removedIds;
}

async function openView(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  if (width < WIDE) await page.getByRole('button', { name: 'Open the chat list' }).click();
  await page.getByRole('button', { name: VIEW }).click();
  await expect(removeButtons(page).first()).toBeVisible();
}

function view(page: Page) {
  return page.getByRole('region', { name: VIEW });
}

function removeButtons(page: Page) {
  return view(page).getByRole('button', { name: /^Remove / });
}

function entries(page: Page) {
  return view(page).getByRole('listitem');
}

function entry(page: Page, place: number) {
  return entries(page).nth(place);
}

// Tibetan signs, since in the code font the marks of Latin letters all stand in one place. Each sign
// stands further up than the one before, and each letter below `ཀ` further down.
function hostile(marks: number, turn: string) {
  const stack = `${'\u0F7C'.repeat(marks)}ཀ${'\u0F92'.repeat(marks)}`;
  const marked = `rm ${'q'.repeat(8)}`.replaceAll('q', `q${stack}`);
  const longLine = 'long-name-'.repeat(30);
  return [marked, `${turn}echo ${longLine}${turn}`, 'ls', `${turn}${marked}`].join('\n');
}

for (const { width, textSize } of [
  { width: 390, textSize: '100%' },
  { width: 320, textSize: '200%' },
]) {
  test(`a hostile command stays in its box, ${width} px, text ${textSize}`, async ({ page }) => {
    test.skip(test.info().project.name !== 'phone', 'The widths are those of a phone');
    await page.setViewportSize({ width, height: width === 320 ? 740 : 844 });

    /** What stands around the box of the command: the entry above, its own row, the entry below. */
    const picturesAround = async (command: string) => {
      await openPageWith(page, 'rm above.txt', command, 'rm below.txt');
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, textSize);
      await openView(page);
      const row = entry(page, 1).locator('.always-allowed-commands-row');
      const around = [entry(page, 0), row, entry(page, 2)];
      const pictures: Buffer[] = [];
      const showWhole = entry(page, 1).getByRole('button', { name: 'Show the whole command' });
      await expect(showWhole).toBeVisible();
      for (const isWhole of [false, true]) {
        if (isWhole) await showWhole.click();
        // The focus ring of what was pressed is no part of the picture.
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        for (const part of around) {
          pictures.push(await part.screenshot({ animations: 'disabled' }));
        }
        const scrolling = view(page).locator('.always-allowed-commands-box');
        for (const box of [page.locator('html'), scrolling]) {
          const hidden = await box.evaluate((element) => element.scrollWidth - element.clientWidth);
          expect(hidden, 'nothing scrolls sideways').toBe(0);
        }
      }
      return pictures;
    };

    // The same letters without a mark or a turn, so that the lines break at the same places.
    const harmless = await picturesAround(hostile(0, ''));
    const besideHostile = await picturesAround(hostile(90, '\u202E'));
    const changed = harmless.map(
      (picture, index) => !picture.equals(besideHostile[index] as Buffer),
    );
    expect(changed).toEqual([false, false, false, false, false, false]);
  });
}

test('Back and the heading stay while the list scrolls', async ({ page }) => {
  const commands = Array.from({ length: 30 }, (_, index) => `rm file-${index}.txt`);
  await openPageWith(page, ...commands);
  await openView(page);
  const back = view(page).getByRole('button', { name: 'Back' });
  const heading = view(page).getByRole('heading', { name: VIEW });
  const before = [await placeOf(back), await placeOf(heading)];
  const last = entry(page, 29);
  await expect(last).not.toBeInViewport();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(entry(page, 0)).not.toBeInViewport();
  expect([await placeOf(back), await placeOf(heading)]).toEqual(before);

  await heading.hover();
  await page.mouse.wheel(0, 200);
  const outside = await view(page).evaluate((panel) => {
    const around: number[] = [];
    for (let part = panel.parentElement; part; part = part.parentElement) {
      around.push(part.scrollHeight - part.clientHeight, part.scrollWidth - part.clientWidth);
    }
    return around;
  });
  expect(outside, 'only the list scrolls').toEqual(outside.map(() => 0));
  expect([await placeOf(back), await placeOf(heading)]).toEqual(before);
});

/** Presses where the button stood, whatever stands there now. */
async function tapAt(page: Page, place: { x: number; y: number }) {
  if (test.info().project.name === 'phone') await page.touchscreen.tap(place.x, place.y);
  else await page.mouse.click(place.x, place.y);
}

async function middleOf(button: Locator) {
  const box = await button.boundingBox();
  if (!box) throw new Error('The button is not drawn');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('a second tap does not remove the next entry', async ({ page }) => {
  await page.clock.install();
  const removedIds = await openPageWith(page, 'rm one.txt', 'rm two.txt', 'rm three.txt');
  await openView(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  // The pause after the list has come runs from a painted frame, which may be still to come.
  await page.clock.runFor(500);
  const place = await middleOf(removeButtons(page).first());
  await tapAt(page, place);
  // The entries, since a button has another name from the press until its entry goes.
  await expect(entries(page)).toHaveCount(2);
  expect(await middleOf(removeButtons(page).first())).toEqual(place);

  await tapAt(page, place);
  await page.clock.runFor(100);
  await tapAt(page, place);
  await page.clock.runFor(400);
  await tapAt(page, place);
  await expect(entries(page)).toHaveCount(1);
  expect(removedIds).toEqual(['1', '2']);
});

/** Goes on with Tab until the control has the focus. */
async function tabTo(page: Page, target: Locator) {
  for (let presses = 0; presses < 20; presses += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`Tab does not reach ${target}`);
}

test('the keyboard alone removes a command', async ({ page }) => {
  await page.clock.install();
  const removedIds = await openPageWith(page, 'rm one.txt', 'rm two.txt');
  if (test.info().project.name === 'phone') {
    await tabTo(page, page.getByRole('button', { name: 'Open the chat list' }));
    await page.keyboard.press('Enter');
  } else {
    // On a wide page the message field has the focus from the start.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  }
  const way = page.getByRole('button', { name: VIEW });
  await tabTo(page, way);
  await page.keyboard.press('Enter');
  const back = view(page).getByRole('button', { name: 'Back' });
  await expect(back).toBeFocused();

  const remove = (command: string) => removeButtons(page).and(page.getByLabel(command));
  await expect(remove('rm one.txt')).toBeVisible();
  await page.clock.runFor(500);
  await tabTo(page, remove('rm one.txt'));
  await page.keyboard.press('Enter');
  await expect(remove('rm two.txt')).toBeFocused();
  expect(removedIds).toEqual(['1']);
  await page.keyboard.press('Shift+Tab');
  await expect(back).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(way).toBeFocused();
});
