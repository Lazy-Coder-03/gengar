import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { MessageList } from './message-list.tsx';
import { StepLine } from './step-line.tsx';
import type { ToolCall } from './types.ts';
import { bringIntoView, UNCOVERED, useCountedPress } from './use-counted-press.ts';

const LIST_HEIGHT = 600;
const BUTTON_HEIGHT = 48;
// Where "Go to latest" stands over the list.
const LATEST = new DOMRect(135, 552, 120, 44);
// Where it stands once the strip has come.
const LATEST_IN_STRIP = new DOMRect(264, 548, 110, 44);

// jsdom has no layout: the tests say where the button and the list's contents stand on the page.
let top = 0;
let left = 0;
let contentsTop = 0;
let listHeight = LIST_HEIGHT;
let latestPlace = LATEST;
// The card of a waiting command.
let cardTop = 0;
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
  listHeight = LIST_HEIGHT;
  latestPlace = LATEST;
  // Far above what the list shows.
  cardTop = -900;
  // As the stylesheet hides it, but for the fade.
  const hidden = document.createElement('style');
  hidden.textContent = '.message-list-latest[data-shown="false"] { visibility: hidden }';
  document.head.append(hidden);
  onTestFinished(() => hidden.remove());
  viewport = new FakeViewport();
  onPress.mockReset();
  FakeResizeObserver.live.clear();
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('visualViewport', viewport);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.className === 'message-list') return new DOMRect(0, 0, 390, listHeight);
    if (this.dataset.commandId) return new DOMRect(0, cardTop, 390, 300);
    if (this.matches('.message-list-latest, .waiting-strip-show')) return latestPlace;
    if (this.className === 'message-list-contents') return new DOMRect(0, contentsTop, 390, 2000);
    return new DOMRect(left, top, 104, BUTTON_HEIGHT);
  });
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

function PressButton({ canPress, name = 'Allow' }: { canPress: boolean; name?: string }) {
  const { buttonRef, isReady, handleClick, handleKeyDown } = useCountedPress(canPress, onPress);
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-disabled={!isReady}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {name}
    </button>
  );
}

const toolCall: ToolCall = {
  id: '4',
  parentToolCallId: null,
  name: 'Read',
  status: 'done',
  textPosition: 0,
  inputText: '{}',
  isInputCut: false,
  result: 'Leeks',
  isResultCut: false,
};

function OpenedStep() {
  const [isOpen, setIsOpen] = useState(true);
  return (
    <StepLine
      line={{ key: 'line-4', as: 'kind', steps: [toolCall] }}
      stepsUnder={new Map()}
      allowedStepIds={new Set()}
      alwaysAllowedStepIds={new Set()}
      isOpen={isOpen}
      openRowIds={new Set()}
      onPress={() => setIsOpen(!isOpen)}
      onPressRow={() => {}}
      readStep={async () => ({ ok: false, failure: { kind: 'no-connection' } })}
    />
  );
}

type Shown = {
  canPress?: boolean;
  messages?: string[];
  hasButton?: boolean;
  hasDeny?: boolean;
  hasStep?: boolean;
};

function page(shown: Shown = {}) {
  const { canPress = true, messages = ['1'], hasButton = true } = shown;
  const { hasDeny = false, hasStep = false } = shown;
  return (
    <StrictMode>
      <div className="message-list-area">
        <div className="message-list">
          <div className="message-list-contents">
            {messages.map((message) => (
              <article key={message}>{message}</article>
            ))}
            <article>
              {hasStep && <OpenedStep />}
              {hasDeny && <PressButton canPress name="Deny" />}
              {hasButton && <PressButton canPress={canPress} />}
            </article>
          </div>
        </div>
        <button type="button" className="message-list-latest" data-shown={false}>
          Go to latest
        </button>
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

test('a step line that moves the buttons makes them wait', () => {
  render(page({ hasStep: true, hasDeny: true }));
  wait(800);
  const deny = screen.getByRole('button', { name: 'Deny' });
  expect(deny.getAttribute('aria-disabled')).toBe('false');
  tap(screen.getByRole('button', { name: 'Read a file' }));
  expect(document.querySelector('.step-details')).toBeNull();
  top -= 120;
  resize('article:nth-child(2)');
  expect(deny.getAttribute('aria-disabled')).toBe('true');
  expectWaitStartedAgain();
});

test('a step line that moves nothing does not', () => {
  render(page({ hasStep: true }));
  wait(800);
  tap(screen.getByRole('button', { name: 'Read a file' }));
  resize('article:nth-child(2)');
  resize('.message-list-contents');
  nextFrame();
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

test('the event of an uncovered button starts the wait anew', () => {
  renderReady();
  fireEvent(document, new Event(UNCOVERED));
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

test('a list that brings something into view starts the wait again', () => {
  HTMLElement.prototype.scrollIntoView = () => moveContents(-60);
  renderReady();
  // Long after any press or new size, so nothing else says that the page did it.
  wait(5000);
  act(() => bringIntoView(elsewhere()));
  fireEvent.scroll(document.querySelector('.message-list') as Element);
  expectWaitStartedAgain();
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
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

test('a key that scrolls to one button makes the other wait too', () => {
  HTMLElement.prototype.scrollIntoView = () => moveContents(300 - top);
  render(page({ hasDeny: true }));
  const deny = screen.getByRole('button', { name: 'Deny' });
  const isDenyReady = () => deny.getAttribute('aria-disabled') === 'false';
  // Long after the page changed, so that a scroll counts as the owner's.
  wait(2000);
  scrollTo(LIST_HEIGHT + 200);
  expect([isReady(), isDenyReady()]).toEqual([true, true]);

  pressKey('Enter');
  fireEvent.scroll(document.querySelector('.message-list') as Element);
  expect([isReady(), isDenyReady()]).toEqual([false, false]);
  tap(deny);
  wait(799);
  tap(deny);
  expect(onPress).not.toHaveBeenCalled();
  wait(1);
  expect([isReady(), isDenyReady()]).toEqual([true, true]);
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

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

// The real list, 100 px above its end, so that "Go to latest" shows. It goes 64 px above the end.
function renderReadyInList(place: { left: number; top: number; waitingCommandIds?: string[] }) {
  const end = 1400;
  let scrollTop = end - 100;
  contentsTop = -scrollTop;
  left = place.left;
  top = place.top;
  const prototype = HTMLElement.prototype;
  vi.spyOn(prototype, 'scrollHeight', 'get').mockReturnValue(end + LIST_HEIGHT);
  vi.spyOn(prototype, 'clientHeight', 'get').mockReturnValue(LIST_HEIGHT);
  Object.defineProperty(prototype, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (wanted: number) => {
      const before = scrollTop;
      scrollTop = Math.min(wanted, end);
      moveContents(before - scrollTop);
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(prototype, 'scrollTop');
  });
  const chat = (waitingCommandIds: string[] = []) => (
    <MessageList chatKey="one" sentCount={0} waitingCommandIds={waitingCommandIds}>
      {waitingCommandIds.map((id) => (
        <div key={id} data-command-id={id} />
      ))}
      <article className="decision-buttons">
        <PressButton canPress={true} />
      </article>
    </MessageList>
  );
  render(chat(place.waitingCommandIds));
  wait(800);
  expect(isReady()).toBe(true);
  expect(latest().dataset.shown).toBe('true');
}

function latest() {
  return document.querySelector('.message-list-latest') as HTMLButtonElement;
}

function list() {
  return screen.getByRole('group', { name: 'Messages' });
}

async function scrollListByHand(pixels: number) {
  await act(async () => {
    list().scrollTop += pixels;
    fireEvent.scroll(list());
  });
}

// The list goes to its end, unless a finger holds it.
async function pressLatest() {
  await act(async () => {
    const before = list().scrollTop;
    tap(latest());
    if (list().scrollTop !== before) fireEvent.scroll(list());
  });
}

test.each([
  ['a press on it', pressLatest],
  ['the owner who scrolled near the end', () => scrollListByHand(40)],
  [
    'a press on it while a finger holds the list still',
    async () => {
      const finger = { identifier: 1, target: list() };
      fireEvent.touchStart(list(), { touches: [finger], changedTouches: [finger] });
      await pressLatest();
      expect(list().scrollTop).toBe(1300);
    },
  ],
])('what lay over the button is gone: after %s the wait starts again', async (_, letItGo) => {
  renderReadyInList({ left: 150, top: 560 });
  await letItGo();
  expect(latest().dataset.shown).toBe('false');
  expectWaitStartedAgain();
});

test('what lay over the button is gone: one that came under it while it faded waits too', async () => {
  renderReadyInList({ left: 150, top: LATEST.bottom + 40 });
  await scrollListByHand(40);
  expect(isReady()).toBe(true);
  await scrollListByHand(10);
  expect(isReady()).toBe(true);
  fireEvent.transitionEnd(latest());
  expectWaitStartedAgain();
});

test('a button that lies under "Go to latest" keeps its time while that is there', () => {
  renderReadyInList({ left: 150, top: 560 });
  // Such as the end of its hover colour.
  fireEvent.transitionEnd(latest());
  expect(isReady()).toBe(true);
});

// Where it stands once the list was scrolled by 40 px: right at each side of "Go to latest".
test.each([
  ['above it', 150, LATEST.top - BUTTON_HEIGHT],
  ['below it', 150, LATEST.bottom],
  ['left of it', LATEST.left - 104, 560],
  ['right of it', LATEST.right, 560],
])('a button that nothing covered stays ready: %s', async (_, buttonLeft, buttonTop) => {
  renderReadyInList({ left: buttonLeft, top: buttonTop + 40 });
  await scrollListByHand(40);
  expect(latest().dataset.shown).toBe('false');
  fireEvent.transitionEnd(latest());
  expect(isReady()).toBe(true);
  tap();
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
    const watched: unknown[] = [document, window, viewport, latest()];
    return watched.includes(target);
  });
  const signals = ours.map(([, , options]) => (options as AddEventListenerOptions).signal);
  expect(signals.length).toBeGreaterThan(0);
  expect(signals.every((signal) => signal?.aborted)).toBe(true);
});

// The strip takes 60 px from the view, or gives them back, and the browser tells of that.
function strip(isShown: boolean) {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(LIST_HEIGHT);
  const { rerender } = render(inList(!isShown));
  wait(800);
  expect(isReady()).toBe(true);
  return () => rerender(inList(isShown));
}

function inList(hasStrip: boolean) {
  return (
    <MessageList chatKey="one" sentCount={0} waitingCommandIds={hasStrip ? ['5'] : []}>
      <article className="decision-buttons">
        <PressButton canPress={true} />
      </article>
    </MessageList>
  );
}

function tellOfSize() {
  act(() => {
    for (const { callback } of FakeResizeObserver.live) callback();
  });
}

test.each([
  ['comes', true],
  ['goes', false],
])('the strip leaves a button that stood still ready: it %s', async (_, isShown) => {
  const draw = strip(isShown);
  await act(async () => draw());
  expect(document.querySelector<HTMLElement>('.waiting-strip')?.dataset.shown).toBe(
    String(isShown),
  );
  tellOfSize();
  expect(isReady()).toBe(true);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test.each([
  ['comes', true, -60],
  ['goes', false, 60],
])('a button the strip moved waits again: it %s', async (_, isShown, pixels) => {
  const draw = strip(isShown);
  await act(async () => draw());
  moveContents(pixels);
  tellOfSize();
  expectWaitStartedAgain();
});

/** The strip goes or gets lower, or the message box does: the foot of the list goes down. */
function moveFoot(pixels: number) {
  listHeight += pixels;
  resize('.message-list');
}

test.each([
  ['a part of it', LIST_HEIGHT - 60 - 10],
  ['all of it', LIST_HEIGHT - 60 + 5],
])(
  'a button that the foot of the list uncovers waits again, though it stood still: %s',
  (_, at) => {
    top = at;
    listHeight = LIST_HEIGHT - 60;
    renderReady();
    moveFoot(60);
    expectWaitStartedAgain();
  },
);

test('a button that the foot of the list uncovers waits again: also line by line', () => {
  top = LIST_HEIGHT - 60;
  listHeight = LIST_HEIGHT - 60;
  renderReady();
  moveFoot(24);
  expect(isReady()).toBe(false);
  wait(800);
  moveFoot(24);
  expectWaitStartedAgain();
});

test('a button that the foot of the list covered since waits again once that goes back', () => {
  top = LIST_HEIGHT - BUTTON_HEIGHT;
  renderReady();
  moveFoot(-60);
  expect(isReady()).toBe(true);
  moveFoot(60);
  expectWaitStartedAgain();
});

test.each([
  ['a tap', () => tap()],
  ['Enter', () => pressKey('Enter')],
  ['the click of a screen reader', () => fireEvent.click(button())],
])(
  'a press on a button uncovered before the page told of it counts for nothing: %s',
  (_, press) => {
    top = LIST_HEIGHT - 60;
    listHeight = LIST_HEIGHT - 60;
    renderReady();
    listHeight = LIST_HEIGHT;
    press();
    expect(onPress).not.toHaveBeenCalled();
    expectWaitStartedAgain();
  },
);

test('a button that was in full sight stays ready while the foot of the list moves', () => {
  top = LIST_HEIGHT - 60 - BUTTON_HEIGHT;
  renderReady();
  moveFoot(-60);
  moveFoot(60);
  expect(isReady()).toBe(true);
  tap();
  expect(onPress).toHaveBeenCalledTimes(1);
});

test('a button that text moved out from the foot of the list waits once, and not again', () => {
  top = LIST_HEIGHT - 10;
  renderReady();
  top -= 100;
  resize('.message-list-contents');
  expect(isReady()).toBe(false);
  wait(800);
  moveFoot(60);
  expect(isReady()).toBe(true);
});

test('"Go to latest" that is hidden and moves over the button leaves it ready', () => {
  top = LATEST.top;
  left = LATEST.left;
  renderReady();
  latestPlace = LATEST_IN_STRIP;
  resize('.message-list');
  expect(isReady()).toBe(true);
});

test('"Go to latest" that moves beside the button leaves it ready', () => {
  renderReadyInList({ left: 150, top: 300 });
  latestPlace = LATEST_IN_STRIP;
  resize('.message-list');
  expect(isReady()).toBe(true);
});

test('a button that the owner scrolls up over the foot of the list stays ready', () => {
  renderReady();
  scrollTo(LIST_HEIGHT - 10);
  scrollTo(400);
  expect(isReady()).toBe(true);
  // But not when the foot goes down in the frame of such a scroll.
  scrollTo(LIST_HEIGHT - 10);
  listHeight += 60;
  scrollTo(LIST_HEIGHT - 20);
  expectWaitStartedAgain();
});

test('"Go to latest" that goes from over the button into the strip makes it wait again', () => {
  renderReadyInList({ left: 150, top: 490 });
  top = 520;
  contentsTop += 30;
  fireEvent.scroll(list());
  expect(isReady()).toBe(true);
  // The foot of the list stays: the area grew by as much as the strip takes.
  latestPlace = new DOMRect(264, 608, 110, 44);
  resize('.message-list');
  expectWaitStartedAgain();
});

test('"Go to latest" that came over a button at rest and goes into the strip does so too', async () => {
  renderReadyInList({ left: 150, top: 520 });
  await scrollListByHand(40);
  expect(latest().dataset.shown).toBe('false');
  wait(2000);
  await scrollListByHand(-70);
  expect(latest().dataset.shown).toBe('true');
  expect(isReady()).toBe(true);
  latestPlace = new DOMRect(264, 608, 110, 44);
  resize('.message-list');
  expectWaitStartedAgain();
});

test('"Go to latest" that hides in the strip leaves a button half under the foot ready', async () => {
  listHeight = LIST_HEIGHT - 60;
  latestPlace = LATEST_IN_STRIP;
  renderReadyInList({ left: 266, top: LIST_HEIGHT - 30 });
  await scrollListByHand(40);
  expect(latest().dataset.shown).toBe('false');
  fireEvent.transitionEnd(latest());
  expect(isReady()).toBe(true);
});

test.each([
  // Far enough to bring the button under it, and the list away from its end.
  ['for Go to latest', 300, -340, -560],
  ['for the card that comes into sight', 660, -10, -290],
])(
  'the floating "Show waiting command" goes from over the button %s: it waits again',
  async (_, top, scrollsBy, newCardTop) => {
    document.documentElement.style.fontSize = '100px';
    onTestFinished(() => {
      document.documentElement.style.fontSize = '';
    });
    renderReadyInList({ left: 150, top, waitingCommandIds: ['5'] });
    await scrollListByHand(100);
    const showWaiting = () => screen.queryByRole('button', { name: 'Show waiting command' });
    expect(showWaiting()).not.toBeNull();
    wait(800);
    expect(isReady()).toBe(true);
    cardTop = newCardTop;
    await scrollListByHand(scrollsBy);
    expect(showWaiting()).toBeNull();
    expectWaitStartedAgain();
  },
);

test('"Go to latest" that still fades and goes into the strip makes the button wait again', async () => {
  renderReadyInList({ left: 150, top: LATEST.bottom + 40 });
  await scrollListByHand(40);
  latest().style.visibility = 'visible';
  await scrollListByHand(10);
  expect([latest().dataset.shown, isReady()]).toEqual(['false', true]);
  latestPlace = new DOMRect(264, 608, 110, 44);
  resize('.message-list');
  expectWaitStartedAgain();
});
