import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { useCountedPress } from './use-counted-press.ts';

const LIST_HEIGHT = 600;
const BUTTON_HEIGHT = 48;

// jsdom has no layout: the tests say where the button and the list's contents stand on the page.
let top = 0;
let left = 0;
let contentsTop = 0;
const onPress = vi.fn();

class FakeResizeObserver {
  static live = new Set<FakeResizeObserver>();
  observed = new Set<Element>();
  callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
    FakeResizeObserver.live.add(this);
  }
  observe(element: Element) {
    this.observed.add(element);
  }
  disconnect() {
    FakeResizeObserver.live.delete(this);
  }
}

class FakeViewport extends EventTarget {
  offsetTop = 0;
  offsetLeft = 0;
}

let viewport: FakeViewport;

beforeEach(() => {
  top = 300;
  left = 16;
  contentsTop = 0;
  viewport = new FakeViewport();
  onPress.mockReset();
  FakeResizeObserver.live.clear();
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('visualViewport', viewport);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.className === 'message-list') return new DOMRect(0, 0, 390, LIST_HEIGHT);
    if (this.className === 'message-list-contents') return new DOMRect(0, contentsTop, 390, 2000);
    return new DOMRect(left, top, 104, BUTTON_HEIGHT);
  });
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

function PressButton({ canPress }: { canPress: boolean }) {
  const { buttonRef, isReady, handleClick, handleKeyDown } = useCountedPress(canPress, onPress);
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-disabled={!isReady}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      Allow
    </button>
  );
}

type Shown = { canPress?: boolean; messages?: string[]; hasButton?: boolean };

function page({ canPress = true, messages = ['1'], hasButton = true }: Shown = {}) {
  return (
    <StrictMode>
      <div className="message-list">
        <div className="message-list-contents">
          {messages.map((message) => (
            <article key={message}>{message}</article>
          ))}
          <article>{hasButton && <PressButton canPress={canPress} />}</article>
        </div>
      </div>
      <button type="button">Elsewhere</button>
      <dialog />
    </StrictMode>
  );
}

function button() {
  return screen.getByRole('button', { name: 'Allow' });
}

function elsewhere() {
  return screen.getByRole('button', { name: 'Elsewhere' });
}

function dialog() {
  return document.querySelector('dialog') as HTMLDialogElement;
}

function isReady() {
  return button().getAttribute('aria-disabled') === 'false';
}

function wait(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function nextFrame() {
  act(() => vi.advanceTimersToNextFrame());
}

/** What a browser sends for a finger that goes down on one element and up on another. */
function tap(from: Element = button(), to: Element = from) {
  fireEvent.pointerDown(from);
  fireEvent.pointerUp(to);
  fireEvent.click(to, { detail: 1 });
}

/** A key as a browser sends it. One that nobody prevents clicks the button. */
function pressKey(key: string, options: { repeat?: boolean } = {}) {
  fireEvent.keyDown(button(), { key, ...options });
}

function resize(selector: string) {
  const element = document.querySelector(selector) as Element;
  act(() => {
    for (const observer of FakeResizeObserver.live) {
      if (observer.observed.has(element)) observer.callback();
    }
  });
}

/** Everything in the list moves, and nothing tells of it yet. */
function moveContents(pixels: number) {
  top += pixels;
  contentsTop += pixels;
}

function scrollTo(newTop: number) {
  moveContents(newTop - top);
  fireEvent.scroll(document.querySelector('.message-list') as Element);
}

/** A button that has stood still for long enough. */
function renderReady() {
  const rendered = render(page());
  wait(800);
  expect(isReady()).toBe(true);
  return rendered;
}

function expectWaitStartedAgain() {
  expect(isReady()).toBe(false);
  tap();
  wait(799);
  expect(isReady()).toBe(false);
  tap();
  expect(onPress).not.toHaveBeenCalled();
  wait(1);
  expect(isReady()).toBe(true);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
}

test('a press just after it appears counts for nothing', () => {
  render(page());
  expect(isReady()).toBe(false);
  tap();
  pressKey('Enter');
  wait(799);
  expect(isReady()).toBe(false);
  tap();
  pressKey('Enter');
  pressKey(' ');
  expect(onPress).not.toHaveBeenCalled();
});

test('a press just after it becomes ready counts for nothing', () => {
  const { rerender } = render(page({ canPress: false }));
  wait(5000);
  expect(isReady()).toBe(false);
  tap();
  pressKey('Enter');
  rerender(page({ canPress: true }));
  expectWaitStartedAgain();
});

test('each time it becomes one that can be pressed the wait starts again', () => {
  const { rerender } = renderReady();
  rerender(page({ canPress: false }));
  expect(isReady()).toBe(false);
  tap();
  pressKey('Enter');
  expect(onPress).not.toHaveBeenCalled();
  rerender(page({ canPress: true }));
  expectWaitStartedAgain();
});

test.each([
  ['a tap', () => tap()],
  ['Enter', () => pressKey('Enter')],
  ['Space', () => pressKey(' ')],
  // It has no pointer and no key.
  ['the click of a screen reader', () => fireEvent.click(button())],
])('at 800 ms a press counts: %s', (_, press) => {
  render(page());
  wait(800);
  expect(isReady()).toBe(true);
  press();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('early presses do not make the wait longer', () => {
  render(page());
  wait(700);
  tap();
  wait(100);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('any other key does nothing and keeps its own effect', () => {
  renderReady();
  expect(fireEvent.keyDown(button(), { key: 'Tab' })).toBe(true);
  expect(fireEvent.keyUp(button(), { key: 'Tab' })).toBe(true);
  expect(onPress).not.toHaveBeenCalled();
});

test.each([
  ['.message-list', 'the list'],
  ['.message-list-contents', 'its contents'],
  // A short chat's contents are as high as the list, whatever is in them.
  ['article', 'a message of a short chat'],
])('text that grows above it starts the wait again: a new size of %s, %s', (selector) => {
  renderReady();
  top += 24;
  resize(selector);
  expectWaitStartedAgain();
});

test('text that grows above it starts the wait again: a message that comes into a short chat', async () => {
  const { rerender } = renderReady();
  top += 24;
  await act(async () => rerender(page({ messages: ['1', '2'] })));
  expect(isReady()).toBe(false);
  wait(800);
  expect(isReady()).toBe(true);
  top += 24;
  resize('article:nth-child(2)');
  expectWaitStartedAgain();
});

test('a list that got wider and moves it sideways starts the wait again', () => {
  renderReady();
  left += 24;
  resize('.message-list');
  expectWaitStartedAgain();
});

test('a move during the wait starts it again from there', () => {
  render(page());
  wait(400);
  top += 24;
  resize('.message-list-contents');
  expectWaitStartedAgain();
});

test('a place that the browser rounds in another way is no move', () => {
  renderReady();
  top += 0.02;
  resize('.message-list-contents');
  expect(isReady()).toBe(true);
});

test('text that grows below it leaves it ready', () => {
  renderReady();
  resize('.message-list-contents');
  expect(isReady()).toBe(true);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('the list that scrolls itself after text arrived starts the wait again', () => {
  renderReady();
  resize('.message-list-contents');
  nextFrame();
  wait(100);
  scrollTo(200);
  expectWaitStartedAgain();
});

test('scrolling by hand 101 ms after the frame of a change does not', () => {
  renderReady();
  resize('.message-list-contents');
  nextFrame();
  wait(101);
  scrollTo(200);
  expect(isReady()).toBe(true);
});

// The scroll event comes with the next frame, which a busy page draws late.
test.each([
  ['a new size', () => resize('.message-list-contents')],
  ['a press of another button', () => tap(elsewhere())],
])('the list that scrolls itself in a late frame starts the wait again: after %s', (_, change) => {
  renderReady();
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  change();
  wait(150);
  scrollTo(200);
  expectWaitStartedAgain();
});

test('text that grows above it in the frame of a scroll by hand starts the wait again', () => {
  renderReady();
  top += 24;
  scrollTo(200);
  resize('.message-list-contents');
  expectWaitStartedAgain();
});

test.each([
  ['the page is shown again', () => fireEvent(document, new Event('visibilitychange'))],
  ['the window gets the focus', () => fireEvent(window, new FocusEvent('focus'))],
  ['a dialog over it closes', () => fireEvent(dialog(), new Event('close'))],
])('the wait starts again when %s', (_, uncover) => {
  renderReady();
  fireEvent.pointerDown(button());
  uncover();
  expect(isReady()).toBe(false);
  wait(800);
  fireEvent.pointerUp(button());
  fireEvent.click(button(), { detail: 1 });
  expect(onPress).not.toHaveBeenCalled();
  uncover();
  expectWaitStartedAgain();
});

test('the focus that comes to the button itself leaves it ready', () => {
  renderReady();
  button().focus();
  expect(isReady()).toBe(true);
});

test('a list that another button scrolled starts the wait again', () => {
  renderReady();
  tap(elsewhere());
  scrollTo(200);
  expectWaitStartedAgain();
});

test('a keyboard that opens starts the wait again', () => {
  renderReady();
  top -= 200;
  act(() => {
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersToNextFrame();
  });
  expectWaitStartedAgain();
});

test.each([
  ['down', { offsetTop: 200, offsetLeft: 0 }],
  ['sideways', { offsetTop: 0, offsetLeft: 200 }],
])('a keyboard that opens starts the wait again: the visible part goes %s', (_, offsets) => {
  renderReady();
  act(() => {
    Object.assign(viewport, offsets);
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersToNextFrame();
  });
  expectWaitStartedAgain();
});

// The page is moved along with the visible part, by a listener that may come after the hook's.
test('a visible part that takes the page with it leaves the button ready', () => {
  renderReady();
  act(() => {
    viewport.offsetTop = 50.004;
    viewport.dispatchEvent(new Event('scroll'));
    moveContents(50);
    vi.advanceTimersToNextFrame();
  });
  expect(isReady()).toBe(true);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('panning a zoomed page by hand leaves the button ready', () => {
  renderReady();
  act(() => {
    viewport.offsetTop = 50;
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersToNextFrame();
  });
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('scrolling by hand does not', () => {
  renderReady();
  scrollTo(250);
  expect(isReady()).toBe(true);
  scrollTo(100);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('scrolling by hand does not: nor does a new size afterwards that moves nothing', () => {
  renderReady();
  scrollTo(100);
  resize('.message-list-contents');
  expect(isReady()).toBe(true);
});

test('scrolling by hand does not make a wait longer', () => {
  render(page());
  wait(400);
  scrollTo(100);
  wait(400);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('a press on a button that moved before the page told of it counts for nothing', () => {
  renderReady();
  top += 24;
  tap();
  expect(onPress).not.toHaveBeenCalled();
  expect(isReady()).toBe(false);
  wait(800);
  top += 24;
  pressKey('Enter');
  expect(onPress).not.toHaveBeenCalled();
  expectWaitStartedAgain();
});

test('a press that began before the page told of a move counts for nothing', () => {
  renderReady();
  wait(200);
  moveContents(24);
  fireEvent.pointerDown(button());
  scrollTo(top);
  fireEvent.pointerUp(button());
  fireEvent.click(button(), { detail: 1 });
  expect(onPress).not.toHaveBeenCalled();
});

test.each(['Enter', ' '])('a held key counts once: "%s"', (key) => {
  renderReady();
  pressKey(key);
  for (let repeats = 0; repeats < 60; repeats++) {
    wait(33);
    pressKey(key, { repeat: true });
  }
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('a held key counts once: the browser makes no click of its own of a key', () => {
  renderReady();
  for (const key of ['Enter', ' ']) {
    expect(fireEvent.keyDown(button(), { key })).toBe(false);
    expect(fireEvent.keyDown(button(), { key, repeat: true })).toBe(false);
  }
  expect(fireEvent.keyUp(button(), { key: ' ' })).toBe(false);
});

test.each([
  ['above', -BUTTON_HEIGHT / 2 - 1],
  ['below', LIST_HEIGHT - BUTTON_HEIGHT / 2 + 1],
])('a key on a button that is scrolled out of sight %s only brings it back', (_, place) => {
  const scrollIntoView = vi.fn(() => moveContents(300 - top));
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  renderReady();
  scrollTo(place);
  expect(isReady()).toBe(true);
  pressKey(' ');
  pressKey(' ', { repeat: true });
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  expect(onPress).not.toHaveBeenCalled();
  scrollTo(top);
  expect(isReady()).toBe(false);
  wait(800);
  pressKey(' ');
  expect(onPress).toHaveBeenCalledTimes(1);
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

test.each([-BUTTON_HEIGHT / 2, LIST_HEIGHT - BUTTON_HEIGHT / 2])(
  'a key counts while half of the button is in sight: at %d px',
  (place) => {
    renderReady();
    scrollTo(place);
    pressKey('Enter');
    expect(onPress).toHaveBeenCalledTimes(1);
  },
);

const ENDS = [
  ['animation', fireEvent.animationEnd],
  ['transition', fireEvent.transitionEnd],
] as const;

test.each(ENDS)('the first tap after a slide by %s and 800 ms of rest counts', (_, tellOfEnd) => {
  render(page());
  // What holds the button slides in, and only its end tells of it.
  top -= 16;
  wait(200);
  tellOfEnd(button().parentElement as Element);
  wait(799);
  expect(isReady()).toBe(false);
  wait(1);
  expect(isReady()).toBe(true);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test.each(ENDS)('no tap counts while a ready button slides by %s', (_, tellOfEnd) => {
  renderReady();
  for (let step = 0; step < 4; step += 1) {
    top += 4;
    tap();
    wait(50);
  }
  top += 4;
  tellOfEnd(button().parentElement as Element);
  expectWaitStartedAgain();
});

test.each(ENDS)(
  'a list that slid by %s with its button in it starts the wait again',
  (_, tellOfEnd) => {
    renderReady();
    moveContents(16);
    tellOfEnd(document.querySelector('.message-list') as Element);
    expectWaitStartedAgain();
  },
);

test.each(ENDS)('a ready button that stood still stays ready when some %s ends', (_, tellOfEnd) => {
  renderReady();
  tellOfEnd(button());
  expect(isReady()).toBe(true);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('a double tap counts once', () => {
  renderReady();
  tap();
  tap();
  wait(300);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('an early press is not carried out later', () => {
  render(page());
  tap();
  pressKey('Enter');
  wait(5000);
  expect(onPress).not.toHaveBeenCalled();
});

test('an early press is not carried out later: a finger or a key held until it is ready', () => {
  render(page());
  wait(700);
  pressKey('Enter');
  fireEvent.pointerDown(button());
  wait(200);
  expect(isReady()).toBe(true);
  pressKey('Enter', { repeat: true });
  fireEvent.pointerUp(button());
  fireEvent.click(button(), { detail: 1 });
  expect(onPress).not.toHaveBeenCalled();
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('a finger held while the button moves counts for nothing', () => {
  renderReady();
  fireEvent.pointerDown(button());
  top += 24;
  resize('.message-list-contents');
  wait(800);
  fireEvent.pointerUp(button());
  fireEvent.click(button(), { detail: 1 });
  expect(onPress).not.toHaveBeenCalled();
});

test('a finger that went down before the button was there counts for nothing', () => {
  const { rerender } = render(page({ hasButton: false }));
  fireEvent.pointerDown(elsewhere());
  rerender(page());
  wait(800);
  fireEvent.pointerUp(button());
  fireEvent.click(button(), { detail: 1 });
  expect(onPress).not.toHaveBeenCalled();
});

test('a press that began on another element counts for nothing, and the next one counts', () => {
  renderReady();
  tap(elsewhere(), button());
  expect(onPress).not.toHaveBeenCalled();
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('a key held on another element counts for nothing when the focus comes', () => {
  renderReady();
  fireEvent.keyDown(elsewhere(), { key: 'Enter' });
  button().focus();
  pressKey('Enter', { repeat: true });
  expect(onPress).not.toHaveBeenCalled();
});

// Neither leaves a click behind, or an end of the press on the button.
test('a tap after a swipe, and a screen reader after a tap elsewhere, count', () => {
  renderReady();
  fireEvent.pointerDown(elsewhere());
  fireEvent.pointerCancel(elsewhere());
  fireEvent.click(button(), { detail: 1 });
  expect(onPress).toHaveBeenCalledTimes(1);
  wait(800);
  tap(elsewhere());
  fireEvent.click(button(), { detail: 1 });
  expect(onPress).toHaveBeenCalledTimes(2);
});

test('the click of a screen reader counts after a long press that made no click', () => {
  renderReady();
  fireEvent.pointerDown(elsewhere());
  fireEvent.pointerUp(elsewhere());
  fireEvent.click(button());
  expect(onPress).toHaveBeenCalledTimes(1);
});

// VoiceOver on an iPhone names another element in its pointer events, which have no size.
test('a press of VoiceOver counts', () => {
  renderReady();
  fireEvent.pointerDown(elsewhere(), { width: 0, height: 0 });
  fireEvent.pointerUp(elsewhere(), { width: 0, height: 0 });
  fireEvent.click(button(), { detail: 1 });
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('a button that is gone stops watching', () => {
  const listen = vi.spyOn(EventTarget.prototype, 'addEventListener');
  const watch = vi.spyOn(MutationObserver.prototype, 'observe');
  const stopWatching = vi.spyOn(MutationObserver.prototype, 'disconnect');
  const { rerender } = renderReady();
  rerender(page({ hasButton: false }));
  expect(FakeResizeObserver.live.size).toBe(0);
  expect(stopWatching).toHaveBeenCalledTimes(watch.mock.calls.length);
  expect(vi.getTimerCount()).toBe(0);
  // React listens on its own root and never lets go of it.
  const ours = listen.mock.calls.filter((_, index) => {
    const target = listen.mock.contexts[index];
    return target === document || target === window || target === viewport;
  });
  const signals = ours.map(([, , options]) => (options as AddEventListenerOptions).signal);
  expect(signals.length).toBeGreaterThan(0);
  expect(signals.every((signal) => signal?.aborted)).toBe(true);
});
