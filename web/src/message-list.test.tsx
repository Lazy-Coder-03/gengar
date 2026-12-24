import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MessageList } from './message-list.tsx';

// jsdom has no layout: the tests say how tall the view and its contents are.
let viewHeight = 0;
let contentsHeight = 0;
// How far past the end a browser reports the position while it bounces.
let bounce = 0;
const scrollTops = new WeakMap<Element, number>();

class FakeResizeObserver {
  static live = new Set<FakeResizeObserver>();
  observed: Element[] = [];
  callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
    FakeResizeObserver.live.add(this);
  }
  observe(element: Element) {
    this.observed.push(element);
  }
  disconnect() {
    FakeResizeObserver.live.delete(this);
  }
}

beforeEach(() => {
  viewHeight = 400;
  contentsHeight = 1000;
  bounce = 0;
  FakeResizeObserver.live.clear();
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  const prototype = HTMLElement.prototype;
  vi.spyOn(prototype, 'clientHeight', 'get').mockImplementation(() => viewHeight);
  vi.spyOn(prototype, 'scrollHeight', 'get').mockImplementation(() =>
    Math.max(contentsHeight, viewHeight),
  );
  Object.defineProperty(prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      return Number(this.dataset.top ?? 0);
    },
  });
  // A browser keeps the position between the start and the end.
  Object.defineProperty(prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      const end = Math.max(contentsHeight - viewHeight, 0) + bounce;
      // What was cut off does not come back when there is room again.
      const top = Math.min(scrollTops.get(this) ?? 0, end);
      scrollTops.set(this, top);
      return top;
    },
    set(this: HTMLElement, top: number) {
      const end = Math.max(contentsHeight - viewHeight, 0) + bounce;
      scrollTops.set(this, Math.min(Math.max(top, 0), end));
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'offsetTop');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTop');
});

type Shown = { chatKey?: string; sentCount?: number; sentTops?: number[] };

function view({ chatKey = '1', sentCount = 0, sentTops = [100, 500] }: Shown) {
  return (
    <StrictMode>
      <MessageList chatKey={chatKey} sentCount={sentCount}>
        {sentTops.map((top) => (
          <article key={top} data-role="user" data-top={top} />
        ))}
        <article data-role="assistant" data-top="900" />
      </MessageList>
    </StrictMode>
  );
}

function list() {
  return screen.getByRole('group', { name: 'Messages' });
}

function latest() {
  return document.querySelector<HTMLButtonElement>('.message-list-latest') as HTMLButtonElement;
}

function latestShows() {
  return latest().dataset.shown === 'true';
}

/** The browser tells of a change of size: of the view, or of what it holds. */
function resize() {
  act(() => {
    for (const observer of FakeResizeObserver.live) observer.callback();
  });
}

function ownerScrollsTo(top: number) {
  list().scrollTop = top;
  fireEvent.scroll(list());
}

function textArrives(height = 100) {
  contentsHeight += height;
  resize();
}

function end() {
  return contentsHeight - viewHeight;
}

/** A chat opened and then read down to its end, where the list follows. */
function openAtEnd(shown: Shown = {}) {
  const rendered = render(view(shown));
  ownerScrollsTo(end());
  return rendered;
}

test("opens at the owner's last message", () => {
  render(view({}));
  expect(list().scrollTop).toBe(500);
  expect(latestShows()).toBe(true);
});

test("opens at the owner's last message: the end when what follows is shorter than the view", () => {
  render(view({ sentTops: [100, 800] }));
  expect(list().scrollTop).toBe(600);
  expect(latestShows()).toBe(false);
  textArrives();
  expect(list().scrollTop).toBe(700);
});

test("opens at the owner's last message once the messages have loaded", () => {
  contentsHeight = 100;
  const { rerender } = render(view({ sentTops: [] }));
  resize();
  contentsHeight = 1000;
  rerender(view({}));
  resize();
  expect(list().scrollTop).toBe(500);
});

test("opens at the owner's last message of the next chat", () => {
  const { rerender } = openAtEnd();
  rerender(view({ chatKey: '2', sentTops: [100, 300] }));
  resize();
  expect(list().scrollTop).toBe(300);
});

test('the next chat starts at the top while it loads, and follows nothing', () => {
  const { rerender } = openAtEnd();
  contentsHeight = 100;
  rerender(view({ chatKey: '2', sentTops: [] }));
  expect(list().scrollTop).toBe(0);
  expect(latestShows()).toBe(false);
});

test('new text does not move a list that was placed once', () => {
  const { rerender } = render(view({}));
  rerender(view({ sentTops: [100, 500, 700] }));
  textArrives();
  expect(list().scrollTop).toBe(500);
});

test('follows only at the end', () => {
  openAtEnd();
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('follows only at the end: within 64 px of it', () => {
  render(view({}));
  ownerScrollsTo(end() - 64);
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('follows only at the end: not from 65 px away', () => {
  render(view({}));
  ownerScrollsTo(end() - 65);
  textArrives();
  expect(list().scrollTop).toBe(1000 - 400 - 65);
});

test('follows only at the end: scrolling up stops it, even close to the end', () => {
  openAtEnd();
  ownerScrollsTo(590);
  textArrives(10);
  textArrives();
  expect(list().scrollTop).toBe(590);
});

test('follows only at the end: a scroll up counts before its event has arrived', () => {
  openAtEnd();
  list().scrollTop = 300;
  textArrives();
  expect(list().scrollTop).toBe(300);
});

test("follows only at the end: its own scrolling is not taken for the owner's", () => {
  openAtEnd();
  textArrives();
  // The event of the list's own scroll arrives when more text is already there.
  contentsHeight += 200;
  fireEvent.scroll(list());
  expect(latestShows()).toBe(false);
  resize();
  expect(list().scrollTop).toBe(end());
});

test('follows only at the end: a scroll up right after a send counts', () => {
  const { rerender } = render(view({}));
  rerender(view({ sentCount: 1 }));
  list().scrollTop = 550;
  textArrives();
  expect(list().scrollTop).toBe(550);
});

test('a chat still without a sent message is not moved to its end', () => {
  render(view({ sentTops: [] }));
  resize();
  expect(list().scrollTop).toBe(0);
});

test("opens at the owner's last message and stays there with less than 64 px below", () => {
  render(view({ sentTops: [100, 560] }));
  resize();
  expect(list().scrollTop).toBe(560);
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('follows only at the end: still after the contents shrank and grew again', () => {
  const { rerender } = openAtEnd();
  contentsHeight -= 36;
  rerender(view({}));
  expect(list().scrollTop).toBe(end());
  contentsHeight += 150;
  rerender(view({}));
  resize();
  expect(list().scrollTop).toBe(end());
});

test.each(['the scroll event', 'the change of size'])(
  'follows only at the end: from the end reached just before more text, %s first',
  (first) => {
    render(view({}));
    list().scrollTop = end();
    contentsHeight += 72;
    if (first === 'the scroll event') fireEvent.scroll(list());
    resize();
    expect(list().scrollTop).toBe(end());
  },
);

test('follows only at the end: within 64 px of where the end just was', () => {
  render(view({}));
  list().scrollTop = end() - 64;
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('follows only at the end: a bounce past the end is not a scroll up', () => {
  openAtEnd();
  bounce = 30;
  ownerScrollsTo(630);
  contentsHeight += 100;
  bounce = 0;
  list().scrollTop = 600;
  resize();
  expect(list().scrollTop).toBe(end());
});

test('follows only at the end: a bounce at the top is not a scroll down', () => {
  contentsHeight = 450;
  openAtEnd();
  for (const top of [20, -20, -5, 0]) {
    scrollTops.set(list(), top);
    fireEvent.scroll(list());
  }
  textArrives();
  expect(list().scrollTop).toBe(0);
});

test('follows only at the end: within 64 px of an end that has just moved up', () => {
  render(view({}));
  ownerScrollsTo(200);
  viewHeight = 500;
  ownerScrollsTo(end() - 50);
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('a change of size that leaves the heights alone does not move the list', () => {
  openAtEnd();
  textArrives();
  ownerScrollsTo(end() - 100);
  ownerScrollsTo(end() - 30);
  // A new width, say, which wraps no line anew.
  resize();
  expect(list().scrollTop).toBe(end() - 30);
});

test('a long reply: the position is what the owner expects after each step', () => {
  contentsHeight = 100;
  const { rerender } = render(view({ sentTops: [] }));
  resize();

  function changeHeight(height: number) {
    contentsHeight = height;
    rerender(view({}));
    resize();
  }

  // Opened, with 40 px below the owner's last message.
  changeHeight(940);
  expect(list().scrollTop).toBe(500);
  // The reply streams.
  changeHeight(1200);
  expect(list().scrollTop).toBe(800);
  // A line of it goes, and then it grows again.
  changeHeight(1164);
  expect(list().scrollTop).toBe(764);
  changeHeight(1400);
  expect(list().scrollTop).toBe(1000);
  ownerScrollsTo(700);
  changeHeight(1500);
  expect(list().scrollTop).toBe(700);
  ownerScrollsTo(end());
  changeHeight(1700);
  expect(list().scrollTop).toBe(1300);
});

function arrived() {
  const marked = list().querySelectorAll<HTMLElement>('[data-arrived="true"]');
  return [...marked].map((message) => message.dataset.top);
}

test('a raised sentCount marks the message that arrives, and only that one', () => {
  const { rerender } = render(view({ sentTops: [100] }));
  expect(arrived()).toEqual([]);
  rerender(view({ sentCount: 1, sentTops: [100, 500] }));
  expect(arrived()).toEqual(['500']);
});

test('a message that appears after its sentCount rose is marked then', () => {
  const { rerender } = render(view({ sentTops: [100] }));
  rerender(view({ sentCount: 1, sentTops: [100] }));
  expect(arrived()).toEqual([]);
  rerender(view({ sentCount: 1, sentTops: [100, 500] }));
  expect(arrived()).toEqual(['500']);
  rerender(view({ sentCount: 1, sentTops: [100, 500, 700] }));
  expect(arrived()).toEqual(['500']);
});

test('messages that were not sent just now are not marked', () => {
  const { rerender } = render(view({ sentTops: [] }));
  rerender(view({ sentTops: [100] }));
  rerender(view({ sentTops: [100, 500] }));
  expect(arrived()).toEqual([]);
});

test('a chat that is left and opened again has no mark', () => {
  const { rerender } = render(view({ sentTops: [100] }));
  rerender(view({ sentCount: 1, sentTops: [100, 500] }));
  rerender(view({ chatKey: '2', sentCount: 1 }));
  expect(arrived()).toEqual([]);
  rerender(view({ sentCount: 1, sentTops: [100, 500] }));
  expect(arrived()).toEqual([]);
});

test('a send that is not yet shown does not mark a message of the next chat', () => {
  const { rerender } = render(view({ sentTops: [] }));
  rerender(view({ sentCount: 1, sentTops: [] }));
  rerender(view({ chatKey: '2', sentCount: 1 }));
  expect(arrived()).toEqual([]);
});

test('"Go to latest" leaves the focus in a field that has it', () => {
  render(
    <>
      <textarea aria-label="Message" />
      {view({})}
    </>,
  );
  const field = screen.getByRole('textbox');
  field.focus();
  fireEvent.click(latest());
  expect(document.activeElement).toBe(field);
  expect(list().scrollTop).toBe(end());
});

test('a higher sentCount goes to the end and follows', () => {
  const { rerender } = render(view({}));
  ownerScrollsTo(0);
  rerender(view({ sentCount: 1 }));
  expect(list().scrollTop).toBe(end());
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('each higher sentCount goes to the end again, and the same one does not', () => {
  const { rerender } = render(view({ sentCount: 1 }));
  ownerScrollsTo(100);
  rerender(view({ sentCount: 1 }));
  expect(list().scrollTop).toBe(100);
  rerender(view({ sentCount: 2 }));
  expect(list().scrollTop).toBe(end());
  ownerScrollsTo(100);
  rerender(view({ sentCount: 3 }));
  expect(list().scrollTop).toBe(end());
});

test('the first message of a new chat is not opened at, but followed', () => {
  contentsHeight = 100;
  const { rerender } = render(view({ chatKey: 'new', sentTops: [] }));
  rerender(view({ chatKey: 'new', sentCount: 1, sentTops: [] }));
  contentsHeight = 1000;
  rerender(view({ chatKey: 'new', sentCount: 1, sentTops: [100] }));
  resize();
  expect(list().scrollTop).toBe(end());
});

test('another chat with its own higher count is opened, not sent to', () => {
  const { rerender } = render(view({}));
  rerender(view({ chatKey: '2', sentCount: 3 }));
  expect(list().scrollTop).toBe(500);
});

test('stays at the end when the view shrinks', () => {
  openAtEnd();
  viewHeight = 200;
  resize();
  expect(list().scrollTop).toBe(800);
});

test('a list away from the end stays where it is when the view shrinks', () => {
  render(view({}));
  viewHeight = 200;
  resize();
  expect(list().scrollTop).toBe(500);
});

test('a view that grows until the end is in sight follows again', () => {
  render(view({}));
  viewHeight = 600;
  resize();
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('it watches the size of the view and of the contents of the chat on screen', () => {
  const { rerender, unmount } = render(view({}));
  rerender(view({ chatKey: '2' }));
  expect(FakeResizeObserver.live.size).toBe(1);
  const [observer] = FakeResizeObserver.live;
  expect(observer?.observed[0]).toBe(list());
  expect(observer?.observed[1]).toBe(list().firstElementChild);
  unmount();
  expect(FakeResizeObserver.live.size).toBe(0);
});

test('Go to latest', () => {
  render(view({}));
  ownerScrollsTo(200);
  expect(latestShows()).toBe(true);
  latest().focus();
  fireEvent.click(latest());
  expect(list().scrollTop).toBe(end());
  expect(latestShows()).toBe(false);
  expect(document.activeElement).toBe(list());
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('"Go to latest" shows once more than 64 px lie below', () => {
  openAtEnd();
  ownerScrollsTo(end() - 64);
  expect(latestShows()).toBe(false);
  ownerScrollsTo(end() - 65);
  expect(latestShows()).toBe(true);
  ownerScrollsTo(end());
  expect(latestShows()).toBe(false);
});

test('"Go to latest" shows when text arrives below a list that does not follow', () => {
  openAtEnd();
  ownerScrollsTo(end() - 10);
  textArrives();
  expect(latestShows()).toBe(true);
});

test('it is one scrolling box the keyboard reaches, with the messages inside it', () => {
  render(view({}));
  expect(list().className).toBe('message-list');
  expect(list().tabIndex).toBe(0);
  expect(list().querySelectorAll('article')).toHaveLength(3);
  expect(list().contains(latest())).toBe(false);
  expect(latest().type).toBe('button');
  expect(list().querySelector('[aria-live]')).toBeNull();
});

test('the contents are new for each chat, so that the chat fades in', () => {
  const { rerender } = render(view({}));
  const first = list().firstElementChild;
  rerender(view({ sentCount: 1 }));
  expect(list().firstElementChild).toBe(first);
  rerender(view({ chatKey: '2' }));
  expect(list().firstElementChild).not.toBe(first);
});
