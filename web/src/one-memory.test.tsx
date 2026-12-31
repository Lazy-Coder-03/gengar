import { act, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, StrictMode } from 'react';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import {
  createMemoriesApiFake,
  loginEnded,
  memoryMissing,
  noConnection,
  oneMemory,
} from './memories-api-fake.ts';
import type { OneMemory as Memory } from './memories-types.ts';
import { createMemoryPins } from './memory-pin.tsx';
import { OneMemory } from './one-memory.tsx';
import type { Answer, ChatSummary } from './types.ts';

const FIFTH = '2026-01-05T09:30:00.000Z';
const NINTH = '2026-03-09T09:30:00.000Z';

function chat(id: string, title: string, archivedAt: string | null = null): ChatSummary {
  const rest = { firstWords: '', beganWithFilesAlone: false, hasRunningReply: false };
  return { id, title, archivedAt, createdAt: FIFTH, ...rest };
}

const chats = [chat('1', 'Weekend plans'), chat('2', 'Paint \u202Eeht', NINTH)];

let api: ReturnType<typeof createMemoriesApiFake>;
let props: Omit<ComponentProps<typeof OneMemory>, 'memoryId'>;

beforeEach(() => {
  vi.useFakeTimers();
  api = createMemoriesApiFake();
  const pins = createMemoryPins({ onRead: () => {}, onGone: () => {} });
  props = {
    api,
    visits: { keptTexts: new Map() },
    pinning: { pins, api: pins.watch(api), say: vi.fn(), takeBack: vi.fn() },
    chats,
    areChatsLoading: false,
    isReloading: false,
    hasLoginEnded: false,
    onLoginEnded: vi.fn(),
    onOpenAll: vi.fn(),
    onShowNewer: vi.fn(),
    onOpenChat: vi.fn(),
    say: vi.fn(),
    takeBack: vi.fn(),
    onRead: vi.fn(),
    onGone: vi.fn(),
    onDelete: vi.fn(),
    onCorrect: vi.fn(),
    takeLostFocus: vi.fn(),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

function page(memoryId: string, changes: Partial<typeof props> = {}) {
  return (
    <StrictMode>
      <OneMemory key={memoryId} memoryId={memoryId} {...props} {...changes} />
    </StrictMode>
  );
}

async function settle(milliseconds = 0) {
  await act(() => vi.advanceTimersByTimeAsync(milliseconds));
}

async function show(memory: Memory) {
  api.readMemory.mockResolvedValue({ ok: true, value: memory });
  const view = render(page(memory.id));
  await settle();
  return view;
}

/** Keeps every read waiting. The function given back answers them all. */
function holdReads() {
  const held: ((answer: Answer<Memory>) => void)[] = [];
  api.readMemory.mockImplementation(() => new Promise((resolve) => held.push(resolve)));
  return (answer: Answer<Memory>) => {
    for (const resolve of held.splice(0)) resolve(answer);
  };
}

function wholeDay(date: string) {
  const form = { day: 'numeric', month: 'long', year: 'numeric' } as const;
  return new Intl.DateTimeFormat(undefined, form).format(new Date(date));
}

function facts() {
  return screen.getAllByRole('term').map((name) => {
    return [name.textContent, name.nextElementSibling?.textContent];
  });
}

function itemsUnder(heading: string) {
  const list = screen.getByRole('heading', { level: 2, name: heading }).nextElementSibling;
  return Array.from(list?.children ?? [], (item) =>
    Array.from(item.children, ({ textContent }) => textContent),
  );
}

test('a memory shows its text, its facts and the way to all memories', async () => {
  await show(
    oneMemory('7', {
      text: 'Drinks tea',
      topics: ['tea', 'market'],
      strength: 0.7,
      lastUsedAt: NINTH,
    }),
  );
  expect(screen.getAllByRole('heading', { level: 2 })[0]?.textContent).toBe('Drinks tea');
  expect(facts()).toEqual([
    ['Strength', 'Strong'],
    ['Kind', 'Preference'],
    ['Topics', 'tea, market'],
    ['Learned', wholeDay(FIFTH)],
    ['Last used', wholeDay(NINTH)],
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'All memories' }));
  expect(props.onOpenAll).toHaveBeenCalledOnce();
});

test.each([
  ['changed_in_chat', 'Changed'],
  ['learned', 'Learned'],
] as const)('the day of a version made by %s is named %s', async (what, name) => {
  const history = [
    { what: 'pinned' as const, at: NINTH, before: [] },
    { what, at: NINTH, before: [] },
    { what: 'learned' as const, at: FIFTH, before: [] },
  ];
  // Also when the history holds more than the entries that came.
  await show(oneMemory('7', { createdAt: NINTH, history, historyCount: 260 }));
  expect(facts()[3]).toEqual([name, wholeDay(NINTH)]);
});

test('its pin stands between its text and its facts', async () => {
  await show(oneMemory('7', { text: 'Drinks tea' }));
  const button = screen.getByRole('button', { name: 'Pin Drinks tea' });
  const text = screen.getByRole('heading', { name: 'Drinks tea' });
  const [firstFact] = screen.getAllByRole('term');
  expect(text.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(button.compareDocumentPosition(firstFact as Element)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

test('the day of the first version stays Learned after a change', async () => {
  const history = [
    { what: 'changed_in_chat' as const, at: NINTH, before: [] },
    { what: 'learned' as const, at: FIFTH, before: [] },
  ];
  await show(oneMemory('7', { state: 'older', history, historyCount: 2 }));
  expect(facts()[3]).toEqual(['Learned', wholeDay(FIFTH)]);
});

test('a corrected memory keeps the day on which it was learned', async () => {
  const history = [
    { what: 'corrected' as const, at: NINTH, before: ['Waters the beds daily'] },
    { what: 'learned' as const, at: FIFTH, before: [] },
  ];
  await show(oneMemory('7', { history, historyCount: 2 }));
  expect(facts()[3]).toEqual(['Learned', wholeDay(FIFTH)]);
});

test('a history cut before the version was made leaves open whether it replaced one', async () => {
  const history = [{ what: 'pinned' as const, at: NINTH, before: [] }];
  await show(oneMemory('7', { history, historyCount: 260 }));
  expect(facts()[3]).toEqual(['Saved', wholeDay(FIFTH)]);
});

test('a pinned plan without topics or use says so, and its last day', async () => {
  await show(oneMemory('7', { kind: 'plan', isPinned: true, strength: 1, endsOn: '2027-03-31' }));
  expect(facts()).toEqual([
    ['Strength', 'Pinned, always strong'],
    ['Kind', 'Plan'],
    ['Topics', 'None'],
    ['Learned', wholeDay(FIFTH)],
    ['Last used', 'Not yet'],
    ['Ends', wholeDay('2027-03-31T12:00:00')],
  ]);
});

test('the last day is the same one west of Greenwich', async () => {
  vi.stubEnv('TZ', 'America/New_York');
  onTestFinished(() => void vi.unstubAllEnvs());
  await show(oneMemory('7', { kind: 'plan', endsOn: '2027-03-31' }));
  expect(facts().at(-1)?.[1]).toContain('31');
});

test('an end shows only for a plan or a project, and as it is when it is no day', async () => {
  const { unmount } = await show(oneMemory('7', { kind: 'decision', endsOn: '2027-03-31' }));
  expect(screen.queryByText('Ends')).toBeNull();
  unmount();
  await show(oneMemory('8', { kind: 'project', endsOn: 'infinity' }));
  expect(facts().at(-1)).toEqual(['Ends', 'infinity']);
});

test('each chat it came from is a link by its name, once, and says when it is archived', async () => {
  const sources = ['2', '1', '2', '5'].map((chatId, index) => ({
    chatId,
    addedAt: index === 0 ? NINTH : FIFTH,
  }));
  await show(oneMemory('7', { sources }));
  expect(itemsUnder('Where it came from')).toEqual([
    ['Paint [U+202E]eht', `${wholeDay(NINTH)}, archived`],
    ['Weekend plans', wholeDay(FIFTH)],
    // The page's list does not have this one.
    ['Chat', wholeDay(FIFTH)],
  ]);
  const link = screen.getByRole('link', { name: 'Weekend plans' });
  expect(link.getAttribute('href')).toBe('/chats/1');
  // A press with a modifier key is the browser's own.
  link.addEventListener('click', (event) => event.preventDefault(), { once: true });
  fireEvent.click(link, { ctrlKey: true });
  expect(props.onOpenChat).not.toHaveBeenCalled();
  expect(fireEvent.click(link)).toBe(false);
  expect(props.onOpenChat).toHaveBeenCalledExactlyOnceWith('1');
});

test.each([
  ['chat_deleted', 'Its chat was deleted.'],
  ['before_sources', 'It was saved before Gengar kept the chat of each memory.'],
] as const)('without a chat it says why: %s', async (sourcesGone, sentence) => {
  await show(oneMemory('7', { sources: [], sourcesGone }));
  const heading = screen.getByRole('heading', { name: 'Where it came from' });
  expect(heading.nextElementSibling?.textContent).toBe(sentence);
});

test('while the chat list loads, grey stands in the place of a name', async () => {
  api.readMemory.mockResolvedValue({ ok: true, value: oneMemory('7') });
  const { container, rerender } = render(page('7', { chats: [], areChatsLoading: true }));
  await settle();
  const link = screen.getByRole('link', { name: 'The name of this chat is loading' });
  expect(link.getAttribute('href')).toBe('/chats/1');
  expect(link.textContent).toBe('');
  expect(container.querySelectorAll('.skeleton')).toHaveLength(1);
  rerender(page('7'));
  expect(screen.getByRole('link', { name: 'Weekend plans' })).toBe(link);
  expect(container.querySelectorAll('.skeleton')).toHaveLength(0);
  // A name that is known stays while the list loads.
  rerender(page('7', { areChatsLoading: true }));
  expect(screen.getByRole('link', { name: 'Weekend plans' })).toBe(link);
  // A list that failed knows no name.
  rerender(page('7', { chats: [] }));
  expect(screen.getByRole('link', { name: 'Chat' })).toBe(link);
});

test('an earlier text with nothing to see is written as codes', async () => {
  const history = [{ what: 'corrected' as const, at: FIFTH, before: ['\u200B'] }];
  await show(oneMemory('7', { history }));
  expect(itemsUnder('History')[0]?.at(-1)).toBe('Before: “[U+200B]”');
});

test('the history has a sentence with its day for everything that happened', async () => {
  const sentences = [
    ['learned', 'Learned'],
    ['changed_in_chat', 'Changed in a chat'],
    ['corrected', 'Corrected by you'],
    ['came_up_again', 'Came up again'],
    ['pinned', 'Pinned'],
    ['unpinned', 'Pin removed'],
    ['pin_suggested', 'Gengar suggested a pin'],
    ['kept', 'Kept when its chat was deleted'],
    ['from_fact', 'Taken over from the facts Gengar kept before'],
  ] as const;
  const history = sentences.map(([what]) => ({
    what,
    at: NINTH,
    before: what === 'changed_in_chat' ? ['Drinks \u202Eaet', 'Likes tea'] : [],
  }));
  await show(oneMemory('7', { history, historyCount: 9 }));
  const before = ['Before: “Drinks [U+202E]aet”', 'Before: “Likes tea”'];
  expect(itemsUnder('History')).toEqual(
    sentences.map(([what, sentence]) => [
      sentence,
      wholeDay(NINTH),
      ...(what === 'changed_in_chat' ? before : []),
    ]),
  );
  expect(screen.queryByText(/are shown/)).toBeNull();
});

test('a long history shows every entry that came and says that there are more', async () => {
  const history = Array.from({ length: 200 }, () => ({
    what: 'came_up_again' as const,
    at: FIFTH,
    before: [],
  }));
  await show(oneMemory('7', { history, historyCount: 260 }));
  expect(screen.getAllByText('Came up again')).toHaveLength(200);
  expect(screen.getByText('The newest 200 of 260 are shown.')).toBeDefined();
});

test('nothing shows for 300 ms, then grey blocks, and the status line says what loads', async () => {
  const answer = holdReads();
  const { container } = render(page('7'));
  await settle(299);
  expect(container.querySelectorAll('.skeleton')).toHaveLength(0);
  expect(props.say).not.toHaveBeenCalled();
  await settle(1);
  expect(container.querySelectorAll('.skeleton')).toHaveLength(5);
  expect(props.say).toHaveBeenLastCalledWith('Loading the memory');
  answer({ ok: true, value: oneMemory('7') });
  await settle();
  expect(container.querySelectorAll('.skeleton')).toHaveLength(0);
  expect(props.takeBack).toHaveBeenLastCalledWith('Loading the memory');
});

test('a memory that did not load is read again by Try again', async () => {
  api.readMemory.mockResolvedValue(noConnection);
  render(page('7'));
  await settle();
  expect(screen.getByRole('alert').textContent).toBe('This memory did not load.');
  api.readMemory.mockResolvedValue({ ok: true, value: oneMemory('7') });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'All memories' }));
  await settle();
  expect(screen.getByRole('heading', { name: 'Waters bed 7 on dry days' })).toBeDefined();
});

test('a memory that is not there is gone', async () => {
  api.readMemory.mockResolvedValue(memoryMissing);
  render(page('7'));
  await settle();
  const sentence = 'This memory is gone. It was deleted, or its save was undone.';
  expect(screen.getByRole('alert').textContent).toBe(sentence);
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

test('an older version leads to the newer one, and keeps its text and history', async () => {
  await show(oneMemory('7', { state: 'older', newerId: '9' }));
  expect(screen.getByText('This is an older version. A newer one took its place.')).toBeDefined();
  expect(screen.getByRole('heading', { name: 'Waters bed 7 on dry days' })).toBeDefined();
  expect(itemsUnder('History')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Show the newer one' }));
  expect(props.onShowNewer).toHaveBeenCalledExactlyOnceWith('9');
});

test('an older version whose newer one was deleted says so', async () => {
  await show(oneMemory('7', { state: 'older' }));
  const sentence = 'This is an older version. The newer one was deleted.';
  expect(screen.getByText(sentence)).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Show the newer one' })).toBeNull();
});

test('an ended login is told with a way back in, but not while the page loads anew', async () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  api.readMemory.mockResolvedValue(loginEnded);
  const { rerender } = render(page('7', { isReloading: true }));
  await settle();
  expect(props.onLoginEnded).toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
  rerender(page('7'));
  expect(screen.getByRole('alert').textContent).toBe('Your login has ended.');
  fireEvent.click(screen.getByRole('button', { name: 'Log in again' }));
  expect(reload).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});

test('a memory that did not load is not told while the page loads anew for a login', async () => {
  api.readMemory.mockResolvedValue(noConnection);
  const { rerender } = render(page('7', { isReloading: true }));
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  rerender(page('7'));
  expect(screen.getByRole('alert').textContent).toBe('This memory did not load.');
});

test.each([
  ['the memory itself', { ok: true, value: oneMemory('7') }],
  ['a missing one', memoryMissing],
  ['no connection', noConnection],
  ['an ended login', loginEnded],
] as const)('an answer for a memory that was left changes nothing: %s', async (_, late) => {
  const answerLate = holdReads();
  const { rerender, container, unmount } = render(page('7'));
  await settle(300);
  api.readMemory.mockResolvedValue({ ok: true, value: oneMemory('8') });
  rerender(page('8'));
  await settle();
  const shown = container.innerHTML;
  vi.mocked(props.say).mockClear();
  answerLate(late);
  await settle(1000);
  expect(container.innerHTML).toBe(shown);

  // The page itself was left.
  const answerAfterThePage = holdReads();
  rerender(page('9'));
  unmount();
  answerAfterThePage(late);
  await settle(1000);
  expect(props.say).not.toHaveBeenCalled();
  expect(props.onLoginEnded).not.toHaveBeenCalled();
});

test('a memory opened from the list has its text at once', async () => {
  const answer = holdReads();
  const { container } = render(page('7', { knownText: 'Drinks \u202Eaet' }));
  const text = screen.getByRole('heading', { level: 2, name: 'Drinks [U+202E]aet' });
  await settle(300);
  // The rest comes under it, as with any other memory.
  const [skeleton] = container.querySelectorAll('.skeleton');
  expect(text.compareDocumentPosition(skeleton as Element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  answer({ ok: true, value: oneMemory('7', { text: 'Drinks \u202Eaet' }) });
  await settle();
  expect(screen.getAllByRole('heading', { level: 2 })[0]).toBe(text);
  expect(screen.getByRole('heading', { name: 'History' })).toBeDefined();
});

test('the read wins over the row', async () => {
  const answer = holdReads();
  render(page('7', { knownText: 'Drinks tea' }));
  answer({ ok: true, value: oneMemory('7', { text: 'Drinks coffee' }) });
  await settle();
  expect(screen.getByRole('heading', { name: 'Drinks coffee' })).toBeDefined();
  expect(screen.queryByText('Drinks tea')).toBeNull();
});

test('a known text stays over a failed read, but not when the memory is gone', async () => {
  api.readMemory.mockResolvedValue(noConnection);
  render(page('7', { knownText: 'Drinks tea' }));
  await settle();
  const text = screen.getByRole('heading', { name: 'Drinks tea' });
  const alert = screen.getByRole('alert');
  expect(text.compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  api.readMemory.mockResolvedValue(memoryMissing);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await settle();
  expect(screen.queryByText('Drinks tea')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('This memory is gone.');
});

test('a memory that was read before stands whole at once and is read again', async () => {
  const answer = holdReads();
  render(page('7', { knownMemory: oneMemory('7') }));
  expect(screen.getByRole('heading', { name: 'History' })).toBeDefined();
  const changed = oneMemory('7', { text: 'Drinks coffee' });
  answer({ ok: true, value: changed });
  await settle();
  expect(screen.getByRole('heading', { name: 'Drinks coffee' })).toBeDefined();
  expect(props.onRead).toHaveBeenLastCalledWith(changed);
});

test('a read that fails after an earlier one gives a lost focus back', async () => {
  const answer = holdReads();
  render(page('7', { knownMemory: oneMemory('7') }));
  vi.mocked(props.takeLostFocus).mockClear();
  answer(noConnection);
  await settle();
  expect(screen.queryByRole('link')).toBeNull();
  expect(props.takeLostFocus).toHaveBeenCalled();
});
