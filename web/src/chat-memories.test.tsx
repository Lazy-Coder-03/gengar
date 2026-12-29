import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { type ComponentProps, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatMemories } from './chat-memories.tsx';
import type { ChatMemory, ChatMemoryLists } from './types.ts';

type StayingMemory = ChatMemoryLists['staying'][number];

const NOTE = 'Older versions of a memory are not listed. They are deleted with it.';
const ELSEWHERE = 'It also came up in another chat.';
const OLDER_ELSEWHERE = 'An older version from another chat. It stays in the history.';

function memory(id: string, text: string, changes: Partial<ChatMemory> = {}): ChatMemory {
  return {
    id,
    text,
    kind: 'preference',
    isPinned: false,
    isReplaced: false,
    createdAt: '2026-12-20T10:00:00.000Z',
    ...changes,
  };
}

function staying(id: string, text: string, changes: Partial<StayingMemory> = {}): StayingMemory {
  return { ...memory(id, text), reason: ELSEWHERE, ...changes };
}

function listsOf(deleted: ChatMemory[], stay: StayingMemory[] = []): ChatMemoryLists {
  return { deleted, staying: stay, olderVersionsNote: NOTE };
}

const THREE = [
  memory('1', 'Is allergic to walnuts'),
  memory('2', 'Drinks tea without milk'),
  memory('3', 'Goes rowing on Tuesdays'),
];

const onToggleKept = vi.fn();

// jsdom has none.
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

type MemoriesProps = ComponentProps<typeof ChatMemories>;

function show(lists: ChatMemoryLists, props: Partial<MemoriesProps> = {}) {
  return render(
    <ChatMemories
      lists={lists}
      keptIds={new Set()}
      newIds={new Set()}
      canPress={true}
      onToggleKept={onToggleKept}
      {...props}
    />,
  );
}

function headings() {
  return screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
}

/** What stands in the row of a memory, one entry for each paragraph and button. */
function wordsInRow(text: string) {
  const row = screen.getByText(text).closest('li') as HTMLElement;
  return Array.from(row.querySelectorAll('p, button'), (part) => part.textContent);
}

test.each([
  [3, [], '3 memories go'],
  [1, [], '1 memory goes'],
  [3, ['2'], '2 memories go, 1 kept'],
  [3, ['1', '3'], '1 memory goes, 2 kept'],
  [2, ['1', '2'], 'No memory goes, 2 kept'],
  [0, [], 'No memory goes'],
  [3, ['1', '3'], '2 memories you wanted to keep', true],
])('of %i memories with %j kept the number says: %s', (count, kept, words, isGone = false) => {
  const lists = listsOf(THREE.slice(0, count), [staying('9', 'Speaks Welsh')]);
  show(lists, { keptIds: new Set(kept), isGone });
  expect(headings()[0]).toBe(words);
});

test('a kept memory that is no longer in the list is not counted', () => {
  show(listsOf(THREE), { keptIds: new Set(['2', '77']) });
  expect(headings()).toEqual(['2 memories go, 1 kept']);
});

test("the server's note stands under the number", () => {
  show(listsOf(THREE));
  expect(screen.getByRole('heading').nextElementSibling?.textContent).toBe(NOTE);
});

test("the server's note stands under the number: not where no memory is in the list", () => {
  show(listsOf([], [staying('9', 'Speaks Welsh')]));
  expect(screen.queryByText(NOTE)).toBeNull();
});

test("the server's note stands under the number: not once the chat is gone", () => {
  show(listsOf(THREE), { keptIds: new Set(['1']), isGone: true });
  expect(screen.queryByText(NOTE)).toBeNull();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
});

test('a list is there only for memories it has', () => {
  const { unmount } = show(listsOf(THREE));
  expect(screen.getAllByRole('list')).toHaveLength(1);
  unmount();
  show(listsOf([], [staying('9', 'Speaks Welsh')]));
  expect(screen.getAllByRole('list')).toHaveLength(1);
  expect(headings()).toEqual(['No memory goes', '1 memory stays']);
});

test("the memories stand in the server's order", () => {
  show(listsOf(THREE));
  const rows = within(screen.getByRole('list')).getAllByRole('listitem');
  expect(rows.map((row) => row.querySelector('bdi')?.textContent)).toEqual(
    THREE.map(({ text }) => text),
  );
});

test('the marks stand over the text, joined by commas', () => {
  show(
    listsOf([
      memory('1', 'All three', { isPinned: true, isReplaced: true }),
      memory('2', 'Only pinned', { isPinned: true }),
      memory('3', 'Only older', { isReplaced: true }),
      memory('4', 'No mark'),
    ]),
    { newIds: new Set(['1']) },
  );
  expect(wordsInRow('All three')).toEqual([
    'New in this list, Pinned, Older version',
    'All three',
    'Keep',
  ]);
  expect(wordsInRow('Only pinned')).toEqual(['Pinned', 'Only pinned', 'Keep']);
  expect(wordsInRow('Only older')).toEqual(['Older version', 'Only older', 'Keep']);
  expect(wordsInRow('No mark')).toEqual(['No mark', 'Keep']);
});

test('a memory that stays has its reason and no button', () => {
  show(
    listsOf(THREE.slice(0, 1), [
      staying('8', 'Speaks Welsh', { isPinned: true }),
      staying('9', 'Lived by the sea', { isReplaced: true }),
    ]),
  );
  expect(headings()).toEqual(['1 memory goes', '2 memories stay']);
  expect(wordsInRow('Speaks Welsh')).toEqual(['Pinned', 'Speaks Welsh', ELSEWHERE]);
  expect(wordsInRow('Lived by the sea')).toEqual(['Older version', 'Lived by the sea', ELSEWHERE]);
  expect(screen.getAllByRole('button')).toHaveLength(1);
});

test('an older version from another chat is told by its reason alone', () => {
  const older = staying('9', 'Lived by the sea', { isReplaced: true, reason: OLDER_ELSEWHERE });
  show(listsOf([], [older]));
  expect(wordsInRow('Lived by the sea')).toEqual(['Lived by the sea', OLDER_ELSEWHERE]);
});

test("the reason that takes the mark away is the server's own sentence", () => {
  const source = readFileSync(
    join(import.meta.dirname, '../../server/src/memory-delete.ts'),
    'utf8',
  );
  const reason = /const OLDER_FROM_ANOTHER_CHAT = '([^']+)';/.exec(source)?.[1] ?? 'none there';
  show(listsOf([], [staying('9', 'Lived by the sea', { isReplaced: true, reason })]));
  expect(wordsInRow('Lived by the sea')).toEqual(['Lived by the sea', reason]);
});

test('Keep is a toggle that names its memory', () => {
  show(listsOf(THREE), { keptIds: new Set(['2']) });
  const keep = screen.getByRole('button', { name: 'Keep Is allergic to walnuts' });
  expect(keep.textContent).toBe('Keep');
  expect(keep.getAttribute('aria-pressed')).toBe('false');
  const kept = screen.getByRole('button', { name: 'Kept Drinks tea without milk' });
  expect(kept.textContent).toBe('Kept');
  expect(kept.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(keep);
  fireEvent.click(kept);
  expect(onToggleKept.mock.calls).toEqual([['1'], ['2']]);
});

test('the name of Keep is cut after 80 characters', () => {
  show(listsOf([memory('1', 'x'.repeat(80)), memory('2', 'y'.repeat(81))]));
  const names = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'));
  expect(names).toEqual([`Keep ${'x'.repeat(80)}`, `Keep ${'y'.repeat(80)}…`]);
});

test('while no press counts no Keep can be pressed', () => {
  onToggleKept.mockClear();
  show(listsOf(THREE), { canPress: false });
  for (const button of screen.getAllByRole('button')) {
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // A disabled one would lose the focus.
    expect(button.hasAttribute('disabled')).toBe(false);
    fireEvent.click(button);
  }
  expect(onToggleKept).not.toHaveBeenCalled();
});

test('a character that would turn the text is drawn as its code, in its name too', () => {
  show(listsOf([memory('1', 'Pays \u202Eeht rent')], [staying('9', '\u2066Speaks Welsh')]));
  const [going, stays] = document.querySelectorAll('bdi');
  expect(going?.textContent).toBe('Pays [U+202E]eht rent');
  expect(stays?.textContent).toBe('[U+2066]Speaks Welsh');
  expect(going?.getAttribute('translate')).toBe('no');
  expect(stays?.getAttribute('translate')).toBe('no');
  expect(screen.getByRole('button', { name: 'Keep Pays [U+202E]eht rent' })).toBeTruthy();
});

test('only the text of a memory stands in its clip', () => {
  show(
    listsOf([memory('1', 'Is allergic to walnuts', { isPinned: true })], [staying('9', 'Welsh')]),
  );
  const clips = Array.from(document.querySelectorAll('.chat-memories-text'));
  expect(clips.map((clip) => clip.textContent)).toEqual(['Is allergic to walnuts', 'Welsh']);
});

// Its handler is another function at every render, as that of a page may be.
function Page({ lists }: { lists: ChatMemoryLists }) {
  const [keptIds, setKeptIds] = useState<ReadonlySet<string>>(new Set());
  const [newIds] = useState(new Set<string>());
  return (
    <ChatMemories
      lists={lists}
      keptIds={keptIds}
      newIds={newIds}
      canPress={true}
      onToggleKept={(id) => setKeptIds(new Set([...keptIds, id]))}
    />
  );
}

test('Keep draws one row', () => {
  const drawnIds: string[] = [];
  // A row reads the text of its memory whenever it is drawn.
  function counted<Kind extends ChatMemory>(entry: Kind): Kind {
    const { id, text } = entry;
    return Object.defineProperty({ ...entry }, 'text', {
      get() {
        drawnIds.push(id);
        return text;
      },
    });
  }
  const deleted = Array.from({ length: 200 }, (_, index) =>
    counted(memory(`go-${index}`, `Knows the song ${index}`)),
  );
  const lists = listsOf(deleted, [counted(staying('stay-0', 'Speaks Welsh'))]);

  render(<Page lists={lists} />);
  expect(new Set(drawnIds).size).toBe(201);

  for (const [index, words] of [
    [120, '199 memories go, 1 kept'],
    [7, '198 memories go, 2 kept'],
  ] as const) {
    const keep = screen.getAllByRole('button')[index] as HTMLElement;
    drawnIds.length = 0;
    fireEvent.click(keep);
    expect(new Set(drawnIds)).toEqual(new Set([`go-${index}`]));
    expect(headings()[0]).toBe(words);
  }
});

type MemoriesView = ReturnType<typeof show>;

function showAgain(view: MemoriesView, lists: ChatMemoryLists, props: Partial<MemoriesProps> = {}) {
  const usual = { keptIds: new Set<string>(), newIds: new Set<string>(), canPress: true };
  view.rerender(<ChatMemories lists={lists} {...usual} onToggleKept={onToggleKept} {...props} />);
}

test.each<[string, (keep: HTMLElement) => void, (keep: HTMLElement) => void]>([
  [
    'a finger',
    (keep) => fireEvent.pointerDown(keep),
    (keep) => fireEvent.click(keep, { detail: 1 }),
  ],
  ['a key', (keep) => fireEvent.keyDown(keep, { key: ' ' }), (keep) => fireEvent.click(keep)],
  [
    'a key that repeats',
    (keep) => fireEvent.keyDown(keep, { key: ' ' }),
    (keep) => {
      fireEvent.keyDown(keep, { key: ' ', repeat: true });
      fireEvent.click(keep);
    },
  ],
])('a press on Keep that began while none counts is ignored: %s', (by, goDown, comeUp) => {
  onToggleKept.mockClear();
  const lists = listsOf(THREE);
  const keptIds = new Set(['2']);
  const view = show(lists, { keptIds, canPress: false });
  const kept = screen.getByRole('button', { name: 'Kept Drinks tea without milk' });
  goDown(kept);
  // The delete failed, and presses count again.
  showAgain(view, lists, { keptIds });
  comeUp(kept);
  expect(onToggleKept).not.toHaveBeenCalled();
  // The next press is a whole one.
  goDown(kept);
  fireEvent.click(kept, { detail: by === 'a finger' ? 1 : 0 });
  expect(onToggleKept.mock.calls).toEqual([['2']]);
});

test('a held Enter presses Keep once', () => {
  show(listsOf(THREE));
  const [keep] = screen.getAllByRole('button') as [HTMLElement];
  expect(fireEvent.keyDown(keep, { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyDown(keep, { key: 'Enter', repeat: true })).toBe(false);
});

test('a changed list goes to its first new row, or to its start', () => {
  const scrolledTo: [string | null, unknown][] = [];
  HTMLElement.prototype.scrollIntoView = function note(options) {
    scrolledTo.push([this.textContent, options]);
  };
  const atTheTop = { block: 'start' };
  const view = show(listsOf(THREE));
  showAgain(view, listsOf(THREE.slice(1)), {});
  expect(scrolledTo).toEqual([[NOTE, atTheTop]]);

  const changed = listsOf(THREE);
  showAgain(view, changed, { newIds: new Set(['2', '3']) });
  expect(scrolledTo).toHaveLength(2);
  expect(scrolledTo[1]?.[0]).toContain('Drinks tea without milk');
  // A press on Keep scrolls nothing.
  showAgain(view, changed, { newIds: new Set(['2', '3']), keptIds: new Set(['1']) });
  expect(scrolledTo).toHaveLength(2);
});
