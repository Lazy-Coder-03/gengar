import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import {
  allMemories,
  createMemoriesApiFake,
  loginEnded,
  memoryRow,
  noConnection,
  oneMemory,
} from './memories-api-fake.ts';
import { createVisits, forgetMemories, MemoriesPage } from './memories-page.tsx';
import type { MemoryRow } from './memories-types.ts';
import type { Answer } from './types.ts';

const FAILED = 'The search did not work. Press Search to try again.';
const ENDED = 'Your login has ended.';
const place = { view: 'list' } as const;

let api: ReturnType<typeof createMemoriesApiFake>;
let visits: ReturnType<typeof createVisits>;
let isPhone: boolean;
const say = vi.fn();
const takeBack = vi.fn();
const onOpenMemory = vi.fn();
const onLoginEnded = vi.fn();
const reload = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 5, 9, 14, 5) });
  vi.clearAllMocks();
  isPhone = false;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)' && isPhone,
  }));
  vi.stubGlobal('location', { reload });
  // jsdom has none, and no layout that one could tell of.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  history.replaceState(null, '', '/memories/list');
  visits = createVisits();
  api = createMemoriesApiFake();
  api.readMemories.mockResolvedValue(allMemories([memoryRow('1'), memoryRow('2')]));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function page(isReloading = false) {
  return (
    <MemoriesPage
      place={place}
      api={api}
      visits={visits}
      chats={[]}
      areChatsLoading={false}
      isReloading={isReloading}
      hasLoginEnded={false}
      say={say}
      takeBack={takeBack}
      onLoginEnded={onLoginEnded}
      onOpenAll={() => {}}
      onOpenMemory={onOpenMemory}
      onOpenChat={() => {}}
    />
  );
}

async function settle(milliseconds = 0) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

async function show() {
  const view = render(page());
  await settle();
  return view;
}

function region() {
  return screen.getByRole('group', { name: 'Memories' });
}

function field() {
  return screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search all memories' });
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

/** Writes the words and sends them, as Enter in the field does. */
async function searchFor(words: string) {
  fireEvent.change(field(), { target: { value: words } });
  fireEvent.submit(field());
  await settle();
}

/** The next search waits for the answer that the test gives. */
function holdSearch() {
  let give = (_answer: Answer<MemoryRow[]>) => {};
  api.searchMemories.mockReturnValueOnce(
    new Promise((resolve) => {
      give = resolve;
    }),
  );
  return async (answer: Answer<MemoryRow[]>) => {
    give(answer);
    await settle();
  };
}

function found(...ids: string[]): Answer<MemoryRow[]> {
  return { ok: true, value: ids.map((id) => memoryRow(id)) };
}

function headings() {
  return screen.getAllByRole('heading', { level: 2 }).map(({ textContent }) => textContent);
}

function shownIds() {
  const links = within(region()).queryAllByRole('link');
  return links.map((link) => link.getAttribute('href')?.replace('/memories/', ''));
}

test('the field has its label, takes 300 characters and stands in the search landmark', async () => {
  await show();
  expect(field().type).toBe('search');
  expect(field().maxLength).toBe(300);
  expect(field().getAttribute('enterkeyhint')).toBe('search');
  expect(field().getAttribute('autocomplete')).toBe('off');
  expect(field().getAttribute('autocapitalize')).toBe('none');
  expect(field().closest('search')?.contains(button('Search'))).toBe(true);
  expect(button('Search').className).toContain('quiet-button');
});

test('Enter and the button send the words, and what is shown stays until the answer', async () => {
  await show();
  const answer = holdSearch();
  await searchFor(' tea ');
  expect(api.searchMemories).toHaveBeenCalledExactlyOnceWith('tea');
  await settle(199);
  expect(button('Search')).toBeDefined();
  await settle(1);
  expect(button('Searching')).toBeDefined();
  expect(headings()).toEqual(['Clear, 2']);
  await answer(found('2'));
  expect(button('Search')).toBeDefined();

  fireEvent.change(field(), { target: { value: 'coffee' } });
  fireEvent.click(button('Search'));
  await settle();
  expect(api.searchMemories).toHaveBeenLastCalledWith('coffee');
});

test('a second press for the same words, or a held Enter, sends nothing more', async () => {
  await show();
  holdSearch();
  await searchFor('tea');
  fireEvent.click(button('Search'));
  expect(api.searchMemories).toHaveBeenCalledOnce();
  // The browser submits nothing for a key that was stopped.
  expect(fireEvent.keyDown(field(), { key: 'Enter', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(true);
});

// jsdom has no layout, so this reads the stylesheet itself.
test('the button is as wide as its longer word, and the field is one that can be hit', () => {
  const styles = readFileSync(join(import.meta.dirname, 'memory-search.css'), 'utf8');
  expect(styles).toMatch(/\.memory-search-button::after \{[^}]*visibility: hidden;/);
  expect(styles).toMatch(/\.memory-search-button::after \{[^}]*content: "Searching";/);
  expect(styles).toMatch(/\.memory-search-field \{[^}]*min-height: 44px;/);
  expect(styles).toMatch(/\.memory-search-field \{[^}]*border: 1px solid var\(--color-edge\);/);
});

test('the answer stands in the place of the groups, in its order, each with its strength', async () => {
  await show();
  api.searchMemories.mockResolvedValue({
    ok: true,
    value: [memoryRow('9', { strength: 0.1 }), memoryRow('2', { strength: 0.7 })],
  });
  await searchFor('tea');
  expect(headings()).toEqual(['Closest to “tea”: 2']);
  expect(shownIds()).toEqual(['9', '2']);
  const facts = Array.from(document.querySelectorAll('.memory-list-facts'));
  expect(facts.map(({ textContent }) => textContent?.split(',')[0])).toEqual(['Faint', 'Strong']);
  expect(say.mock.calls).toEqual([['2 memories, the closest first.']]);

  // The rows are new under the finger.
  await settle(399);
  fireEvent.click(screen.getByRole('link', { name: /bed 9/ }));
  fireEvent.click(button('Clear'));
  expect(onOpenMemory).not.toHaveBeenCalled();
  await settle(1);
  fireEvent.click(screen.getByRole('link', { name: /bed 9/ }));
  expect(onOpenMemory).toHaveBeenCalledExactlyOnceWith('9');
});

test('a second answer of the same length is said again', async () => {
  await show();
  api.searchMemories.mockResolvedValue(found('2'));
  await searchFor('tea');
  await searchFor('coffee');
  expect(say.mock.calls).toEqual([['1 memory found.'], ['1 memory found.']]);
  expect(takeBack).toHaveBeenCalledWith('1 memory found.');
});

test('a search that finds nothing says so, with a way back to the groups', async () => {
  await show();
  await searchFor('tea');
  expect(headings()).toEqual(['Nothing found for “tea”.']);
  expect(screen.getByText('Try another word for it, or a topic.')).toBeDefined();
  expect(shownIds()).toEqual([]);
  expect(say.mock.calls).toEqual([['Nothing found.']]);
  await settle(400);
  fireEvent.click(button('Clear'));
  expect(headings()).toEqual(['Clear, 2']);
});

test('a search that failed is told under the field, with the words and the list kept', async () => {
  await show();
  api.searchMemories.mockResolvedValueOnce(noConnection);
  await searchFor('tea');
  const search = field().closest('search') as HTMLElement;
  expect(within(search).getByText(FAILED)).toBeDefined();
  // The status line says it, and an alert would say it twice.
  expect(screen.queryByRole('alert')).toBeNull();
  expect(say.mock.calls).toEqual([[FAILED]]);
  expect(field().value).toBe('tea');
  expect(headings()).toEqual(['Clear, 2']);

  // It moved the rows as it came.
  fireEvent.click(screen.getByRole('link', { name: /bed 1/ }));
  expect(onOpenMemory).not.toHaveBeenCalled();

  const answer = holdSearch();
  fireEvent.click(button('Search'));
  // What is shown stays until the answer.
  expect(screen.getByText(FAILED)).toBeDefined();
  expect(takeBack).toHaveBeenLastCalledWith(FAILED);
  await answer(found('2'));
  expect(screen.queryByText(FAILED)).toBeNull();
  expect(headings()).toEqual(['Closest to “tea”: 1']);
});

test('a search after the login ended', async () => {
  const { rerender } = await show();
  api.searchMemories.mockResolvedValue(loginEnded);
  await searchFor('tea');
  const search = within(field().closest('search') as HTMLElement);
  expect(search.getByText(ENDED)).toBeDefined();
  expect(region().textContent).not.toContain('Press Search');
  expect(say.mock.calls).toEqual([[ENDED]]);
  expect(field().value).toBe('tea');
  expect(shownIds()).toEqual(['1', '2']);
  // The page would load anew by itself, and lose the words.
  expect(onLoginEnded).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(search.getByRole('button', { name: 'Log in again' }));
  expect(reload).toHaveBeenCalledOnce();
  rerender(page(true));
  expect(screen.queryByText(ENDED)).toBeNull();
});

test.each([
  ['Clear', async () => void fireEvent.click(button('Clear'))],
  ['an empty field and Enter', () => searchFor('  ')],
  ['Escape in the field', async () => void fireEvent.keyDown(field(), { key: 'Escape' })],
])('%s brings the groups back at their old scroll', async (_, clear) => {
  await show();
  const answer = holdSearch();
  await searchFor('tea');
  region().scrollTop = 120;
  await answer(found('2'));
  expect(region().scrollTop).toBe(0);
  // A search from what another one found keeps where the groups were.
  region().scrollTop = 40;
  api.searchMemories.mockResolvedValueOnce(found('1'));
  await searchFor('coffee');
  await settle(400);
  await clear();
  await settle();
  expect(headings()).toEqual(['Clear, 2']);
  expect(region().scrollTop).toBe(120);
  expect(field().value).toBe('');
  expect(document.activeElement).toBe(field());
  expect(takeBack).toHaveBeenLastCalledWith('1 memory found.');
  expect(api.searchMemories).toHaveBeenCalledTimes(2);
});

test('an empty field and Enter leaves the groups where they are', async () => {
  await show();
  region().scrollTop = 120;
  await searchFor('');
  expect(region().scrollTop).toBe(120);
  expect(api.searchMemories).not.toHaveBeenCalled();
});

test('the field keeps the focus on a computer and gives it up on a phone', async () => {
  await show();
  field().focus();
  await searchFor('tea');
  expect(document.activeElement).toBe(field());
  isPhone = true;
  await searchFor('coffee');
  expect(document.activeElement).toBe(region());
  await settle(400);
  button('Clear').focus();
  fireEvent.click(button('Clear'));
  expect(headings()).toEqual(['Clear, 2']);
  expect(document.activeElement).toBe(region());
});

test('a pin among what was found shows in the list too, without a new search', async () => {
  await show();
  api.searchMemories.mockResolvedValueOnce(found('2', '1'));
  await searchFor('tea');
  await settle(400);
  const pinned = oneMemory('2', { isPinned: true, strength: 1 });
  api.readMemory.mockResolvedValue({ ok: true, value: pinned });
  fireEvent.click(button('Pin Waters bed 2 on dry days'));
  await settle();
  expect(shownIds()).toEqual(['2', '1']);
  expect(button('Remove pin from Waters bed 2 on dry days')).toBeDefined();
  await settle(400);
  fireEvent.click(button('Clear'));
  // The groups are still those of the last read.
  expect(headings()).toEqual(['Clear, 2']);
  expect(button('Remove pin from Waters bed 2 on dry days')).toBeDefined();
  expect(visits.memories.get('2')).toEqual(pinned);
  expect(api.searchMemories).toHaveBeenCalledOnce();
  expect(api.readMemories).toHaveBeenCalledOnce();
});

test('a later search wins', async () => {
  await show();
  const answerTea = holdSearch();
  const answerCoffee = holdSearch();
  await searchFor('tea');
  await searchFor('coffee');
  await answerCoffee(found('2'));
  await answerTea(found('1'));
  expect(headings()).toEqual(['Closest to “coffee”: 1']);
  expect(shownIds()).toEqual(['2']);
});

test('an answer after Clear', async () => {
  await show();
  api.searchMemories.mockResolvedValueOnce(found('2'));
  await searchFor('tea');
  await settle(400);
  const answer = holdSearch();
  await searchFor('coffee');
  say.mockClear();
  fireEvent.click(button('Clear'));
  await answer(found('9'));
  expect(headings()).toEqual(['Clear, 2']);
  expect(say).not.toHaveBeenCalled();
});

test('an answer after Escape changes nothing over the groups', async () => {
  await show();
  const answer = holdSearch();
  await searchFor('tea');
  region().scrollTop = 120;
  expect(fireEvent.keyDown(field(), { key: 'Escape' })).toBe(false);
  await answer(found('2'));
  expect(headings()).toEqual(['Clear, 2']);
  expect(region().scrollTop).toBe(120);
  expect(field().value).toBe('');
  expect(say).not.toHaveBeenCalled();
});

test('an answer after the page was left says nothing', async () => {
  const { unmount } = await show();
  const answer = holdSearch();
  await searchFor('tea');
  unmount();
  await answer(found('2'));
  expect(say).not.toHaveBeenCalled();
});

test('after a deleted chat the search is made again, and the place is kept', async () => {
  await show();
  api.searchMemories.mockResolvedValueOnce(found('1', '2'));
  await searchFor('tea');
  region().scrollTop = 40;
  api.searchMemories.mockResolvedValueOnce(found('2'));
  act(() => forgetMemories(visits));
  await settle();
  expect(shownIds()).toEqual(['2']);
  expect(region().scrollTop).toBe(40);
});

test('Escape is left to the browser while the groups stand', async () => {
  await show();
  expect(fireEvent.keyDown(field(), { key: 'Escape' })).toBe(true);
});

test('an Escape that ends a word of an input method leaves the search alone', async () => {
  await show();
  api.searchMemories.mockResolvedValueOnce(found('2'));
  await searchFor('tea');
  expect(fireEvent.keyDown(field(), { key: 'Escape', isComposing: true })).toBe(true);
  await settle();
  expect(field().value).toBe('tea');
  expect(shownIds()).toEqual(['2']);
});

describe('a chat deleted beside the list', () => {
  async function deleteChat() {
    act(() => forgetMemories(visits));
    await settle();
  }

  test('takes what was found with it when the search made again fails', async () => {
    await show();
    api.searchMemories.mockResolvedValueOnce(found('1', '2'));
    await searchFor('tea');
    region().scrollTop = 40;
    api.readMemories.mockResolvedValue(allMemories([memoryRow('2')]));
    api.searchMemories.mockResolvedValueOnce(noConnection);
    await deleteChat();
    expect(headings()).toEqual(['Clear, 1']);
    expect(shownIds()).toEqual(['2']);
    expect(screen.getByText(FAILED)).toBeDefined();
    expect(region().scrollTop).toBe(0);
  });

  test('sends no search again that failed', async () => {
    await show();
    api.searchMemories.mockResolvedValueOnce(noConnection);
    await searchFor('tea');
    await deleteChat();
    expect(api.searchMemories).toHaveBeenCalledOnce();
  });

  test('has a search under way asked anew, whose results start at the top', async () => {
    await show();
    api.searchMemories.mockResolvedValueOnce(found('1', '2'));
    await searchFor('tea');
    const answerFromBefore = holdSearch();
    await searchFor('coffee');
    region().scrollTop = 40;
    api.searchMemories.mockResolvedValueOnce(found('2'));
    await deleteChat();
    await answerFromBefore(found('1', '2'));
    expect(headings()).toEqual(['Closest to “coffee”: 1']);
    expect(region().scrollTop).toBe(0);
  });

  test('moves no row by the notice of a list that was not read again', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
    onTestFinished(() => void vi.restoreAllMocks());
    await show();
    api.searchMemories.mockResolvedValueOnce(found('1', '2'));
    await searchFor('tea');
    api.readMemories.mockResolvedValue(noConnection);
    const answer = holdSearch();
    await deleteChat();
    expect(screen.getByRole('alert')).toBeDefined();
    region().scrollTop = 500;
    await answer(found('2'));
    expect(shownIds()).toEqual(['2']);
    expect(region().scrollTop).toBe(500);
  });
});

describe('on return', () => {
  async function leaveAndReturn(leave: () => void) {
    leave();
    return show();
  }

  test('a search that fails brings the groups, from the top', async () => {
    const { unmount } = await show();
    api.searchMemories.mockResolvedValueOnce(found('2'));
    await searchFor('tea');
    api.searchMemories.mockResolvedValue(noConnection);
    await searchFor('coffee');
    region().scrollTop = 40;
    await leaveAndReturn(unmount);
    expect(field().value).toBe('tea');
    expect(screen.getByText(FAILED)).toBeDefined();
    expect(headings()).toEqual(['Clear, 2']);
    expect(region().scrollTop).toBe(0);
  });

  test.each([
    ['failed', noConnection],
    ['had no answer yet', undefined],
  ])('a search over the groups that %s is not made again', async (_, answer) => {
    const { unmount } = await show();
    const give = holdSearch();
    await searchFor('tea');
    if (answer) await give(answer);
    region().scrollTop = 120;
    await leaveAndReturn(unmount);
    expect(api.searchMemories).toHaveBeenCalledOnce();
    expect(field().value).toBe('tea');
    expect(headings()).toEqual(['Clear, 2']);
    expect(region().scrollTop).toBe(120);
  });

  test.each([
    ['failed', noConnection],
    ['had no answer yet', undefined],
  ])(
    'the results on the screen come back at their place when a later search %s',
    async (_, answer) => {
      const { unmount } = await show();
      api.searchMemories.mockResolvedValueOnce(found('1', '2'));
      await searchFor('tea');
      const give = holdSearch();
      await searchFor('coffee');
      if (answer) await give(answer);
      region().scrollTop = 40;
      api.searchMemories.mockResolvedValueOnce(found('1', '2'));
      await leaveAndReturn(unmount);
      expect(api.searchMemories.mock.calls).toEqual([['tea'], ['coffee'], ['tea']]);
      expect(headings()).toEqual(['Closest to “tea”: 2']);
      expect(region().scrollTop).toBe(40);
      // The words that are searched for, also when that fails.
      expect(field().value).toBe('tea');
    },
  );
});
