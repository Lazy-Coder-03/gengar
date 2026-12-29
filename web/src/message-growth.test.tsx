import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HEIGHT_CHANGED, type HeightChange, LineGrowth } from './message-growth.ts';
import type { ReadMemories } from './reply-parts.ts';

// jsdom has no layout: here the parts of all messages stand under each other, as high as they say.
beforeEach(() => {
  const heightOf = (part: Element) => Number(part.getAttribute('data-height') ?? 0);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const parts = [...document.querySelectorAll('[data-height]')];
    const isBefore = (part: Element) =>
      part.compareDocumentPosition(this) === Node.DOCUMENT_POSITION_FOLLOWING;
    const top = parts.filter(isBefore).reduce((sum, part) => sum + heightOf(part), 0);
    const inside = [...this.querySelectorAll('[data-height]')];
    const height = heightOf(this) + inside.reduce((sum, part) => sum + heightOf(part), 0);
    return new DOMRect(0, top, 358, height);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Part = [kind: 'text' | 'steps' | 'memory', key: string, height: number];
const CLASS_NAMES = { text: 'reply-markdown', steps: 'reply-steps', memory: 'remembered-line' };

function Chat({ replies, memories }: { replies: Part[][]; memories: ReadMemories }) {
  const contentsRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={contentsRef}>
        {replies.map((parts, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: no reply comes between two others here
          <div key={index}>
            <article>
              {parts.map(([kind, key, height]) => (
                <div key={key} className={CLASS_NAMES[kind]} data-height={height} />
              ))}
            </article>
          </div>
        ))}
      </div>
      <LineGrowth contentsRef={contentsRef} memories={memories} />
    </>
  );
}

const noSaves = (): ReadMemories => ({ saves: [], unreadStepIds: new Set() });

/** What the list hears when a chat changes, with the saves of the chat or without them. */
function changesToldOf(before: Part[][], after: Part[][], { withSaves = true } = {}) {
  const heard: [bottomBefore: number, grewBy: number][][] = [];
  const memories = noSaves();
  const { container, rerender } = render(<Chat replies={before} memories={memories} />);
  container.addEventListener(HEIGHT_CHANGED, (event) => {
    const { detail } = event as CustomEvent<HeightChange[]>;
    heard.push(detail.map(({ bottomBefore, grewBy }) => [bottomBefore, grewBy]));
  });
  rerender(<Chat replies={after} memories={withSaves ? noSaves() : memories} />);
  return heard;
}

const FIRST: Part = ['text', 'first', 100];
const LAST: Part = ['text', 'last', 300];

test.each<[string, Part[], Part[], [bottomBefore: number, grewBy: number][]]>([
  [
    'a line that gets lower',
    [FIRST, ['memory', 'a', 90], LAST],
    [FIRST, ['memory', 'a', 60], LAST],
    [[190, -30]],
  ],
  [
    'a run of step lines that becomes several remembered lines',
    [FIRST, ['steps', 'run', 44], LAST],
    [FIRST, ['memory', 'a', 60], ['memory', 'b', 90], LAST],
    [[144, 106]],
  ],
  [
    'a run that a remembered line cuts in two',
    [FIRST, ['steps', 'run', 88], LAST],
    [FIRST, ['steps', 'run', 44], ['memory', 'a', 60], ['steps', 'rest', 44], LAST],
    [
      [188, -44],
      [188, 104],
    ],
  ],
  [
    'a line that comes with no line before it',
    [FIRST, LAST],
    [FIRST, LAST, ['memory', 'a', 60]],
    [[400, 60]],
  ],
  [
    'text that grows meanwhile is not of the lines',
    [['memory', 'a', 90], FIRST],
    [
      ['memory', 'a', 60],
      ['text', 'first', 150],
    ],
    [[90, -30]],
  ],
])('%s', (_, before, after, changes) => {
  expect(changesToldOf([before], [after])).toEqual([changes]);
});

test('lines of several replies are told of at once, from top to bottom', () => {
  const before: Part[][] = [[['memory', 'a', 90]], [FIRST, ['memory', 'b', 90]], [LAST]];
  const after: Part[][] = [[['memory', 'a', 60]], [FIRST, ['memory', 'b', 100]], [LAST]];
  expect(changesToldOf(before, after)).toEqual([
    [
      [90, -30],
      [280, 10],
    ],
  ]);
});

test('nothing is told when no line changes, when the saves do not, or at a first drawing', () => {
  const chat: Part[][] = [[FIRST, ['memory', 'a', 90]]];
  const lower: Part[][] = [[FIRST, ['memory', 'a', 60]]];
  expect(changesToldOf(chat, chat)).toEqual([]);
  expect(changesToldOf(chat, lower, { withSaves: false })).toEqual([]);
  expect(changesToldOf([], chat)).toEqual([]);
});
