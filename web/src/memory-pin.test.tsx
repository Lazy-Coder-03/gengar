import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import type { MemoriesPlace } from './chat-address.ts';
import {
  allMemories,
  createMemoriesApiFake,
  done,
  loginEnded,
  memoryMissing,
  memoryRow,
  noConnection,
  oneMemory,
  pinRefused,
} from './memories-api-fake.ts';
import { createVisits, forgetMemories, forgetMemory, MemoriesPage } from './memories-page.tsx';
import type { OneMemory as Memory } from './memories-types.ts';
import type { Answer } from './types.ts';

const NOT_PINNED = 'Not pinned. Press Pin to try again.';
const STILL_PINNED = 'The pin is still there. Press Remove pin to try again.';
const CHANGED = 'This memory was changed meanwhile.';
const DELETED = 'This memory was deleted meanwhile.';
const NO_ANSWER = 'The server’s answer did not come. Press Pin to try again.';
const ENDED = 'Your login has ended.';
const TEXT = 'Drinks tea without milk';
const LIST: MemoriesPlace = { view: 'list' };

let api: ReturnType<typeof createMemoriesApiFake>;
let visits: ReturnType<typeof createVisits>;
const say = vi.fn();
const takeBack = vi.fn();
const onOpenMemory = vi.fn();
const onLoginEnded = vi.fn();
const reload = vi.fn();
const scrollIntoView = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 5, 9, 14, 5) });
  vi.clearAllMocks();
  vi.stubGlobal('location', { reload });
  // jsdom has none.
  Element.prototype.scrollIntoView = scrollIntoView;
  api = createMemoriesApiFake();
  visits = createVisits();
  answerWith(oneMemory('7', { text: TEXT }));
  history.replaceState(null, '', '/memories/list');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The server has this memory, whose pin can be set, and memory 8, which is Strong. */
function answerWith(memory: Memory) {
  const eight = oneMemory('8', { strength: 0.7 });
  api.readMemories.mockResolvedValue(allMemories([eight, memory]));
  api.readMemory.mockImplementation(async (id) => {
    if (id === memory.id) return { ok: true, value: memory };
    return id === '8' ? { ok: true, value: eight } : memoryMissing;
  });
  api.setMemoryPinned.mockImplementation(async (_, isPinned) => {
    answerWith({ ...memory, isPinned });
    return done;
  });
}

function page(place: MemoriesPlace) {
  return (
    <MemoriesPage
      place={place}
      api={api}
      visits={visits}
      chats={[]}
      areChatsLoading={false}
      isReloading={false}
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

async function look() {
  act(() => void window.dispatchEvent(new Event('focus')));
  await settle();
}

/** Shows the place, and waits until its buttons take a press. */
async function show(place: MemoriesPlace) {
  const { rerender } = render(page(place));
  await settle();
  await settle(400);
  async function goTo(next: MemoriesPlace) {
    history.pushState(null, '', '/memories');
    rerender(page(next));
    await settle();
    await settle(400);
  }
  return { goTo };
}

/** The next such request waits for the answer that the test gives. */
function hold<Value>(request: { mockReturnValueOnce(answer: Promise<Answer<Value>>): unknown }) {
  const { promise, resolve } = Promise.withResolvers<Answer<Value>>();
  request.mockReturnValueOnce(promise);
  return async (answer: Answer<Value>) => {
    resolve(answer);
    await settle();
  };
}

function holdPin() {
  const give = hold(api.setMemoryPinned);
  return (answer: Answer<undefined>) => {
    if (answer.ok) answerWith(oneMemory('7', { text: TEXT, isPinned: true }));
    return give(answer);
  };
}

function pinButton(name = `Pin ${TEXT}`) {
  return screen.getByRole('button', { name });
}

async function press(name?: string) {
  fireEvent.click(pinButton(name));
  await settle();
}

function rowOf(text: string) {
  return screen.getByRole('link', { name: text }).closest('li') as HTMLElement;
}

describe.each([
  ['a row', LIST],
  ['the page of a memory', { memoryId: '7' }],
])('on %s', (_, place) => {
  test('the button has a name with its memory, and is not in a link', async () => {
    await show(place);
    expect(pinButton().textContent).toBe('Pin');
    expect(pinButton().closest('a')).toBeNull();
    const isInRow = pinButton().closest('li') !== null;
    expect(pinButton().className.includes('quiet-button')).toBe(!isInRow);
  });

  test('a long memory is cut in the name after 80 characters, and its codes are written', async () => {
    answerWith(oneMemory('7', { text: `\u202E${'w'.repeat(90)}`, isPinned: true }));
    await show(place);
    const cut = `[U+202E]${'w'.repeat(72)}…`;
    expect(pinButton(`Remove pin from ${cut}`).textContent).toBe('Remove pin');
  });

  test('the button says Saving after 200 ms, then the other act', async () => {
    await show(place);
    const answer = holdPin();
    pinButton().focus();
    await press();
    expect(api.setMemoryPinned).toHaveBeenCalledExactlyOnceWith('7', true);
    await settle(199);
    expect(pinButton().textContent).toBe('Pin');
    expect(pinButton().getAttribute('aria-disabled')).toBe('true');
    await settle(1);
    expect(pinButton(`Saving ${TEXT}`).textContent).toBe('Saving');
    await answer(done);
    const button = pinButton(`Remove pin from ${TEXT}`);
    expect(button.getAttribute('aria-disabled')).toBe('false');
    expect(document.activeElement).toBe(button);
    expect(say).toHaveBeenLastCalledWith('Pinned.');
  });

  test('the button takes no press for 400 ms after its answer, nor any of steady taps', async () => {
    await show(place);
    await press();
    for (let tap = 0; tap < 4; tap += 1) {
      await settle(350);
      await press(`Remove pin from ${TEXT}`);
    }
    await settle(399);
    await press(`Remove pin from ${TEXT}`);
    expect(api.setMemoryPinned).toHaveBeenCalledOnce();
    await settle(400);
    await press(`Remove pin from ${TEXT}`);
    expect(api.setMemoryPinned).toHaveBeenLastCalledWith('7', false);
  });

  test.each([
    [false, NOT_PINNED],
    [true, STILL_PINNED],
  ])('a pin that did not change says so, pinned before: %s', async (isPinned, sentence) => {
    answerWith(oneMemory('7', { text: TEXT, isPinned }));
    await show(place);
    const name = isPinned ? `Remove pin from ${TEXT}` : `Pin ${TEXT}`;
    for (const answer of [noConnection, pinRefused]) {
      api.setMemoryPinned.mockResolvedValueOnce(answer);
      api.readMemory.mockClear();
      say.mockClear();
      await settle(400);
      await press(name);
      expect(screen.getByText(sentence)).toBeDefined();
      expect(say.mock.calls).toEqual([[sentence]]);
      expect(api.readMemory.mock.calls).toEqual([['7']]);
    }
    // Nothing sends it again but a press.
    await settle(60_000);
    expect(api.setMemoryPinned).toHaveBeenCalledTimes(2);
    takeBack.mockClear();
    const answer = holdPin();
    await press(name);
    // The words stay to be seen, and the empty line lets the same ones be said anew.
    expect(screen.getByText(sentence)).toBeDefined();
    expect(takeBack).toHaveBeenCalledExactlyOnceWith(sentence);
    await answer(done);
    expect(screen.queryByText(sentence)).toBeNull();
  });

  test('a pin whose answer was lost counts when the read has it', async () => {
    await show(place);
    api.setMemoryPinned.mockResolvedValueOnce(noConnection);
    answerWith(oneMemory('7', { text: TEXT, isPinned: true, strength: 1 }));
    await press();
    expect(pinButton(`Remove pin from ${TEXT}`)).toBeDefined();
    expect(say).toHaveBeenLastCalledWith('Pinned.');
    expect(screen.queryByText(NOT_PINNED)).toBeNull();
  });

  test('a failure comes into view only where its pin was pressed', async () => {
    const { goTo } = await show(place);
    api.setMemoryPinned.mockResolvedValueOnce(noConnection);
    await press();
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
    const answer = holdPin();
    await settle(400);
    await press();
    await goTo(place === LIST ? { memoryId: '7' } : LIST);
    await answer(noConnection);
    expect(screen.getByText(NOT_PINNED)).toBeDefined();
    expect(scrollIntoView).toHaveBeenCalledOnce();
  });

  test('a login that ended before the read is told too', async () => {
    await show(place);
    api.setMemoryPinned.mockResolvedValueOnce(noConnection);
    api.readMemory.mockResolvedValue(loginEnded);
    await press();
    expect(screen.getByText(ENDED)).toBeDefined();
  });

  test('a held Enter that came with the focus sends nothing', async () => {
    await show(place);
    // The browser makes no click of a key that was stopped.
    expect(fireEvent.keyDown(pinButton(), { key: 'Enter', repeat: true })).toBe(false);
  });

  test('a lost answer after which no read works either does not say what was stored', async () => {
    await show(place);
    api.setMemoryPinned.mockResolvedValueOnce(noConnection);
    api.readMemory.mockResolvedValue(noConnection);
    await press();
    expect(screen.getByText(NO_ANSWER)).toBeDefined();
    // Something in front of the server does not know either.
    const badGateway = { kind: 'refused', status: 502, sentence: 'Bad gateway' } as const;
    for (const [answer, sentence] of [
      [pinRefused, NOT_PINNED],
      [{ ok: false, failure: badGateway }, NO_ANSWER],
    ] as const) {
      await settle(400);
      api.setMemoryPinned.mockResolvedValueOnce(answer);
      await press();
      expect(screen.getByText(sentence)).toBeDefined();
    }
  });

  test('a memory that was changed meanwhile shows its new text, with the button for it', async () => {
    await show(place);
    api.setMemoryPinned.mockResolvedValueOnce(pinRefused);
    const newer = oneMemory('9', { text: 'Drinks coffee', isPinned: true });
    const older = oneMemory('7', { text: TEXT, state: 'older', newerId: '9' });
    api.readMemory.mockImplementation(async (id) => ({
      ok: true,
      value: id === '9' ? newer : older,
    }));
    await press();
    expect(screen.getByText(CHANGED)).toBeDefined();
    expect(say).toHaveBeenLastCalledWith(CHANGED);
    expect(screen.queryByText(TEXT)).toBeNull();
    expect(screen.getByText('Drinks coffee')).toBeDefined();
    await settle(400);
    answerWith(newer);
    await press('Remove pin from Drinks coffee');
    expect(api.setMemoryPinned).toHaveBeenLastCalledWith('9', false);
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(pinButton('Pin Drinks coffee')).toBeDefined();
  });

  test.each([
    ['gone', memoryMissing],
    [
      'replaced by one that is gone',
      { ok: true, value: oneMemory('7', { state: 'older', newerId: null }) },
    ],
  ] as const)('a memory that is %s has no button any more', async (_name, read) => {
    await show(place);
    api.setMemoryPinned.mockResolvedValueOnce(pinRefused);
    api.readMemory.mockResolvedValue(read);
    pinButton().focus();
    await press();
    expect(screen.getByText(DELETED)).toBeDefined();
    expect(say).toHaveBeenLastCalledWith(DELETED);
    expect(screen.getByText(TEXT)).toBeDefined();
    expect(screen.queryByRole('button', { name: /Drinks tea/ })).toBeNull();
    expect(document.activeElement?.className).toBe('memories-page');
  });

  test('a pin after the login ended', async () => {
    await show(place);
    api.setMemoryPinned.mockResolvedValueOnce(loginEnded);
    api.readMemory.mockClear();
    await press();
    expect(api.readMemory).not.toHaveBeenCalled();
    expect(screen.getByText(ENDED)).toBeDefined();
    expect(say).toHaveBeenLastCalledWith(ENDED);
    expect(pinButton()).toBeDefined();
    // The page would load anew by itself.
    expect(onLoginEnded).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Log in again' }));
    expect(reload).toHaveBeenCalledOnce();
  });

  test('a second press while the first is under way', async () => {
    const { goTo } = await show(place);
    const answer = holdPin();
    await press();
    await settle(600);
    await press(`Saving ${TEXT}`);
    // Also where the same memory stands in another place.
    await goTo(place === LIST ? { memoryId: '7' } : LIST);
    await press(`Saving ${TEXT}`);
    expect(api.setMemoryPinned).toHaveBeenCalledOnce();
    await answer(done);
    expect(pinButton(`Remove pin from ${TEXT}`)).toBeDefined();
    expect(say.mock.calls.filter(([words]) => words === 'Pinned.')).toHaveLength(1);
  });

  test('a pin answered after leaving', async () => {
    const { goTo } = await show(LIST);
    if (place !== LIST) await goTo(place);
    const answer = holdPin();
    await press();
    await goTo({ memoryId: '8' });
    await answer(done);
    const eight = 'Pin Waters bed 8 on dry days';
    expect(pinButton(eight)).toBeDefined();
    api.readMemories.mockReturnValue(new Promise(() => {}));
    await goTo(LIST);
    expect(within(rowOf(TEXT)).getByText('Pinned')).toBeDefined();
    expect(pinButton(eight)).toBeDefined();
    expect(say).not.toHaveBeenCalled();
  });

  test('a pin that failed after leaving is told nowhere', async () => {
    const { goTo } = await show(place);
    const answer = holdPin();
    await press();
    await goTo({ memoryId: '8' });
    await answer(noConnection);
    expect(screen.queryByText(NOT_PINNED)).toBeNull();
    await goTo(LIST);
    expect(screen.queryByText(NOT_PINNED)).toBeNull();
    expect(pinButton()).toBeDefined();
    expect(say).not.toHaveBeenCalled();
  });
});

test('the pins of several rows count one after the other while no row changes its height', async () => {
  await show(LIST);
  await press();
  await press('Pin Waters bed 8 on dry days');
  expect(api.setMemoryPinned.mock.calls).toEqual([
    ['7', true],
    ['8', true],
  ]);
  // The row itself opens only after its own pause.
  for (const wait of [350, 399]) {
    await settle(wait);
    fireEvent.click(screen.getByRole('link', { name: TEXT }));
  }
  expect(onOpenMemory).not.toHaveBeenCalled();
  await settle(400);
  fireEvent.click(screen.getByRole('link', { name: TEXT }));
  expect(onOpenMemory).toHaveBeenCalledExactlyOnceWith('7');
});

test('after a pin that changes the height of its row no row opens for 400 ms, nor by steady taps', async () => {
  // jsdom has no layout: here a row is as high as its words are long.
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  onTestFinished(() => rect.mockRestore());
  rect.mockImplementation(function rectOf(this: HTMLElement) {
    return new DOMRect(0, 0, 100, this.textContent.length);
  });
  await show(LIST);
  await press();
  const next = screen.getByRole('link', { name: /bed 8/ });
  for (let tap = 0; tap < 4; tap += 1) {
    await settle(350);
    fireEvent.click(next);
  }
  expect(onOpenMemory).not.toHaveBeenCalled();
  await settle(400);
  fireEvent.click(next);
  expect(onOpenMemory).toHaveBeenCalledExactlyOnceWith('8');
});

test('after a failure whose words scroll the list no row opens for 400 ms', async () => {
  await show(LIST);
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  onTestFinished(() => rect.mockRestore());
  scrollIntoView.mockImplementationOnce(() => rect.mockReturnValue(new DOMRect(0, -40)));
  api.setMemoryPinned.mockResolvedValueOnce(noConnection);
  await press();
  fireEvent.click(screen.getByRole('link', { name: /bed 8/ }));
  expect(onOpenMemory).not.toHaveBeenCalled();
});

test('while a pin is under way, and after a later read, a row opens at once', async () => {
  await show(LIST);
  const next = screen.getByRole('link', { name: /bed 8/ });
  const answer = holdPin();
  await press();
  fireEvent.click(next);
  expect(onOpenMemory).toHaveBeenCalledOnce();
  await answer(done);
  // The first read puts the row into its new group, and the second changes nothing.
  for (const opened of [1, 2]) {
    await look();
    fireEvent.click(screen.getByRole('link', { name: /bed 8/ }));
    expect(onOpenMemory).toHaveBeenCalledTimes(opened);
    await settle(400);
  }
});

test('the facts and the history of a memory follow with the read after its pin', async () => {
  await show({ memoryId: '7' });
  const at = '2026-06-09T08:00:00.000Z';
  const history = [{ what: 'pinned', at, before: [] }] satisfies Memory['history'];
  const pinned = oneMemory('7', { text: TEXT, isPinned: true, strength: 1, history });
  api.readMemory.mockResolvedValue({ ok: true, value: pinned });
  api.setMemoryPinned.mockResolvedValue(done);
  await press();
  expect(screen.getByText('Pinned, always strong')).toBeDefined();
  expect(screen.getByText('Pinned', { selector: 'li p' })).toBeDefined();
});

test('without its pin a memory has the strength of the read, and until then none', async () => {
  answerWith(oneMemory('7', { text: TEXT, isPinned: true, strength: 1 }));
  await show(LIST);
  const read = hold(api.readMemory);
  await press(`Remove pin from ${TEXT}`);
  expect(rowOf(TEXT).textContent).toContain('Pin removed, preference');
  await read({ ok: true, value: oneMemory('7', { text: TEXT, strength: 0.2 }) });
  expect(rowOf(TEXT).textContent).toContain('Fading, preference');
});

test('a list that was asked for before the pin does not bring the old state back', async () => {
  await show(LIST);
  const give = hold(api.readMemories);
  act(() => void window.dispatchEvent(new Event('focus')));
  answerWith(oneMemory('7', { text: TEXT, isPinned: true, strength: 1 }));
  await press();
  await give(allMemories([memoryRow('7', { text: TEXT })]));
  expect(pinButton(`Remove pin from ${TEXT}`)).toBeDefined();

  // One asked for later counts, also where the pin was removed elsewhere.
  answerWith(oneMemory('7', { text: TEXT }));
  await look();
  expect(pinButton()).toBeDefined();
});

test('the way back to a memory shows the pin that its row was given', async () => {
  const { goTo } = await show({ memoryId: '7' });
  await goTo(LIST);
  answerWith(oneMemory('7', { text: TEXT, isPinned: true, strength: 1 }));
  await press();
  api.readMemory.mockReturnValue(new Promise(() => {}));
  await goTo({ memoryId: '7' });
  expect(pinButton(`Remove pin from ${TEXT}`)).toBeDefined();
  expect(screen.getByText('Pinned, always strong')).toBeDefined();
});

test('the way back has no row of a memory that a pin found deleted', async () => {
  const { goTo } = await show(LIST);
  api.setMemoryPinned.mockResolvedValueOnce(pinRefused);
  api.readMemory.mockResolvedValueOnce(memoryMissing);
  await press();
  api.readMemories.mockReturnValue(new Promise(() => {}));
  await goTo({ memoryId: '8' });
  await goTo({ view: 'list' });
  expect(screen.getAllByRole('link')).toHaveLength(1);
});

test('a memory that took the place of another stands whole at once on its page', async () => {
  const { goTo } = await show(LIST);
  api.setMemoryPinned.mockResolvedValueOnce(pinRefused);
  const newer = oneMemory('9', { text: 'Drinks coffee' });
  api.readMemory.mockResolvedValue({ ok: true, value: newer });
  await press();
  api.readMemory.mockReturnValue(new Promise(() => {}));
  await goTo({ memoryId: '9' });
  expect(screen.getByRole('heading', { name: 'Drinks coffee' })).toBeDefined();
  expect(screen.getByRole('heading', { name: 'History' })).toBeDefined();
});

test('a failure goes when a later read has the pin that it was about', async () => {
  await show(LIST);
  const seven = memoryRow('7', { text: TEXT });
  api.searchMemories.mockResolvedValue({ ok: true, value: [seven] });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'tea' } });
  fireEvent.submit(screen.getByRole('searchbox'));
  await settle();
  await settle(400);
  api.setMemoryPinned.mockResolvedValueOnce(noConnection);
  api.readMemory.mockResolvedValueOnce(noConnection);
  await press();
  await look();
  expect(screen.getByText(NO_ANSWER)).toBeDefined();
  answerWith(oneMemory('7', { text: TEXT, isPinned: true, strength: 1 }));
  await look();
  expect(pinButton(`Remove pin from ${TEXT}`)).toBeDefined();
  expect(screen.queryByText(NO_ANSWER)).toBeNull();
});

test.each([
  ['its chat was deleted', done, () => forgetMemories(visits)],
  ['its chat was deleted, refused', pinRefused, () => forgetMemories(visits)],
  ['its save was undone', done, () => forgetMemory(visits, '7')],
])('the read after a pin does not bring a memory back after %s', async (_, answer, forget) => {
  await show(LIST);
  // With its read, so that its text is known here.
  await press();
  await settle(400);
  api.setMemoryPinned.mockResolvedValueOnce(answer);
  const read = hold(api.readMemory);
  await press(`Remove pin from ${TEXT}`);
  api.readMemories.mockResolvedValue(allMemories([memoryRow('8')]));
  api.readMemory.mockResolvedValue(memoryMissing);
  act(forget);
  await settle();
  await read({ ok: true, value: oneMemory('7', { text: TEXT, isPinned: true }) });
  expect(visits.memories.has('7')).toBe(false);
  expect(JSON.stringify(visits.pins.entryOf('7'))).not.toContain(TEXT);
});

test('a pin that failed while a chat was deleted is told all the same', async () => {
  await show(LIST);
  api.setMemoryPinned.mockResolvedValueOnce(pinRefused);
  const read = hold(api.readMemory);
  await press();
  act(() => forgetMemories(visits));
  await read({ ok: true, value: oneMemory('7', { text: TEXT }) });
  expect(screen.getByText(NOT_PINNED)).toBeDefined();
  expect(say).toHaveBeenLastCalledWith(NOT_PINNED);
});

test('a pin on a memory that stays shows after a chat was deleted while it was under way', async () => {
  await show(LIST);
  const answer = holdPin();
  await press();
  act(() => forgetMemories(visits));
  await settle();
  await settle(400);
  await press(`Saving ${TEXT}`);
  expect(api.setMemoryPinned).toHaveBeenCalledOnce();
  api.readMemory.mockResolvedValue(noConnection);
  await answer(done);
  expect(pinButton(`Remove pin from ${TEXT}`)).toBeDefined();
});

test('a memory found deleted counts as current again only from a later read on', async () => {
  const pins = createVisits().pins;
  const row = memoryRow('7', { text: TEXT });
  const watched = pins.watch(api);
  api.setMemoryPinned.mockResolvedValueOnce(pinRefused);
  api.readMemory.mockResolvedValueOnce(memoryMissing);
  const pressed = pins.press(api, row, true);
  const giveEarly = hold(api.readMemories);
  const early = watched.readMemories();
  await pressed;
  await giveEarly(allMemories([row]));
  await early;
  expect(pins.entryOf('7')?.outcome?.sentence).toBe(DELETED);
  await watched.readMemories();
  expect(pins.entryOf('7')?.outcome).toBeUndefined();
});

test('a list from before a memory was replaced does not bring its old text back', async () => {
  await show(LIST);
  const refuse = hold(api.setMemoryPinned);
  await press();
  const give = hold(api.readMemories);
  act(() => void window.dispatchEvent(new Event('focus')));
  const newer = oneMemory('9', { text: 'Drinks coffee' });
  api.readMemory.mockResolvedValue({ ok: true, value: newer });
  await refuse(pinRefused);
  await give(allMemories([memoryRow('7', { text: TEXT })]));
  expect(screen.getByText('Drinks coffee')).toBeDefined();
});

test('a newer version that is an older one too is not followed', async () => {
  await show(LIST);
  api.setMemoryPinned.mockResolvedValueOnce(pinRefused);
  api.readMemory.mockClear();
  // As only a server with a fault answers. After ten the test would else never end.
  api.readMemory.mockImplementation(async (id) => {
    if (api.readMemory.mock.calls.length > 10) return noConnection;
    return { ok: true, value: oneMemory(id, { state: 'older', newerId: '9' }) };
  });
  await press();
  expect(api.readMemory.mock.calls).toEqual([['7'], ['9']]);
  expect(screen.getByText(NOT_PINNED)).toBeDefined();
});

test('an older version, and a memory that did not load, have no pin', async () => {
  answerWith(oneMemory('7', { text: TEXT, state: 'older', newerId: '8' }));
  const { goTo } = await show({ memoryId: '7' });
  expect(screen.queryByRole('button', { name: /^Pin/ })).toBeNull();
  api.readMemory.mockResolvedValue(noConnection);
  await goTo({ memoryId: '8' });
  expect(screen.queryByRole('button', { name: /^Pin/ })).toBeNull();
});
