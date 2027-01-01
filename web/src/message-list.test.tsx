import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode, StrictMode, useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { CommandBox } from './command-box.tsx';
import { DecisionButtons } from './decision-buttons.tsx';
import type { MeetingPoint } from './meeting-types.ts';
import { memorySave } from './memory-saves-test-answers.ts';
import { tellHeightChanges } from './message-growth.ts';
import { MessageList } from './message-list.tsx';
import { RememberedLine } from './remembered-line.tsx';
import { Reply, type ReplyChat } from './reply.tsx';
import type { StepExplanation } from './step-explanations.ts';
import { StepLine } from './step-line.tsx';
import type { Answer, Command, ToolCall, WholeToolCall } from './types.ts';
import { BROUGHT_INTO_VIEW, bringIntoView } from './use-counted-press.ts';

// jsdom has no layout: the tests say how tall the view and its contents are.
let viewHeight = 0;
let contentsHeight = 0;
// The height that the list and the strip share. Without it the list is as high as `viewHeight`.
let areaHeight: number | undefined;
// What the stylesheet keeps free at the end in a low view while a command waits.
let buttonRoom = 0;
// How far past the end a browser reports the position while it bounces.
let bounce = 0;
// The browser keeps the position in whole pixels.
let keepsWholePixels = false;
let isMotionReduced = false;
let isHidden = false;
let frameMilliseconds = 16;
// Where Deny and Allow stand in the contents.
let buttonsTop = 0;
// Where the last message ends, which is above the end of contents that keep room.
let lastMessageBottom = 0;
// How much higher the step of Always allow is than the buttons it replaces.
const STEP_GROWS_BY = 116;
let viewWidth = 390;
// Where the explanation of the opened step stands in the contents, and how high it is.
let explanationTop = 0;
let explanationHeight = 24;
const onDecide = vi.fn();
const readStep = vi.fn<() => Promise<Answer<WholeToolCall>>>();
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

/** The height of the contents with the room that is kept at their end. */
function shownHeight() {
  const contents = document.querySelector<HTMLElement>('.message-list-contents');
  const room = document.querySelector('.message-list-area[data-has-button-room="true"]');
  const step = document.querySelector('.always-allow-step') ? STEP_GROWS_BY : 0;
  const height = contentsHeight + step + (room ? buttonRoom : 0);
  return Math.max(height, Number.parseFloat(contents?.style.minHeight || '0'));
}

const STRIP_HEIGHT = 60;

function listHeight() {
  if (areaHeight === undefined) return viewHeight;
  const hasStrip = document.querySelector('.waiting-strip[data-shown="true"]') !== null;
  return hasStrip ? areaHeight - STRIP_HEIGHT : areaHeight;
}

beforeEach(() => {
  areaHeight = undefined;
  buttonRoom = 0;
  viewHeight = 400;
  viewWidth = 390;
  explanationTop = 0;
  explanationHeight = 24;
  contentsHeight = 1000;
  bounce = 0;
  keepsWholePixels = false;
  isMotionReduced = false;
  isHidden = false;
  frameMilliseconds = 16;
  buttonsTop = 1300;
  lastMessageBottom = 976;
  onDecide.mockReset();
  onUndo.mockReset();
  linesChangedAt.current = Number.NEGATIVE_INFINITY;
  latestGoneAt.current = Number.NEGATIVE_INFINITY;
  readStep.mockReset();
  FakeResizeObserver.live.clear();
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)' && isMotionReduced,
  }));
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => {
    const now = performance.now();
    return setTimeout(() => draw(performance.now()), frameMilliseconds - (now % frameMilliseconds));
  });
  vi.stubGlobal('cancelAnimationFrame', (frame: number) => clearTimeout(frame));
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => isHidden);
  const prototype = HTMLElement.prototype;
  vi.spyOn(prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.className === 'message-list-area') return areaHeight ?? viewHeight;
    return listHeight();
  });
  vi.spyOn(prototype, 'clientWidth', 'get').mockImplementation(() => viewWidth);
  vi.spyOn(prototype, 'scrollHeight', 'get').mockImplementation(() =>
    Math.max(shownHeight(), listHeight()),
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
      const end = Math.max(shownHeight() - listHeight(), 0) + bounce;
      // What was cut off does not come back when there is room again.
      const top = Math.min(scrollTops.get(this) ?? 0, end);
      scrollTops.set(this, top);
      return top;
    },
    set(this: HTMLElement, top: number) {
      const end = Math.max(shownHeight() - listHeight(), 0) + bounce;
      const place = Math.min(Math.max(top, 0), end);
      scrollTops.set(this, keepsWholePixels ? Math.floor(place) : place);
    },
  });
  vi.spyOn(prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    // The lines of the command box, of which it shows a part until it is opened.
    if (this.parentElement?.matches('.command-box-command')) return new DOMRect(0, 0, 358, 4000);
    if (this.dataset.mostLines) return new DOMRect(0, 0, 358, 240);
    // Asked for in every frame, where a search by role would take too long.
    const messages = document.querySelector('.message-list') as HTMLElement;
    if (this === messages) return new DOMRect(0, 0, 390, listHeight());
    const contentsTop = -messages.scrollTop;
    const contents = messages.firstElementChild;
    if (this === contents) return new DOMRect(0, contentsTop, 390, shownHeight());
    if (this.dataset.at) {
      return new DOMRect(
        16,
        contentsTop + Number(this.dataset.at),
        358,
        Number(this.dataset.high ?? 24),
      );
    }
    if (this.matches('.explanation')) {
      return new DOMRect(16, contentsTop + explanationTop, viewWidth - 32, explanationHeight);
    }
    if (this === contents?.lastElementChild) {
      return new DOMRect(16, contentsTop, 358, lastMessageBottom);
    }
    if (this.matches('.reply-card')) {
      return new DOMRect(4, contentsTop + Number(this.dataset.top), 382, 300);
    }
    if (this.matches('.reply-card .decision-buttons-row')) {
      return new DOMRect(16, contentsTop + Number(this.dataset.top), 358, 48);
    }
    return new DOMRect(16, contentsTop + buttonsTop, 104, 48);
  });
});

afterEach(() => {
  // A glide on its way ends with the list, so the list goes before what jsdom lacks.
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, 'offsetTop');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTop');
});

/** What can be opened in a card: a long command, and the explanation of a decided one. */
function OpenedParts() {
  const [isWhole, setIsWhole] = useState(false);
  const [isExplained, setIsExplained] = useState(false);
  return (
    <>
      <CommandBox
        command="rm old.txt"
        mostLines={12}
        isWhole={isWhole}
        onShowWhole={() => setIsWhole(true)}
        onCutChange={() => {}}
      />
      <button type="button" aria-expanded={isExplained} onClick={() => setIsExplained(true)}>
        <span>Explanation</span>
      </button>
    </>
  );
}

const onUndo = vi.fn();
const linesChangedAt = { current: Number.NEGATIVE_INFINITY };
const latestGoneAt = { current: Number.NEGATIVE_INFINITY };

const toolCall: ToolCall = {
  id: '4',
  parentToolCallId: null,
  name: 'Read',
  status: 'done',
  textPosition: 0,
  inputText: '{"file_path":"leeks.md"}',
  isInputCut: false,
  result: 'Leeks',
  isResultCut: true,
};

const commandCall: ToolCall = { ...toolCall, name: 'Bash', inputText: '{"command":"rm old.txt"}' };

/** The step of a command when it has an explanation, and one that read a file when not. */
function OpenedStep({ explanation }: { explanation: StepExplanation | undefined }) {
  const [isOpen, setIsOpen] = useState(false);
  const step = explanation ? commandCall : toolCall;
  const stepExplanations: Record<string, StepExplanation> = explanation ? { '4': explanation } : {};
  return (
    <StepLine
      line={{ key: 'line-4', as: 'kind', steps: [step] }}
      explanations={{ stepExplanations, askStepExplanation: () => {} }}
      stepsUnder={new Map()}
      allowedStepIds={new Set()}
      alwaysAllowedStepIds={new Set()}
      isOpen={isOpen}
      openRowIds={new Set()}
      onPress={() => setIsOpen(!isOpen)}
      onPressRow={() => {}}
      readStep={readStep}
    />
  );
}

const waitingCommand: Command = {
  id: '5',
  replyId: '2',
  askedByToolCallId: null,
  command: 'rm old.txt',
  timeout: null,
  status: 'waiting',
  isSudo: false,
  protectedService: null,
  waitsBecause: 'delete',
  warning: null,
  cannotRunMessage: null,
  canAlwaysAllow: true,
  isAlwaysAllowed: false,
  explanation: 'It deletes a file.',
  usedByToolCallId: null,
  createdAt: '2026-01-05T09:30:00.000Z',
  decidedAt: null,
};

/** The real card in its reply. Its command counts as shown whole once that button was pressed. */
function CommandInReply({ status, decisions, notice }: NonNullable<Shown['card']>) {
  const message: ReplyChat['messages'][number] = {
    id: '2',
    key: '2',
    readLength: 0,
    role: 'assistant',
    text: '',
    status: 'done',
    error: null,
    files: [],
    toolCalls: [],
    commands: [{ ...waitingCommand, status: status ?? 'waiting' }],
  };
  const chat: ReplyChat = {
    messages: [message],
    phase: 'idle',
    connectionLost: false,
    commandRead: 'none',
    retryCommandRead: () => {},
    explanations: {},
    askExplanation: () => {},
    decisions: decisions ?? {},
    commandNotices: notice === undefined ? {} : { '5': notice },
    decide: onDecide,
    readStep,
  };
  return <Reply message={message} chat={chat} onNewChat={() => {}} />;
}

type Shown = {
  card?: { status?: string; decisions?: ReplyChat['decisions']; notice?: string };
  chatKey?: string;
  sentCount?: number;
  sentTops?: number[];
  opensAtStart?: boolean;
  canDecide?: boolean;
  canOpen?: boolean;
  hasStep?: boolean;
  explanation?: StepExplanation;
  runs?: boolean;
  // The waiting commands of the chat, each with the place of its card in the contents.
  waiting?: Record<string, number>;
  // Those cards have Deny and Allow, which end 52 px above the foot of the frame.
  hasRow?: boolean;
  // A remembered line with Undo, which is pressed already when it is at Undoing.
  undo?: 'Undo' | 'Undoing';
};

function view(shown: Shown) {
  const { chatKey = '1', sentCount = 0, sentTops = [100, 500] } = shown;
  const { canDecide = false, canOpen = false, hasStep = false, runs = false } = shown;
  const waiting = Object.entries(shown.waiting ?? {});
  return (
    <StrictMode>
      <MessageList
        chatKey={chatKey}
        sentCount={sentCount}
        waitingCommandIds={waiting.map(([id]) => id)}
        linesChangedAt={linesChangedAt}
        opensAtStart={shown.opensAtStart}
      >
        {sentTops.map((top) => (
          <article key={top} data-role="user" data-top={top} />
        ))}
        <article data-role="assistant" data-top="900">
          <p>Leeks like a deep soil.</p>
          {waiting.map(([id, top]) => (
            <div key={id} className="reply-card" data-top={top}>
              {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls */}
              <div data-command-id={id} role="group" aria-label={`Command ${id}`} tabIndex={-1}>
                {shown.hasRow && <div className="decision-buttons-row" data-top={top + 200} />}
              </div>
            </div>
          ))}
          {canOpen && <OpenedParts />}
          {shown.undo && (
            <RememberedLine
              save={memorySave('31')}
              onUndo={onUndo}
              isUndoing={shown.undo === 'Undoing'}
              linesChangedAt={linesChangedAt}
            />
          )}
          {shown.card && <CommandInReply {...shown.card} />}
          <div className="reply-steps" data-running={runs || undefined}>
            {hasStep && <OpenedStep explanation={shown.explanation} />}
          </div>
          {canDecide && (
            <DecisionButtons
              canAllow
              rowSentence={undefined}
              pending={undefined}
              describedBy="command"
              deny={{ words: 'Deny', onPress: () => onDecide('deny') }}
              allow={{ words: 'Allow', onPress: () => onDecide('allow') }}
            />
          )}
        </article>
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
function tellOfSize() {
  act(() => {
    for (const observer of FakeResizeObserver.live) observer.callback();
  });
}

/** The browser tells of the size of one element, and only a watcher that observes it hears. */
function tellOfSizeOf(element: HTMLElement) {
  act(() => {
    for (const observer of FakeResizeObserver.live) {
      if (observer.observed.includes(element)) observer.callback();
    }
  });
}

/** One frame: the event of the last scroll, and then what asked for the frame. */
function drawFrame() {
  fireEvent.scroll(list());
  act(() => vi.advanceTimersByTime(frameMilliseconds));
}

/** The place of the list in each frame until it asks for no more. */
function drawFrames() {
  const places: number[] = [];
  while (vi.getTimerCount() > 0 && places.length < 1000) {
    drawFrame();
    places.push(list().scrollTop);
  }
  return places;
}

/** A change of size, and time for the list to come to rest. */
function resize() {
  tellOfSize();
  drawFrames();
}

function ownerScrollsTo(top: number) {
  list().scrollTop = top;
  fireEvent.scroll(list());
}

function textComes(height = 100) {
  contentsHeight += height;
  tellOfSize();
}

function textArrives(height = 100) {
  contentsHeight += height;
  resize();
}

function end() {
  return shownHeight() - listHeight();
}

/** A press on the step line, after which the contents are higher or lower before the click is over. */
function pressStep(growsBy: number) {
  const drawAndGrow = () => {
    flushSync(() => {});
    contentsHeight += growsBy;
    lastMessageBottom += growsBy;
  };
  document.body.addEventListener('click', drawAndGrow, { once: true });
  fireEvent.click(screen.getByRole('button', { name: /^(Read a file|Ran a command)$/ }));
  resize();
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

test('without a sent message opens at the start once that is there, and follows at the end', () => {
  contentsHeight = 100;
  const { rerender } = render(view({ sentTops: [] }));
  resize();
  contentsHeight = 1000;
  rerender(view({ sentTops: [], opensAtStart: true }));
  resize();
  expect(list().scrollTop).toBe(0);
  textArrives();
  expect(list().scrollTop).toBe(0);
  ownerScrollsTo(end());
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('a start that fits the view follows what comes', () => {
  contentsHeight = 100;
  render(view({ sentTops: [], opensAtStart: true }));
  textArrives(900);
  expect(list().scrollTop).toBe(end());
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
  drawFrames();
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
  drawFrames();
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

test('a scroll up between the press on Send and the answer stays', () => {
  const { rerender } = openAtEnd({ sentTops: [100] });
  rerender(view({ sentCount: 1, sentTops: [100, 900] }));
  ownerScrollsTo(200);
  // The answer draws the list again, and then the reply's text comes.
  rerender(view({ sentCount: 1, sentTops: [100, 900] }));
  textArrives();
  expect(list().scrollTop).toBe(200);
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

test('it watches the size of the view, of the contents of the chat on screen and of its messages', () => {
  const { rerender, unmount } = render(view({}));
  rerender(view({ chatKey: '2' }));
  expect(FakeResizeObserver.live.size).toBe(1);
  const [observer] = FakeResizeObserver.live;
  expect(observer?.observed[0]).toBe(list());
  expect(observer?.observed[1]).toBe(list().firstElementChild);
  expect(observer?.observed[2]).toBe(list().parentElement);
  expect(observer?.observed.slice(3)).toEqual([...document.querySelectorAll('article')]);
  unmount();
  expect(FakeResizeObserver.live.size).toBe(0);
});

test('Go to latest', () => {
  render(view({}));
  ownerScrollsTo(200);
  expect(latestShows()).toBe(true);
  latest().focus();
  fireEvent.click(latest());
  expect(latestShows()).toBe(false);
  drawFrames();
  expect(list().scrollTop).toBe(end());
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

/** A list that has begun to glide down 300 px. */
function glide() {
  openAtEnd();
  textComes(300);
  drawFrame();
  drawFrame();
  expect(list().scrollTop).toBeGreaterThan(600);
  expect(list().scrollTop).toBeLessThan(end() - 100);
}

test.each([16, 8])('new text glides in with a frame every %d ms', (milliseconds) => {
  frameMilliseconds = milliseconds;
  openAtEnd();
  textComes(200);
  expect(list().scrollTop).toBe(600);
  const places = drawFrames();
  // In 80 ms it goes 63 % of the way, however many frames that takes.
  expect(places[80 / milliseconds - 1]).toBeCloseTo(600 + 200 * (1 - Math.exp(-1)), 0);
  const steps = places.map((place, index) => place - (places[index - 1] ?? 600));
  for (const step of steps.slice(0, -1)) expect(step).toBeGreaterThanOrEqual(1);
  expect(places.at(-1)).toBe(end());
  // `drawFrames` ends when no more frame is asked for.
  expect(places.length).toBeLessThan(80);
});

test.each([16, 8])(
  'the glide lands where the browser keeps whole pixels, with a frame every %d ms',
  (milliseconds) => {
    frameMilliseconds = milliseconds;
    keepsWholePixels = true;
    openAtEnd();
    textComes(200);
    const places = drawFrames();
    expect(places.at(-1)).toBe(end());
    expect(new Set(places).size).toBe(places.length);
  },
);

test('the glide lands at once where a step of 1 px moves nothing', () => {
  openAtEnd();
  textComes(200);
  // A page zoomed far out: the position is kept in steps of 4 px.
  const keep = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop');
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    ...keep,
    set(this: HTMLElement, top: number) {
      keep?.set?.call(this, Math.floor(top / 4) * 4);
    },
  });
  expect(drawFrames().at(-1)).toBe(end());
});

test('more text on the way goes into the same glide', () => {
  glide();
  const before = list().scrollTop;
  textComes(100);
  expect(list().scrollTop).toBe(before);
  // The frame of the glide and none beside it.
  expect(vi.getTimerCount()).toBe(1);
  drawFrames();
  expect(list().scrollTop).toBe(end());
});

test('a send and "Go to latest" glide too', () => {
  const { rerender } = render(view({}));
  rerender(view({ sentCount: 1 }));
  expect(list().scrollTop).toBe(500);
  expect(drawFrames().length).toBeGreaterThan(5);
  expect(list().scrollTop).toBe(end());
  ownerScrollsTo(300);
  fireEvent.click(latest());
  expect(list().scrollTop).toBe(300);
  expect(drawFrames().length).toBeGreaterThan(5);
  expect(list().scrollTop).toBe(end());
});

test('it goes at once from more than one view away, and glides from one view away', () => {
  render(view({}));
  ownerScrollsTo(end() - 401);
  fireEvent.click(latest());
  expect(list().scrollTop).toBe(end());
  expect(vi.getTimerCount()).toBe(0);
  ownerScrollsTo(end() - 400);
  fireEvent.click(latest());
  expect(list().scrollTop).toBe(end() - 400);
});

test('a glide that gets more than one view behind is at the end in its next frame', () => {
  glide();
  textComes(400);
  drawFrame();
  expect(list().scrollTop).toBe(end());
  expect(vi.getTimerCount()).toBe(0);
});

test('with reduced motion it goes at once', () => {
  isMotionReduced = true;
  const { rerender } = openAtEnd();
  textComes();
  expect(list().scrollTop).toBe(end());
  ownerScrollsTo(300);
  fireEvent.click(latest());
  expect(list().scrollTop).toBe(end());
  ownerScrollsTo(300);
  rerender(view({ sentCount: 1 }));
  expect(list().scrollTop).toBe(end());
  expect(vi.getTimerCount()).toBe(0);
});

test('in a hidden tab it goes at once', () => {
  openAtEnd();
  isHidden = true;
  textComes();
  expect(list().scrollTop).toBe(end());
  expect(vi.getTimerCount()).toBe(0);
});

test('a tab that is hidden ends the glide at the end of the list', () => {
  glide();
  isHidden = true;
  fireEvent(document, new Event('visibilitychange'));
  expect(list().scrollTop).toBe(end());
  expect(vi.getTimerCount()).toBe(0);
});

test('text that came while the tab was hidden is there at once when it is shown', () => {
  openAtEnd();
  // A hidden page is not told of changes of size.
  contentsHeight += 200;
  fireEvent(document, new Event('visibilitychange'));
  expect(list().scrollTop).toBe(end());
  tellOfSize();
  expect(vi.getTimerCount()).toBe(0);
});

test('a tab that is shown again leaves a list where it was opened', () => {
  render(view({ sentTops: [100, 560] }));
  resize();
  fireEvent(document, new Event('visibilitychange'));
  expect(list().scrollTop).toBe(560);
});

test('what makes the view smaller takes the text along at once, and the rest glides', () => {
  openAtEnd();
  viewHeight -= 24;
  textComes(100);
  expect(list().scrollTop).toBe(624);
  drawFrames();
  expect(list().scrollTop).toBe(end());
});

test('another chat ends the glide of the last one', () => {
  const { rerender } = openAtEnd();
  textComes(300);
  rerender(view({ chatKey: '2', sentTops: [100, 300] }));
  expect(vi.getTimerCount()).toBe(0);
  expect(list().scrollTop).toBe(300);
});

test('a send goes to the end right after a scroll up whose event has not arrived', () => {
  const { rerender } = openAtEnd();
  list().scrollTop = 300;
  rerender(view({ sentCount: 1 }));
  drawFrames();
  expect(list().scrollTop).toBe(end());
});

test('a glide gives way to a scroll whose event has not arrived', () => {
  glide();
  const place = list().scrollTop - 50;
  list().scrollTop = place;
  act(() => vi.advanceTimersByTime(frameMilliseconds));
  expect(list().scrollTop).toBe(place);
  expect(vi.getTimerCount()).toBe(0);
});

test('a glide gives way to a scroll up of less than a pixel', () => {
  glide();
  ownerScrollsTo(list().scrollTop - 0.5);
  expect(vi.getTimerCount()).toBe(0);
});

test('a scroll up just before the tab was hidden stays', () => {
  openAtEnd();
  list().scrollTop = 300;
  contentsHeight += 100;
  fireEvent(document, new Event('visibilitychange'));
  expect(list().scrollTop).toBe(300);
});

test('a view that grows with the text leaves the list where it is until the glide', () => {
  openAtEnd();
  viewHeight += 24;
  textComes(100);
  expect(list().scrollTop).toBe(600);
});

test('a list that is gone neither glides nor listens', () => {
  const listen = vi.spyOn(EventTarget.prototype, 'addEventListener');
  const { unmount } = openAtEnd();
  textComes(200);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  // Not those of React, which listens on its own root and never lets go of it.
  const ours = listen.mock.calls.filter(([type], index) => {
    const target = listen.mock.contexts[index];
    return target === window ? /^pointer/.test(type) : type === 'visibilitychange';
  });
  const signals = ours.map(([, , options]) => (options as AddEventListenerOptions).signal);
  expect(signals.length).toBeGreaterThan(0);
  expect(signals.every((signal) => signal?.aborted)).toBe(true);
});

type Pointer = { name: string; down(target?: Element): void; up(target?: Element): void };

function touch(type: string, target: Element, identifier = 0, others: number[] = []) {
  const event = new Event(type, { bubbles: true });
  const changedTouches = [{ identifier }];
  const touches = others.map((other) => ({ identifier: other }));
  if (type === 'touchstart') touches.push({ identifier });
  fireEvent(target, Object.assign(event, { changedTouches, touches }));
}

const mouse: Pointer = {
  name: 'mouse button',
  down: (target = list()) => fireEvent.pointerDown(target, { pointerId: 1, pointerType: 'mouse' }),
  up: (target = document.body) => fireEvent.pointerUp(target, { pointerId: 1 }),
};
const finger: Pointer = {
  name: 'finger',
  down: (target = list()) => {
    fireEvent.pointerDown(target, { pointerId: 2, pointerType: 'touch' });
    touch('touchstart', target);
  },
  up: (target = list()) => touch('touchend', target),
};
const pointers = [mouse, finger];

test.each(pointers)('a $name that goes down ends the glide', ({ down }) => {
  glide();
  const place = list().scrollTop;
  down();
  expect(vi.getTimerCount()).toBe(0);
  textComes();
  expect(drawFrames()).toEqual([]);
  expect(list().scrollTop).toBe(place);
});

test.each(pointers)('text that comes under a resting $name moves nothing', ({ down }) => {
  const { rerender } = openAtEnd();
  down();
  textComes();
  viewHeight -= 24;
  tellOfSize();
  rerender(view({ sentCount: 1 }));
  expect(list().scrollTop).toBe(600);
  expect(vi.getTimerCount()).toBe(0);
});

test.each(pointers)('a $name that comes up near the end lets the list follow', ({ down, up }) => {
  openAtEnd();
  down();
  textComes(64);
  up();
  expect(drawFrames().length).toBeGreaterThan(5);
  expect(list().scrollTop).toBe(end());
});

test.each(pointers)('a $name that comes up far from the end does not', ({ down, up }) => {
  openAtEnd();
  down();
  textComes(65);
  expect(latestShows()).toBe(false);
  up();
  expect(latestShows()).toBe(true);
  textArrives();
  expect(list().scrollTop).toBe(600);
});

test.each(pointers)('a $name that pulled the list up a little stops it', ({ down, up }) => {
  openAtEnd();
  down();
  ownerScrollsTo(580);
  textComes(24);
  up();
  textArrives();
  expect(list().scrollTop).toBe(580);
});

test('a press on a list at rest does not move it', () => {
  render(view({ sentTops: [100, 560] }));
  resize();
  mouse.down();
  mouse.up();
  expect(vi.getTimerCount()).toBe(0);
  expect(list().scrollTop).toBe(560);
});

test('a press far from the end does not move the list with a later one', () => {
  openAtEnd();
  mouse.down();
  textComes(200);
  mouse.up();
  ownerScrollsTo(end() - 60);
  mouse.down();
  mouse.up();
  expect(vi.getTimerCount()).toBe(0);
  expect(list().scrollTop).toBe(end() - 60);
});

test('a finger that stays down while another chat opens holds that one too', () => {
  const { rerender } = openAtEnd();
  finger.down();
  rerender(view({ chatKey: '2', sentTops: [100, 560] }));
  tellOfSize();
  textComes();
  expect(vi.getTimerCount()).toBe(0);
  expect(list().scrollTop).toBe(560);
});

test.each<[string, () => void, () => void]>([
  ['mouse button', mouse.down, () => fireEvent.pointerCancel(document.body, { pointerId: 1 })],
  ['finger', finger.down, () => touch('touchcancel', list())],
])('a %s that the browser takes away lets go of the list', (_, down, cancel) => {
  openAtEnd();
  down();
  textComes(24);
  cancel();
  drawFrames();
  expect(list().scrollTop).toBe(end());
});

test('a finger that scrolls holds the list until it comes up', () => {
  openAtEnd();
  finger.down();
  // The browser takes the finger over to scroll, and it is still down.
  fireEvent.pointerCancel(list(), { pointerId: 2, pointerType: 'touch' });
  textComes(24);
  expect(vi.getTimerCount()).toBe(0);
  finger.up();
  expect(vi.getTimerCount()).toBe(1);
});

test('the first of two fingers that comes up does not let go of the list', () => {
  openAtEnd();
  finger.down();
  touch('touchstart', list(), 1, [0]);
  finger.up();
  textComes(24);
  expect(vi.getTimerCount()).toBe(0);
});

test('a second finger does not let go of the first', () => {
  openAtEnd();
  finger.down();
  touch('touchstart', list(), 1, [0]);
  touch('touchend', list(), 1, [0]);
  textComes(24);
  expect(vi.getTimerCount()).toBe(0);
});

test('a finger that came up unseen lets go with the next tap', () => {
  openAtEnd();
  finger.down();
  touch('touchstart', list(), 1);
  touch('touchend', list(), 1);
  textComes(24);
  drawFrames();
  expect(list().scrollTop).toBe(end());
});

test('a finger on words that are drawn anew lets go of the list all the same', () => {
  openAtEnd();
  const words = screen.getByText('Leeks like a deep soil.');
  finger.down(words);
  const place = words.parentElement as Element;
  words.remove();
  textComes(24);
  finger.up(words);
  drawFrames();
  expect(list().scrollTop).toBe(end());
  // React takes it out itself when the test ends.
  place.append(words);
});

test('a mouse button that came up unseen lets go with the next move of the mouse', () => {
  openAtEnd();
  mouse.down();
  fireEvent.pointerMove(document.body, { pointerId: 1, buttons: 1 });
  textComes(24);
  expect(vi.getTimerCount()).toBe(0);
  fireEvent.pointerMove(document.body, { pointerId: 1, buttons: 0 });
  drawFrames();
  expect(list().scrollTop).toBe(end());
});

test('a finger that was down when the tab was hidden does not hold the list later', () => {
  openAtEnd();
  finger.down();
  fireEvent(document, new Event('visibilitychange'));
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test.each<[string, () => void]>([
  ['a wheel', () => fireEvent.wheel(list(), { deltaY: 10 })],
  ['a key', () => fireEvent.keyDown(list(), { key: 'ArrowDown' })],
  ['the scrollbar pulled down', () => ownerScrollsTo(list().scrollTop + 20)],
  ['the scrollbar pulled up', () => ownerScrollsTo(list().scrollTop - 20)],
])('%s ends the glide, and far from the end the list no longer follows', (_, scroll) => {
  glide();
  scroll();
  const place = list().scrollTop;
  expect(vi.getTimerCount()).toBe(0);
  expect(latestShows()).toBe(true);
  textArrives();
  expect(list().scrollTop).toBe(place);
});

test('a wheel close to the end ends the glide, and the next text starts it again', () => {
  openAtEnd();
  textComes(24);
  fireEvent.wheel(list(), { deltaY: 10 });
  expect(vi.getTimerCount()).toBe(0);
  textArrives(24);
  expect(list().scrollTop).toBe(end());
});

// What would carry Deny and Allow, each with less than one view to go.
type Shows = (shown: Shown) => void;
const movements: [string, (show: Shows) => void][] = [
  ['new text', () => textComes(200)],
  ['a send', (show) => show({ sentCount: 1, sentTops: [100, 500, 1050], canDecide: true })],
  ['"Go to latest"', () => fireEvent.click(latest())],
];

/** A list with Deny and Allow in it for so long that they can be pressed. */
function openWithReadyButtons(movement: string) {
  const { rerender } = openAtEnd({ canDecide: true });
  if (movement !== 'new text') ownerScrollsTo(end() - 300);
  tellOfSize();
  while (allow().getAttribute('aria-disabled') === 'true') drawFrame();
  return (shown: Shown) => rerender(view(shown));
}

function allow() {
  return screen.getByRole('button', { name: 'Allow' });
}

function tapAllow() {
  fireEvent.pointerDown(allow(), { pointerId: 2, pointerType: 'touch' });
  fireEvent.pointerUp(allow(), { pointerId: 2, pointerType: 'touch' });
  fireEvent.click(allow(), { detail: 1 });
}

describe.each([
  ['in view', 850],
  ['below the view', 980],
])('with decision buttons %s nothing glides', (_, top) => {
  test.each(movements)('%s is at the end in the same task', (movement, move) => {
    buttonsTop = top;
    const show = openWithReadyButtons(movement);
    move(show);
    expect(list().scrollTop).toBe(end());
    for (let frame = 0; frame < 5; frame += 1) drawFrame();
    expect(list().scrollTop).toBe(end());
  });

  test.each(movements)('a press within 800 ms of %s sends nothing', async (movement, move) => {
    buttonsTop = top;
    const show = openWithReadyButtons(movement);
    // A browser tells of a new message before the next frame.
    await act(async () => move(show));
    let milliseconds = 0;
    while (milliseconds < 768) {
      drawFrame();
      milliseconds += frameMilliseconds;
      tapAllow();
    }
    expect(onDecide).not.toHaveBeenCalled();
    for (let frame = 0; frame < 5; frame += 1) drawFrame();
    tapAllow();
    expect(onDecide).toHaveBeenCalledTimes(1);
  });
});

test('decision buttons that come into a gliding list are never seen to glide', () => {
  const { rerender } = openAtEnd();
  textComes(300);
  drawFrame();
  rerender(view({ canDecide: true }));
  drawFrame();
  expect(list().scrollTop).toBe(end());
});

test('a finger that comes up does not move a list with decision buttons', () => {
  const show = openWithReadyButtons('new text');
  finger.down();
  textComes(24);
  finger.up();
  expect(list().scrollTop).toBe(600);
  for (let frame = 0; frame < 5; frame += 1) drawFrame();
  expect(list().scrollTop).toBe(600);
  // It still follows, with the next text.
  show({ canDecide: false });
  textArrives(24);
  expect(list().scrollTop).toBe(end());
});

describe.each([
  ['a waiting card', true],
  ['a decided card', false],
])('in %s', (_, canDecide) => {
  test.each(['Show the whole command', 'Explanation'])(
    'what was opened stays where it was: a press on %s',
    (name) => {
      openAtEnd({ canDecide, canOpen: true });
      const top = list().scrollTop;
      fireEvent.click(screen.getByText(name));
      textArrives(4000);
      expect(list().scrollTop).toBe(top);
      expect(latestShows()).toBe(true);
      // Neither does the reply that goes on, nor a scroll while the owner reads.
      ownerScrollsTo(top + 40);
      textArrives();
      expect(list().scrollTop).toBe(top + 40);

      fireEvent.click(latest());
      drawFrames();
      textArrives();
      expect(list().scrollTop).toBe(end());
    },
  );
});

test('a command shown whole stays where it was when the list was still gliding', () => {
  openAtEnd({ canOpen: true });
  textComes();
  drawFrame();
  const top = list().scrollTop;
  fireEvent.click(screen.getByText('Show the whole command'));
  textArrives(4000);
  expect(top).toBeLessThan(700);
  expect(list().scrollTop).toBe(top);
});

test('a command shown whole stays where it was: also when its button has gone by then', () => {
  openAtEnd({ canOpen: true });
  const top = list().scrollTop;
  const button = screen.getByText('Show the whole command');
  // A browser lets React draw before the click reaches the document.
  const drawAndGrow = () => {
    flushSync(() => {});
    contentsHeight += 4000;
  };
  document.body.addEventListener('click', drawAndGrow, { once: true });
  fireEvent.click(button);
  expect(button.isConnected).toBe(false);
  ownerScrollsTo(top + 10);
  resize();
  expect(list().scrollTop).toBe(top + 10);
});

test('an opened step line stays where it was', () => {
  openAtEnd({ hasStep: true });
  const top = list().scrollTop;
  fireEvent.click(screen.getByRole('button', { name: 'Read a file' }));
  textArrives(4000);
  textArrives();
  expect(list().scrollTop).toBe(top);
  expect(latestShows()).toBe(true);
});

const ON_ITS_WAY: StepExplanation = { text: null, state: { kind: 'on-its-way' } };
const CAME: StepExplanation = { text: 'Deletes old.txt.', state: undefined };

test.each([
  ['a long chat', 1000],
  ['a chat shorter than the view', 200],
])('an explanation that arrives in an opened step moves nothing: %s', (_, height) => {
  contentsHeight = height;
  lastMessageBottom = height - 24;
  const shown = { hasStep: true, sentTops: [0], runs: true };
  const { rerender } = openAtEnd({ ...shown, explanation: ON_ITS_WAY });
  const top = list().scrollTop;
  pressStep(120);
  rerender(view({ ...shown, explanation: CAME }));
  expect(screen.getByText('Deletes old.txt.')).toBeDefined();
  lastMessageBottom += 250;
  textArrives(250);
  expect(list().scrollTop).toBe(top);
  // Nor does the reply that goes on, before the owner has gone to the end.
  textArrives();
  expect(list().scrollTop).toBe(top);
  ownerScrollsTo(end());
  textArrives();
  expect(list().scrollTop).toBe(end());
});

/** The explanation gets higher, and the contents with it, before the browser tells of any size. */
function explanationGrows(growsBy: number, draw: () => void) {
  explanationHeight += growsBy;
  contentsHeight += growsBy;
  lastMessageBottom += growsBy;
  draw();
}

describe('an explanation that arrives while the owner reads', () => {
  const shown: Shown = { hasStep: true, explanation: ON_ITS_WAY };

  /** The owner has opened the step and reads at 700, away from the end. */
  function openAndRead(changes: Shown = {}) {
    contentsHeight = 2000;
    lastMessageBottom = 1976;
    const { rerender } = openAtEnd({ ...shown, ...changes });
    pressStep(120);
    ownerScrollsTo(700);
    return (more: Shown = {}) =>
      rerender(view({ ...shown, ...changes, explanation: CAME, ...more }));
  }

  test('above the view leaves the text where it is', () => {
    explanationTop = 600;
    const draw = openAndRead();
    explanationGrows(100, draw);
    // At once, before anything is painted.
    expect(list().scrollTop).toBe(800);
    fireEvent.scroll(list());
    resize();
    expect(list().scrollTop).toBe(800);
    // It is no way of the owner to the end.
    textArrives();
    expect(list().scrollTop).toBe(800);
  });

  test.each([
    ['partly in the view', 690],
    ['in the view', 800],
    ['below the view', 1500],
  ])('%s moves nothing', (_, top) => {
    explanationTop = top;
    const draw = openAndRead();
    explanationGrows(100, draw);
    resize();
    expect(list().scrollTop).toBe(700);
  });

  test('above the view close to the end does not start the following', () => {
    explanationTop = 100;
    const draw = openAndRead();
    ownerScrollsTo(end() - 70);
    explanationGrows(100, draw);
    resize();
    expect(end() - list().scrollTop).toBe(70);
    const top = list().scrollTop;
    textArrives();
    expect(list().scrollTop).toBe(top);
  });

  test('moves nothing under a finger on the list', () => {
    explanationTop = 100;
    const draw = openAndRead();
    finger.down();
    explanationGrows(100, draw);
    resize();
    expect(list().scrollTop).toBe(700);
  });

  test('leaves the text where it is in a list that follows, which goes on to its end', () => {
    explanationTop = 100;
    const draw = openAndRead();
    ownerScrollsTo(end());
    const atEnd = list().scrollTop;
    explanationGrows(100, draw);
    expect(list().scrollTop).toBe(atEnd + 100);
    tellOfSize();
    expect(drawFrames().every((top) => top === atEnd + 100)).toBe(true);

    // Also in the middle of a glide, which neither ends nor starts anew.
    textComes(200);
    drawFrame();
    drawFrame();
    const top = list().scrollTop;
    const below = end() - top;
    expect(below).toBeGreaterThan(0);
    explanationGrows(100, draw);
    expect(list().scrollTop).toBe(top + 100);
    expect(end() - list().scrollTop).toBe(below);
    tellOfSize();
    const places = drawFrames();
    expect(places.length).toBeGreaterThan(1);
    expect([...places].sort((one, other) => one - other)).toEqual(places);
    expect(list().scrollTop).toBe(end());
    textArrives();
    expect(list().scrollTop).toBe(end());
  });

  test('is no growth when only the width of the list is another one', () => {
    explanationTop = 100;
    const draw = openAndRead();
    viewWidth = 300;
    explanationGrows(24, draw);
    expect(list().scrollTop).toBe(700);
  });

  test('gives none of the kept room back, and stands in it too', () => {
    explanationTop = 100;
    const kept = () => (list().firstElementChild as HTMLElement).style.minHeight;
    contentsHeight = 2000;
    lastMessageBottom = 1976;
    const { rerender } = openAtEnd({ ...shown, runs: true });
    resize();
    expect(kept()).toBe('2000px');
    contentsHeight -= 150;
    lastMessageBottom -= 150;
    pressStep(20);
    // Up a little while the reply runs, which gives nothing back.
    ownerScrollsTo(1580);
    rerender(view(shown));
    expect(kept()).toBe('2000px');
    explanationGrows(100, () => rerender(view({ ...shown, explanation: CAME })));
    fireEvent.scroll(list());
    resize();
    expect(list().scrollTop).toBe(1680);
    expect(kept()).toBe('2100px');
    // The owner's own scroll does.
    ownerScrollsTo(1650);
    expect(kept()).toBe('2050px');
  });

  test('under a card leaves its buttons ready', () => {
    buttonsTop = 750;
    explanationTop = 900;
    const draw = openAndRead({ canDecide: true });
    for (let frame = 0; frame < 60; frame += 1) drawFrame();
    explanationGrows(100, draw);
    resize();
    tapAllow();
    expect(onDecide.mock.calls).toEqual([['allow']]);
  });
});

describe('lines that change their height by themselves while the owner reads', () => {
  function openAndReadAt(top: number, shown: Shown = {}) {
    contentsHeight = 2000;
    lastMessageBottom = 1976;
    openAtEnd(shown);
    resize();
    ownerScrollsTo(top);
  }

  /** Each line by its bottom in the contents and its growth. All are drawn before the list hears. */
  function linesChange(...lines: [bottom: number, grewBy: number][]) {
    const top = list().scrollTop;
    const changes = lines.map(([bottom, grewBy]) => ({ bottomBefore: bottom - top, grewBy }));
    for (const { grewBy } of changes) {
      contentsHeight += grewBy;
      lastMessageBottom += grewBy;
    }
    act(() => tellHeightChanges(list().firstElementChild as HTMLElement, changes));
  }

  function hearOfScrollAndSize() {
    fireEvent.scroll(list());
    resize();
  }

  test.each<[string, [number, number][], number]>([
    ['one that gets lower', [[600, -100]], 600],
    ['one that ends at the top of the view', [[700, -100]], 600],
    ['one that reaches into the view', [[701, -100]], 700],
    [
      'several, of which one is in the view',
      [
        [200, 50],
        [600, -120],
        [800, 90],
      ],
      630,
    ],
  ])('%s', (_, lines, place) => {
    openAndReadAt(700);
    linesChange(...lines);
    // At once, before anything is painted.
    expect(list().scrollTop).toBe(place);
    hearOfScrollAndSize();
    textArrives();
    expect(list().scrollTop).toBe(place);
  });

  /** A remembered line whose Undo is pressed at 900 of the contents, 200 under the top of the view. */
  function pressUndoOfLine() {
    openAndReadAt(700);
    const line = document.createElement('div');
    line.className = 'remembered-line';
    line.innerHTML = '<button type="button" class="remembered-line-undo">Undo</button>';
    list().firstElementChild?.prepend(line);
    const place = { inContents: 900 };
    line.getBoundingClientRect = () =>
      new DOMRect(16, place.inContents - list().scrollTop, 358, 100);
    fireEvent.click(line.firstElementChild as Element);
    return place;
  }

  test('the line whose Undo was pressed stays under the finger', () => {
    const place = pressUndoOfLine();
    // One above the view, two between it and the line, the line itself, and one under it.
    place.inContents = 900 + 20 - 40 - 30;
    linesChange([600, 20], [800, -40], [890, -30], [1000, -60], [1100, 80]);
    expect(list().scrollTop).toBe(650);
    // The scroll event of that is not the owner's, and the next read moves nothing either.
    hearOfScrollAndSize();
    place.inContents += 25;
    linesChange([800, 25]);
    expect(list().scrollTop).toBe(675);
  });

  test('at the end of the chat the pressed line stays too, and its notice comes into sight', () => {
    const place = pressUndoOfLine();
    ownerScrollsTo(end());
    const top = list().scrollTop;
    const line = list().querySelector('.remembered-line') as HTMLElement;
    fireEvent.click(line.firstElementChild as Element);
    place.inContents = top + 200;
    // It gets lower, and the text under it does not drop.
    linesChange([top + 300, -30]);
    expect(list().scrollTop).toBe(top);
    hearOfScrollAndSize();
    expect(list().scrollTop).toBe(top);

    // The view ends 400 under its top.
    const notice = document.createElement('p');
    notice.className = 'remembered-line-notice';
    notice.getBoundingClientRect = () => new DOMRect(16, top + 380 - list().scrollTop, 358, 44);
    line.append(notice);
    linesChange([top + 270, 54]);
    expect(list().scrollTop).toBe(top + 24);
    hearOfScrollAndSize();
    // As after opening a part, the list does not follow what comes under it.
    textArrives();
    expect(list().scrollTop).toBe(top + 24);

    // Of a notice higher than the view the start comes into sight.
    notice.getBoundingClientRect = () => new DOMRect(16, top + 100 - list().scrollTop, 358, 900);
    linesChange([top + 324, 620]);
    expect(list().scrollTop).toBe(top + 100);
  });

  /** The view shows the contents from 700 to 1100. The places are those in the contents. */
  function addToLine(line: Element, className: string, top: number, height: number) {
    const part = document.createElement('p');
    part.className = className;
    part.getBoundingClientRect = () => new DOMRect(16, top - list().scrollTop, 358, height);
    line.append(part);
  }

  test.each<[string, { keepsUndo?: boolean; answer?: number; notice?: number }, number]>([
    ['once Undo has gone, the start of the words comes into sight', {}, 600],
    ['while Undo is there, the line stays where it is', { keepsUndo: true }, 700],
    ['an answer on a pin comes into sight', { keepsUndo: true, answer: 640 }, 640],
    ['but one in sight moves nothing', { keepsUndo: true, answer: 720 }, 700],
    ['and a notice comes before it', { keepsUndo: true, answer: 640, notice: 1030 }, 674],
    ['but not so far that the notice goes out of sight', { notice: 1030 }, 674],
  ])('of a line higher than the view: %s', (_, { keepsUndo, answer, notice }, place) => {
    const pressed = pressUndoOfLine();
    pressed.inContents = 600;
    const line = list().querySelector('.remembered-line') as HTMLElement;
    if (!keepsUndo) line.firstElementChild?.remove();
    addToLine(line, 'remembered-line-words', 600, 400);
    if (answer) addToLine(line, 'remembered-line-answer', answer, 44);
    if (notice) addToLine(line, 'remembered-line-notice', notice, 44);
    linesChange([1100, 10]);
    expect(list().scrollTop).toBe(place);
    hearOfScrollAndSize();
    textArrives();
    expect(list().scrollTop).toBe(place);
  });

  test.each([
    ['floats over the list', 340, 2000, 764],
    ['stands in the strip under it', 410, 2000, 704],
    ['does not show near the end', 340, 1140, 704],
  ])('a notice comes into sight, and "Go to latest" %s', (_, buttonTop, height, place) => {
    pressUndoOfLine();
    contentsHeight = height;
    latest().getBoundingClientRect = () => new DOMRect(143, buttonTop, 104, 44);
    const line = list().querySelector('.remembered-line') as HTMLElement;
    addToLine(line, 'remembered-line-notice', 1060, 44);
    linesChange([1100, 10]);
    expect(latestShows()).toBe(height === 2000);
    expect(list().scrollTop).toBe(place);
  });

  test('under a finger the list stays, though a notice is out of sight', () => {
    pressUndoOfLine();
    fireEvent.pointerDown(list(), { pointerId: 1, pointerType: 'mouse' });
    const line = list().querySelector('.remembered-line') as HTMLElement;
    addToLine(line, 'remembered-line-notice', 1060, 44);
    linesChange([1100, 10]);
    expect(list().scrollTop).toBe(700);
  });

  test.each<[string, () => void]>([
    ['a scroll', () => ownerScrollsTo(710)],
    ['another press', () => fireEvent.click(list())],
  ])('after %s of the owner the line of an earlier Undo keeps no place', (_, act) => {
    const place = pressUndoOfLine();
    act();
    const top = list().scrollTop;
    place.inContents -= 40;
    linesChange([800, -40]);
    expect(list().scrollTop).toBe(top);
  });

  test('near the end, where the browser has moved the list up to the new end', () => {
    openAndReadAt(1500);
    const top = list().scrollTop;
    linesChange([300, -200], [500, -250]);
    expect(list().scrollTop).toBe(top - 450);
    expect(end() - list().scrollTop).toBe(100);
    hearOfScrollAndSize();
    textArrives();
    expect(list().scrollTop).toBe(top - 450);
  });

  test('a list at its end stays there and follows on', () => {
    openAndReadAt(1600);
    linesChange([300, -100]);
    expect(list().scrollTop).toBe(end());
    hearOfScrollAndSize();
    expect(list().scrollTop).toBe(end());
    textArrives();
    expect(list().scrollTop).toBe(end());
  });

  test('the kept room stays as high as it was', () => {
    const kept = () => (list().firstElementChild as HTMLElement).style.minHeight;
    openAndReadAt(1600, { runs: true });
    expect(kept()).toBe('2000px');
    contentsHeight -= 150;
    lastMessageBottom -= 150;
    ownerScrollsTo(1580);
    linesChange([300, -100]);
    expect(kept()).toBe('1900px');
    expect(list().scrollTop).toBe(1480);
  });
});

describe('an Undo that the list moves while it follows', () => {
  beforeEach(() => {
    isMotionReduced = true;
  });

  function undo() {
    return screen.getByRole('button', { name: /^Undo/ });
  }

  let rerenderWith: (shown: Shown) => void;

  function openWithUndo(state: Shown['undo'] = 'Undo') {
    const { rerender } = openAtEnd({ undo: state });
    rerenderWith = (shown) => rerender(view(shown));
    act(() => vi.advanceTimersByTime(400));
  }

  test('takes no press for 400 ms, but the list follows no further', () => {
    openWithUndo();
    textArrives(22);
    fireEvent.click(undo());
    expect(onUndo).not.toHaveBeenCalled();
    const top = list().scrollTop;
    textArrives();
    expect(list().scrollTop).toBe(top);
    act(() => vi.advanceTimersByTime(400));
    fireEvent.click(undo());
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['by less than half its height', [21], 0, 0, 1],
    ['in small moves that add up', [11, 11], 0, 0, 0],
    ['in small moves far apart', [11, 11], 400, 0, 1],
    ['far, and a little while the pause ran', [22, 1], 300, 100, 1],
  ])('pressed after it was moved %s', (_, heights, pause, lastPause, calls) => {
    openWithUndo();
    for (const [index, height] of heights.entries()) {
      if (index > 0) act(() => vi.advanceTimersByTime(pause));
      textArrives(height);
    }
    act(() => vi.advanceTimersByTime(lastPause));
    fireEvent.click(undo());
    expect(onUndo).toHaveBeenCalledTimes(calls);
  });

  test('takes no press right after a keyboard has moved it up', () => {
    openWithUndo();
    viewHeight -= 100;
    resize();
    fireEvent.click(undo());
    expect(onUndo).not.toHaveBeenCalled();
  });

  test('a glide counts as the sum of its steps', () => {
    isMotionReduced = false;
    openWithUndo();
    textArrives(60);
    fireEvent.click(undo());
    expect(onUndo).not.toHaveBeenCalled();
  });

  // The view shows the contents from 400 to 800, and the places are those in the window.
  test.each([
    ['22 px in view', 50, 22, false, 0],
    ['21 px in view', 50, 21, false, 1],
    ['100 px above the view', -50, -100, false, 1],
    ['100 px above the view, under a finger', -50, -100, true, 0],
    ['100 px below the view', 450, 100, false, 1],
  ])('after a change of %s of a list that stays', (_, bottomBefore, grewBy, isHeld, calls) => {
    openWithUndo();
    ownerScrollsTo(400);
    if (isHeld) fireEvent.pointerDown(list(), { pointerId: 1, pointerType: 'mouse' });
    contentsHeight += grewBy;
    const contents = list().firstElementChild as HTMLElement;
    act(() => tellHeightChanges(contents, [{ bottomBefore, grewBy }]));
    fireEvent.click(undo());
    expect(onUndo).toHaveBeenCalledTimes(calls);
  });

  // The room at the end keeps the contents as high as they were, so only the message tells of it.
  // The press looks for a move too, and would take one it is the first to see for a new one.
  test.each([
    ['that was there at the opening', [100, 500], '100'],
    ['that came later', [100, 500, 700], '700'],
  ])('takes a press 400 ms after a message %s has moved it', async (_, sentTops, grown) => {
    buttonsTop = 750;
    openWithUndo();
    // The page is told of a message that comes once its own work is done.
    await act(async () => rerenderWith({ undo: 'Undo', sentTops }));
    // What the owner does has the list look where the line stands.
    fireEvent.wheel(list());
    act(() => vi.advanceTimersByTime(400));

    buttonsTop += 30;
    tellOfSizeOf(document.querySelector(`article[data-top="${grown}"]`) as HTMLElement);
    act(() => vi.advanceTimersByTime(400));
    fireEvent.click(undo());
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  test('goes on moving after a press at Undoing', () => {
    openWithUndo('Undoing');
    fireEvent.click(undo());
    textArrives();
    expect(list().scrollTop).toBe(end());
  });
});

test('no press counts on a card that an explanation above it has just moved', () => {
  const shown = { hasStep: true, canDecide: true };
  buttonsTop = 850;
  const { rerender } = openAtEnd({ ...shown, explanation: ON_ITS_WAY });
  pressStep(120);
  const top = list().scrollTop;
  for (let frame = 0; frame < 60; frame += 1) drawFrame();
  expect(allow().getAttribute('aria-disabled')).toBe('false');

  rerender(view({ ...shown, explanation: CAME }));
  buttonsTop += 72;
  // Before the browser has told of the new size, and after that.
  tapAllow();
  textComes(72);
  tapAllow();
  for (let frame = 0; frame < 49; frame += 1) drawFrame();
  tapAllow();
  expect(onDecide).not.toHaveBeenCalled();
  expect(list().scrollTop).toBe(top);
  for (let frame = 0; frame < 5; frame += 1) drawFrame();
  tapAllow();
  expect(onDecide.mock.calls).toEqual([['allow']]);
});

test('Show all of a text block stays where it was', async () => {
  let answer = (_: Answer<WholeToolCall>) => {};
  readStep.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const { rerender } = openAtEnd({ hasStep: true });
  fireEvent.click(screen.getByRole('button', { name: 'Read a file' }));
  textArrives(200);
  ownerScrollsTo(end());
  const top = list().scrollTop;
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  // The chat is drawn again while the text is on its way, and nothing has grown yet.
  rerender(view({ hasStep: true }));
  const { id, name, status } = toolCall;
  const step = { id, name, status, replyId: '2', parentToolCallId: null, input: {} };
  await act(async () => answer({ ok: true, value: { ...step, result: 'Leeks and beans' } }));
  textArrives(4000);
  expect(list().scrollTop).toBe(top);
});

test.each<[string, () => void]>([
  ['the owner has scrolled since', () => ownerScrollsTo(end() - 100)],
  ['more than 64 px have come below', () => textArrives(65)],
])('a list does not follow once what was opened is closed when %s', (_, change) => {
  openAtEnd({ hasStep: true });
  pressStep(200);
  change();
  pressStep(-200);
  const top = list().scrollTop;
  textArrives();
  expect(list().scrollTop).toBe(top);
});

test('a list follows after the way of the owner to its end alone, in any order of events', () => {
  isMotionReduced = true;
  HTMLElement.prototype.scrollIntoView = () => {};
  let seed = 7;
  const random = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  for (let round = 0; round < 20; round += 1) {
    viewHeight = 400;
    contentsHeight = 200 + random(2) * 800;
    lastMessageBottom = contentsHeight - 24;
    const shown = { hasStep: true, sentTops: [0], explanation: ON_ITS_WAY };
    const { rerender, unmount } = render(view({ ...shown, runs: true }));
    ownerScrollsTo(end());
    let follows = contentsHeight === 200 || end() > 0;
    let followedBefore = false;
    let opened = 0;
    let runs = true;
    const startOrEnd = () => {
      runs = random(2) === 0;
      rerender(view({ ...shown, runs }));
    };
    const changeHeight = (by: number) => {
      lastMessageBottom += by;
      textArrives(by);
    };
    // One pixel less can be what zoom leaves.
    const isStillAtEnd = (from: number) =>
      from - list().scrollTop === 1 && end() - list().scrollTop <= 1;
    const scroll = (to: number) => {
      const top = list().scrollTop;
      ownerScrollsTo(Math.max(0, Math.min(to, end())));
      if (list().scrollTop === top || isStillAtEnd(top)) return;
      if (list().scrollTop < top) follows = false;
      else if (end() - list().scrollTop <= 64) follows = true;
      followedBefore = false;
    };
    // As to a notice: this never starts the following.
    const pageScrolls = (by: number) => {
      const top = list().scrollTop;
      list().scrollTop = top + by;
      act(() => bringIntoView(list()));
      fireEvent.scroll(list());
      if (list().scrollTop >= top || isStillAtEnd(top)) return;
      followedBefore ||= follows;
      follows = false;
    };
    const press = () => {
      followedBefore ||= follows;
      opened = opened === 0 ? 20 + random(300) : -opened;
      pressStep(opened);
      follows = opened < 0 && followedBefore && end() - list().scrollTop <= 64;
      if (opened < 0) opened = 0;
      if (follows) followedBefore = false;
    };
    const resizeView = () => {
      const below = end() - list().scrollTop;
      viewHeight = 300 + random(5) * 50;
      resize();
      if (below > 1 && end() - list().scrollTop <= 0) follows = true;
    };
    // Above the view it takes the list along, so that the text on screen stands still.
    const explain = () => {
      if (opened === 0) press();
      const top = list().scrollTop;
      const bottom = 1 + random(random(2) === 0 ? contentsHeight : top + 1);
      explanationTop = bottom - explanationHeight;
      const growsBy = 2 + random(200);
      const isAbove = bottom <= top;
      opened += growsBy;
      explanationGrows(growsBy, () => rerender(view({ ...shown, runs, explanation: CAME })));
      const place = isAbove ? top + growsBy : top;
      expect(list().scrollTop, 'explanation, at once').toBe(place);
      fireEvent.scroll(list());
      resize();
      expect(list().scrollTop, 'explanation').toBe(follows ? Math.max(end(), 0) : place);
    };
    // While a reply runs, a list that followed does so again once the owner is back.
    const goesUpAndBack = () => {
      const top = list().scrollTop;
      const wasFollowing = follows;
      scroll(top - 2 - random(60));
      scroll(top);
      follows ||= wasFollowing && runs;
    };
    const events: [string, () => void][] = [
      ['up', () => scroll(list().scrollTop - 2 - random(300))],
      ['down', () => scroll(list().scrollTop + 2 + random(300))],
      ['to the end', () => scroll(end())],
      ['a little up and back', goesUpAndBack],
      ['press', press],
      ['grow', () => changeHeight(random(300))],
      ['fold', () => changeHeight(-2 * random(Math.min(65, contentsHeight - opened - 150)))],
      ['the start or end of a reply', startOrEnd],
      ['page scroll', () => pageScrolls(random(600) - 300)],
      ['resize', resizeView],
      ['explanation', explain],
    ];
    const played: string[] = [];
    for (let step = 0; step < 25; step += 1) {
      const [name, play] = events[random(events.length)] as (typeof events)[number];
      play();
      played.push(name);
      // New text shows whether the list follows. No fold is of its height, which would look like none.
      const top = list().scrollTop;
      const endBefore = end();
      changeHeight(31);
      // In the room that is kept it moves nothing.
      const expected = follows && end() !== endBefore ? Math.max(end(), 0) : top;
      expect(list().scrollTop, played.join(', ')).toBe(expected);
    }
    unmount();
  }
  // It draws the list thousands of times, which takes several seconds on a busy machine.
}, 20_000);

test.each<[string, () => void]>([
  ['the change of size', () => {}],
  ['the scroll event', () => fireEvent.scroll(list())],
])('contents that shrink do not make a list follow that was scrolled up, %s first', (_, tell) => {
  openAtEnd();
  textArrives();
  ownerScrollsTo(end() - 80);
  contentsHeight -= 88;
  tell();
  resize();
  const top = list().scrollTop;
  expect(top).toBe(end());
  textArrives(400);
  expect(list().scrollTop).toBe(top);
  expect(latestShows()).toBe(true);

  // The owner's own scroll to the end does.
  ownerScrollsTo(end());
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('a scroll of the page to the end does not make a list follow', () => {
  openAtEnd({ hasStep: true });
  pressStep(200);
  let below = 10;
  HTMLElement.prototype.scrollIntoView = () => {
    list().scrollTop = end() - below;
  };
  act(() => bringIntoView(list()));
  fireEvent.scroll(list());
  const top = list().scrollTop;
  textArrives();
  expect(list().scrollTop).toBe(top);
  // Closed again at its end, it follows as before, also when the page led it a little up.
  pressStep(-200);
  textArrives(100);
  expect(list().scrollTop).toBe(end());
  below = 30;
  act(() => bringIntoView(list()));
  pressStep(20);
  pressStep(-20);
  textArrives();
  expect(list().scrollTop).toBe(end());
});

describe('the room that a running reply keeps', () => {
  function keptHeight() {
    return (list().firstElementChild as HTMLElement).style.minHeight;
  }

  test('is as high as the contents were at the end, and stays until the owner scrolls or sends', () => {
    const { rerender } = openAtEnd({ runs: true });
    textArrives();
    expect(keptHeight()).toBe('1100px');
    // Three lines became one, and the contents stay as high as they were.
    lastMessageBottom = 976 + 100 - 88;
    rerender(view({ runs: true }));
    expect(keptHeight()).toBe('1100px');
    rerender(view({ runs: false }));
    expect(keptHeight()).toBe('1100px');
    // It goes only as far as it is out of view, so the text on screen does not drop.
    ownerScrollsTo(end() - 30);
    expect(list().scrollTop).toBe(670);
    expect(keptHeight()).toBe('1070px');
    // Nor does a reply that does not run keep any.
    lastMessageBottom = 976;
    rerender(view({ sentCount: 1 }));
    expect(keptHeight()).toBe('');
    lastMessageBottom += 100;
    textArrives();
    expect(keptHeight()).toBe('');
  });

  test('moves nothing when something is opened after the reply has ended', () => {
    const { rerender } = openAtEnd({ runs: true, hasStep: true });
    resize();
    contentsHeight -= 88;
    lastMessageBottom -= 88;
    rerender(view({ hasStep: true }));
    for (const growsBy of [20, -20]) {
      pressStep(growsBy);
      expect(list().scrollTop).toBe(600);
    }
  });

  test('stays while the owner scrolls a little up and back, and the list then follows', () => {
    const { rerender } = openAtEnd({ runs: true });
    resize();
    contentsHeight -= 88;
    lastMessageBottom -= 88;
    rerender(view({ runs: true }));
    ownerScrollsTo(560);
    expect(keptHeight()).toBe('1000px');
    ownerScrollsTo(600);
    textArrives(300);
    expect(list().scrollTop).toBe(812);
    expect(end()).toBe(812);
  });

  test('that is too high goes before a closed part decides whether the list follows', () => {
    openAtEnd({ runs: true, hasStep: true });
    pressStep(300);
    ownerScrollsTo(end());
    resize();
    expect(keptHeight()).toBe('1300px');
    // The page scrolled, not the owner.
    list().scrollTop -= 100;
    act(() => void document.dispatchEvent(new Event(BROUGHT_INTO_VIEW)));
    pressStep(-300);
    expect(keptHeight()).toBe('1000px');
    textArrives();
    expect(list().scrollTop).toBe(end());
  });

  test('goes when the list gets another width', () => {
    const { rerender } = openAtEnd({ runs: true });
    resize();
    rerender(view({}));
    expect(keptHeight()).toBe('1000px');
    viewWidth = 700;
    contentsHeight -= 150;
    lastMessageBottom -= 150;
    resize();
    expect(keptHeight()).toBe('');
    expect(list().scrollTop).toBe(end());
  });

  test('does not grow with a scroll in what the owner opened', () => {
    const { rerender } = openAtEnd({ runs: true, hasStep: true });
    resize();
    rerender(view({ hasStep: true }));
    pressStep(500);
    ownerScrollsTo(800);
    pressStep(-500);
    expect(keptHeight()).toBe('1000px');
  });

  test('does not grow with what the owner opens', () => {
    openAtEnd({ runs: true, hasStep: true });
    resize();
    fireEvent.click(screen.getByRole('button', { name: 'Read a file' }));
    lastMessageBottom += 200;
    textArrives(200);
    expect(keptHeight()).toBe('1000px');
  });

  test('is never more than half a view, nor there in a chat shorter than the view', () => {
    const { rerender } = openAtEnd({ runs: true });
    resize();
    lastMessageBottom = 1000 - 200;
    rerender(view({ runs: true }));
    expect(keptHeight()).toBe('1000px');
    lastMessageBottom -= 1;
    rerender(view({ runs: true }));
    expect(keptHeight()).toBe('');

    lastMessageBottom = 976;
    viewHeight = 1000;
    resize();
    expect(keptHeight()).toBe('');
  });
});

test('any other press leaves the list following', () => {
  openAtEnd({ canDecide: true });
  // Such as the button of a menu.
  const elsewhere = document.createElement('button');
  elsewhere.setAttribute('aria-expanded', 'false');
  document.body.append(elsewhere);
  fireEvent.click(elsewhere);
  elsewhere.remove();
  fireEvent.click(screen.getByText('Deny'));
  fireEvent.click(screen.getByText('Leeks like a deep soil.'));
  textArrives();
  expect(list().scrollTop).toBe(end());
});

function showWaiting() {
  return screen.getByRole('button', { name: 'Show waiting command' });
}

function wait(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

/** The room at the end of the contents, in the style that keeps it. */
function keptHeight() {
  return (list().firstElementChild as HTMLElement).style.minHeight;
}

/** The strip takes its height from the view in the drawing it comes with, and gives it back. */
function stripComes(rerender: (view: ReactNode) => void, shown: Shown = {}) {
  viewHeight -= STRIP_HEIGHT;
  rerender(view({ waiting: { '5': 900 }, ...shown }));
}

function stripGoes(rerender: (view: ReactNode) => void, shown: Shown = {}) {
  viewHeight += STRIP_HEIGHT;
  rerender(view(shown));
}

describe('the strip comes and goes', () => {
  test.each<[string, () => void, number, number, number]>([
    ['a list that follows keeps its end', () => {}, 660, 660, 600],
    ['a list that is held keeps its place', () => finger.down(), 600, 600, 600],
    ['a list scrolled up keeps its place', () => ownerScrollsTo(300), 300, 300, 300],
    ['a list near its end keeps its place', () => ownerScrollsTo(570), 570, 630, 630],
  ])('%s', (_, act, withStrip, scrolledTo, without) => {
    const { rerender } = openAtEnd();
    act();
    stripComes(rerender);
    // At once, before anything is painted, but for the list that follows.
    if (withStrip <= 600) expect(list().scrollTop).toBe(withStrip);
    resize();
    expect(list().scrollTop).toBe(withStrip);
    if (scrolledTo !== withStrip) {
      ownerScrollsTo(end());
      ownerScrollsTo(scrolledTo);
    }
    stripGoes(rerender);
    expect(list().scrollTop).toBe(without);
    fireEvent.scroll(list());
    resize();
    expect(list().scrollTop).toBe(without);
  });

  test('a list that follows keeps no room and goes on following', () => {
    const { rerender } = openAtEnd({ waiting: { '5': 900 } });
    stripGoes(rerender);
    resize();
    expect(keptHeight()).toBe('');
    textArrives();
    expect(list().scrollTop).toBe(end());
  });

  /** With the strip there, the list was scrolled up until so many pixels lay below the view. */
  function openAbove(pixels: number, shown: Shown = {}) {
    viewHeight -= STRIP_HEIGHT;
    const waits = { waiting: { '5': 900 }, ...shown };
    const { rerender } = openAtEnd(waits);
    ownerScrollsTo(end() - pixels);
    return rerender;
  }

  test.each([2, 30, 59, 60, 61])('with %d px below, the list does not begin to follow', (below) => {
    const rerender = openAbove(below);
    const top = list().scrollTop;
    stripGoes(rerender);
    fireEvent.scroll(list());
    resize();
    expect(list().scrollTop).toBe(top);
    // A drawing for something else, and new text, at first in the room that is kept.
    rerender(view({}));
    textArrives(20);
    textArrives(400);
    expect(list().scrollTop).toBe(top);
    expect(latestShows()).toBe(true);
  });

  test('a scroll of the owner whose event has not arrived is kept', () => {
    const rerender = openAbove(30);
    list().scrollTop = 400;
    stripGoes(rerender);
    fireEvent.scroll(list());
    resize();
    expect(list().scrollTop).toBe(400);
  });

  /** Such as a message box that gets higher and lower again, or a keyboard. */
  function viewShrinksAndGrowsBack(pixels: number) {
    viewHeight -= pixels;
    resize();
    viewHeight += pixels;
    fireEvent.scroll(list());
    resize();
  }

  test.each([
    ['the message box', 72],
    ['a keyboard', 344],
  ])('%s that goes again does not make the list follow', (_, pixels) => {
    viewHeight = 700;
    contentsHeight = 2000;
    lastMessageBottom = 1976;
    const rerender = openAbove(30);
    // The card gets lower as it is decided, so 240 px of room are kept.
    contentsHeight -= 150;
    lastMessageBottom -= 150;
    stripGoes(rerender);
    resize();
    const top = list().scrollTop;
    viewShrinksAndGrowsBack(pixels);
    expect(list().scrollTop).toBe(top);
    textArrives(400);
    expect(list().scrollTop).toBe(top);

    // The owner's own scroll ends that: a view that grows down to the end leads there again.
    ownerScrollsTo(top - 10);
    viewHeight = contentsHeight - (top - 10);
    resize();
    textArrives();
    expect(list().scrollTop).toBe(end());
  });

  test('a drawing that comes before the browser tells of the grown view keeps the place', () => {
    viewHeight = 700;
    contentsHeight = 2000;
    lastMessageBottom = 1976;
    const rerender = openAbove(30);
    contentsHeight -= 150;
    lastMessageBottom -= 150;
    stripGoes(rerender);
    resize();
    viewHeight = 300;
    resize();
    // Such as the message box that gets lower with its text.
    viewHeight = 700;
    rerender(view({}));
    expect(list().scrollTop).toBe(1330);
  });

  test('a place between two pixels does not make the list follow', () => {
    const rerender = openAbove(29.6);
    stripGoes(rerender);
    // The browser tells heights in whole pixels, so the end lies above the place.
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() =>
      Math.max(Math.floor(shownHeight()), viewHeight),
    );
    resize();
    viewShrinksAndGrowsBack(72);
    const top = list().scrollTop;
    textArrives(400);
    expect(list().scrollTop).toBe(top);
  });

  test("the owner's next scroll gives the room back", () => {
    const rerender = openAbove(30);
    stripGoes(rerender);
    resize();
    expect(keptHeight()).toBe('1030px');
    ownerScrollsTo(620);
    expect(keptHeight()).toBe('1020px');
    ownerScrollsTo(500);
    expect(end()).toBe(600);
    expect(list().scrollTop).toBe(500);
  });

  test('a list held at its end keeps its place too, and follows once it is let go', () => {
    viewHeight -= STRIP_HEIGHT;
    const { rerender } = openAtEnd({ waiting: { '5': 900 } });
    finger.down();
    stripGoes(rerender);
    resize();
    expect(list().scrollTop).toBe(660);
    finger.up();
    resize();
    expect(list().scrollTop).toBe(660);
    textArrives(200);
    expect(list().scrollTop).toBe(end());
  });

  test('a card that gets lower when it is decided is made up for too', () => {
    const rerender = openAbove(30);
    contentsHeight -= 100;
    lastMessageBottom -= 100;
    stripGoes(rerender);
    resize();
    expect(list().scrollTop).toBe(630);
  });

  test('the room is at most half a view', () => {
    const rerender = openAbove(30);
    contentsHeight -= 300;
    lastMessageBottom -= 300;
    stripGoes(rerender);
    resize();
    expect(keptHeight()).toBe(`${lastMessageBottom + 200}px`);
    expect(list().scrollTop).toBe(end());
    textArrives(400);
    expect(list().scrollTop).toBe(lastMessageBottom + 200 - 400);
  });

  test('room that was there before the strip came moves nothing', () => {
    const shown = { runs: true };
    const { rerender } = openAtEnd(shown);
    resize();
    contentsHeight -= 180;
    lastMessageBottom = 1000 - 190;
    rerender(view(shown));
    ownerScrollsTo(590);
    expect(keptHeight()).toBe('1000px');
    stripComes(rerender, shown);
    resize();
    expect(list().scrollTop).toBe(590);
    // As much as half of the lower view allows, for the way back to the end.
    expect(keptHeight()).toBe('980px');
    stripGoes(rerender, shown);
    resize();
    expect(list().scrollTop).toBe(590);
  });

  test('a send at that moment goes to the end, without the room', () => {
    const rerender = openAbove(30);
    stripGoes(rerender, { sentCount: 1 });
    expect(keptHeight()).toBe('');
    drawFrames();
    expect(list().scrollTop).toBe(end());
  });

  test('another chat takes over no room', () => {
    const rerender = openAbove(30);
    stripGoes(rerender, { chatKey: '2', sentTops: [100, 300] });
    resize();
    expect(list().scrollTop).toBe(300);
    expect(keptHeight()).toBe('');
  });
});

test('a chat opens at the last sent message with the strip', () => {
  viewHeight -= STRIP_HEIGHT;
  render(view({ sentTops: [100, 620], waiting: { '5': 900 } }));
  // Less than 340 px follow it, and a view without the strip would stop at 600.
  expect(list().scrollTop).toBe(620);
  resize();
  expect(list().scrollTop).toBe(620);
});

test('Go to latest is the same element in the strip and floating', () => {
  const { rerender } = render(view({}));
  const button = latest();
  button.focus();
  stripComes(rerender);
  expect(latest()).toBe(button);
  expect(button.closest('.message-list-area')).not.toBeNull();
  expect(button.closest('.waiting-strip')?.getAttribute('data-shown')).toBe('true');
  expect(document.activeElement).toBe(button);
  expect(showWaiting().compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  stripGoes(rerender);
  expect(latest()).toBe(button);
  expect(button.closest('.waiting-strip')?.getAttribute('data-shown')).toBe('false');
  expect(document.activeElement).toBe(button);
  expect(screen.queryByRole('button', { name: 'Show waiting command' })).toBeNull();
});

/** The browser would draw a ring on the button, or not. */
function givesRing(button: HTMLElement, hasRing: boolean) {
  const matches = button.matches.bind(button);
  vi.spyOn(button, 'matches').mockImplementation((selector: string) =>
    selector === ':focus-visible' ? hasRing : matches(selector),
  );
}

test.each([true, false])('the focus of Go to latest that hides goes to the list: %s', (hasRing) => {
  render(view({}));
  latest().focus();
  givesRing(latest(), hasRing);
  const focus = vi.spyOn(list(), 'focus');
  ownerScrollsTo(end());
  expect(latestShows()).toBe(false);
  expect(document.activeElement).toBe(list());
  expect(focus.mock.calls).toEqual([[{ focusVisible: hasRing }]]);
});

test.each([true, false])('the focus goes to the list when the strip goes: %s', (hasRing) => {
  const { rerender } = render(view({ waiting: { '5': 900 } }));
  showWaiting().focus();
  givesRing(showWaiting(), hasRing);
  const focus = vi.spyOn(list(), 'focus');
  rerender(view({}));
  expect(document.activeElement).toBe(list());
  expect(focus.mock.calls).toEqual([[{ focusVisible: hasRing }]]);
});

test('a strip that goes leaves a focus elsewhere where it is', () => {
  const { rerender } = render(view({ canOpen: true, waiting: { '5': 900 } }));
  showWaiting().focus();
  const elsewhere = screen.getByRole('button', { name: 'Explanation' });
  elsewhere.focus();
  rerender(view({ canOpen: true }));
  expect(document.activeElement).toBe(elsewhere);
});

function focusedCommand() {
  return (document.activeElement as HTMLElement).dataset.commandId;
}

function pressShowWaiting() {
  fireEvent.click(showWaiting());
  fireEvent.scroll(list());
  return [focusedCommand(), list().scrollTop];
}

test('Show waiting command goes to the next card and round to the first', () => {
  contentsHeight = 3000;
  const { rerender } = render(view({ waiting: { first: 1000, second: 1500, last: 2900 } }));
  wait(400);
  const focus = vi.spyOn(HTMLElement.prototype, 'focus');
  // The top of the frame stands 16 px under that of the list.
  expect(pressShowWaiting()).toEqual(['first', 984]);
  expect(focus.mock.calls).toEqual([[{ preventScroll: true, focusVisible: true }]]);
  // Where the owner scrolled in between changes nothing.
  ownerScrollsTo(100);
  expect(pressShowWaiting()).toEqual(['second', 1484]);
  // As near as the end allows.
  expect(pressShowWaiting()).toEqual(['last', 2600]);
  expect(pressShowWaiting()).toEqual(['first', 984]);
  // One that comes meanwhile stands in the order of the chat.
  rerender(view({ waiting: { first: 1000, new: 1200, second: 1500, last: 2900 } }));
  expect(pressShowWaiting()).toEqual(['new', 1184]);
  // From the place of one that was decided it goes on, not back to one that was skipped.
  rerender(view({ waiting: { first: 1000, second: 1500, last: 2900 } }));
  expect(pressShowWaiting()).toEqual(['second', 1484]);
  rerender(view({ waiting: { first: 1000, last: 2900 } }));
  expect(pressShowWaiting()).toEqual(['last', 2600]);
  // After the last one the first comes again, also when the last was decided.
  rerender(view({ waiting: { first: 1000 } }));
  expect(pressShowWaiting()).toEqual(['first', 984]);
});

test('the list no longer follows after Show waiting command', () => {
  openAtEnd({ waiting: { '5': 976 }, runs: true });
  wait(400);
  expect(pressShowWaiting()).toEqual(['5', 600]);
  resize();
  textArrives();
  textArrives();
  expect(list().scrollTop).toBe(600);
  expect(latestShows()).toBe(true);
  // At its end again it does.
  ownerScrollsTo(end());
  textArrives();
  expect(list().scrollTop).toBe(end());
});

test('the list no longer follows after Show waiting command: nor once an opened part is closed', () => {
  const shown = { waiting: { '5': 586 }, hasStep: true };
  openAtEnd(shown);
  pressStep(200);
  wait(400);
  expect(pressShowWaiting()).toEqual(['5', 570]);
  pressStep(-200);
  textArrives();
  expect(list().scrollTop).toBe(570);
});

test('a view that grows after Show waiting command leaves the card where it is', () => {
  viewHeight = 356;
  render(view({ waiting: { '5': 502 } }));
  wait(400);
  expect(pressShowWaiting()).toEqual(['5', 486]);
  expect(end() - list().scrollTop).toBe(158);
  viewHeight += 344;
  resize();
  expect(list().scrollTop).toBe(486);
  textArrives(400);
  expect(list().scrollTop).toBe(486);
});

test('a view that grew while the page was hidden leaves the card where it is', () => {
  viewHeight = 356;
  render(view({ waiting: { '5': 502 } }));
  wait(400);
  pressShowWaiting();
  viewHeight += 344;
  fireEvent(document, new Event('visibilitychange'));
  resize();
  textArrives(400);
  expect(list().scrollTop).toBe(486);
});

test('a scroll of the page does not end that: the list still does not begin to follow', () => {
  viewHeight = 356;
  render(view({ waiting: { '5': 502 } }));
  wait(400);
  pressShowWaiting();
  HTMLElement.prototype.scrollIntoView = () => {
    list().scrollTop = 476;
  };
  act(() => bringIntoView(list()));
  fireEvent.scroll(list());
  viewHeight += 344;
  resize();
  textArrives(400);
  expect(list().scrollTop).toBe(476);
});

test('contents that get lower under a card that was shown do not make the list follow', () => {
  viewHeight = 356;
  render(view({ waiting: { '5': 502 } }));
  wait(400);
  pressShowWaiting();
  // The browser moves the list up to its new end.
  contentsHeight -= 200;
  lastMessageBottom -= 200;
  resize();
  const top = list().scrollTop;
  expect(top).toBe(end());
  viewHeight += 100;
  resize();
  textArrives(400);
  expect(list().scrollTop).toBe(top);
});

test('once the owner was at the end again, a view goes by its old rules', () => {
  const shown = { waiting: { '5': 502 }, hasStep: true };
  openAtEnd(shown);
  wait(400);
  pressShowWaiting();
  ownerScrollsTo(end());
  pressStep(200);
  viewHeight += 300;
  resize();
  textArrives(400);
  expect(list().scrollTop).toBe(end());
});

test('a chat opened with the strip begins to follow in a view that grows down to its end', () => {
  render(view({ waiting: { '5': 900 } }));
  viewHeight = 600;
  resize();
  textArrives(300);
  expect(list().scrollTop).toBe(end());
});

// With a text of 16 px, 12rem are 192 px. Here the list is as high as the area it stands in.
describe('a list in a low area', () => {
  const waits: Shown = { waiting: { '5': 900 } };
  const strip = () => document.querySelector('.waiting-strip[data-shown="true"]');

  beforeEach(() => {
    document.documentElement.style.fontSize = '16px';
  });
  afterEach(() => {
    document.documentElement.style.fontSize = '';
  });

  test.each([
    [191, '16px', false],
    [192, '16px', true],
    [383, '32px', false],
    [384, '32px', true],
  ])('%d px high with text of %s: strip %s', (height, fontSize, hasStrip) => {
    document.documentElement.style.fontSize = fontSize;
    viewHeight = height;
    render(view(waits));
    expect(strip() !== null).toBe(hasStrip);
    // The chat is opened once, with or without it.
    expect(list().scrollTop).toBe(500);
    ownerScrollsTo(200);
    ownerScrollsTo(end());
    resize();
    expect(strip() !== null).toBe(hasStrip);
  });

  test('a chat opens there without having been measured with a strip', () => {
    areaHeight = 191;
    render(view({ ...waits, sentTops: [100, 750] }));
    expect(list().scrollTop).toBe(750);
    // 59 px lie below, so it follows. Under a strip 119 px would.
    textArrives();
    expect(list().scrollTop).toBe(end());
  });

  test('the strip goes with the height and comes back with it, and the text keeps its place', () => {
    openAtEnd(waits);
    wait(400);
    ownerScrollsTo(570);
    showWaiting().focus();
    viewHeight = 150;
    tellOfSize();
    expect(strip()).toBeNull();
    expect(document.activeElement).toBe(list());
    expect(list().scrollTop).toBe(570);
    viewHeight = 400;
    tellOfSize();
    expect(strip()).not.toBeNull();
    expect(list().scrollTop).toBe(570);
    fireEvent.click(showWaiting());
    expect(focusedCommand()).toBeUndefined();
    textArrives(400);
    expect(list().scrollTop).toBe(570);
  });

  test.each([
    ['without a waiting command, drawn first', {}, 240, true],
    ['without a waiting command', {}, 240, false],
    ['opened there', waits, 185, false],
  ])('a view that grows down to its end leads there: a chat %s', (_, shown, height, isDrawn) => {
    areaHeight = 100;
    const sentTops = [100, 820];
    const { rerender } = render(view({ ...shown, sentTops }));
    expect(list().scrollTop).toBe(820);
    areaHeight = height;
    if (isDrawn) rerender(view({ ...shown, sentTops }));
    resize();
    textArrives(300);
    expect(list().scrollTop).toBe(end());
  });

  test('another chat that comes with the new height takes over no room', () => {
    areaHeight = 400;
    const { rerender } = openAtEnd(waits);
    ownerScrollsTo(end() - 30);
    areaHeight = 150;
    contentsHeight = 500;
    lastMessageBottom = 476;
    rerender(view({ ...waits, chatKey: '2', sentTops: [100, 300] }));
    expect(keptHeight()).toBe('');
    expect(list().scrollTop).toBe(300);
  });

  const waitsFarAbove: Shown = { waiting: { '5': 100 } };
  const floating = () => screen.queryByRole('button', { name: 'Show waiting command' });

  test('one of the two buttons floats, at the end the way to a command out of sight', () => {
    areaHeight = 150;
    openAtEnd(waitsFarAbove);
    expect([strip(), floating() !== null, latestShows()]).toEqual([null, true, false]);
    expect(list().scrollTop).toBe(850);
    ownerScrollsTo(780);
    expect([floating(), latestShows()]).toEqual([null, true]);
    ownerScrollsTo(end());
    expect([floating() !== null, latestShows()]).toEqual([true, false]);
    // The card ends at 400.
    contentsHeight = 545;
    lastMessageBottom = 521;
    resize();
    expect([list().scrollTop, floating(), latestShows()]).toEqual([395, null, false]);
  });

  test('the empty foot of a card is no card in sight, the last of its buttons is', () => {
    areaHeight = 150;
    // The card ends at 400, its buttons at 348.
    contentsHeight = 498;
    lastMessageBottom = 474;
    openAtEnd({ ...waitsFarAbove, hasRow: true });
    expect([list().scrollTop, floating() !== null]).toEqual([348, true]);
    ownerScrollsTo(347);
    expect(floating()).toBeNull();
  });

  test('the button also floats for a card just below what a list near its end shows', () => {
    areaHeight = 150;
    openAtEnd({ waiting: { '5': 945 } });
    expect(floating()).toBeNull();
    ownerScrollsTo(790);
    expect([floating() !== null, latestShows()]).toEqual([true, false]);
  });

  describe('the room for the floating button', () => {
    beforeEach(() => {
      areaHeight = 150;
      buttonRoom = 80;
      const style = document.createElement('style');
      style.textContent =
        '[data-has-button-room="true"] .message-list-contents { padding-bottom: 80px }';
      document.head.append(style);
      onTestFinished(() => style.remove());
    });

    test('takes nothing from the room that step lines give back', () => {
      openAtEnd({ ...waitsFarAbove, runs: true });
      resize();
      contentsHeight -= 30;
      lastMessageBottom -= 30;
      resize();
      expect(list().scrollTop).toBe(930);
    });

    test('stays while the button comes and goes', () => {
      openAtEnd(waitsFarAbove);
      expect([list().scrollTop, floating() !== null]).toEqual([930, true]);
      ownerScrollsTo(800);
      expect([end(), list().scrollTop, floating()]).toEqual([930, 800, null]);
    });

    test.each([
      ['at its end follows it', 0, 850, 930],
      ['30 px above its end keeps its place', 30, 900, 900],
      ['further up keeps its place', 200, 730, 730],
    ])('goes and comes with the waiting command: a list %s', (_, above, without, again) => {
      const { rerender } = openAtEnd(waitsFarAbove);
      ownerScrollsTo(end() - above);
      rerender(view({}));
      resize();
      expect(list().scrollTop).toBe(without);
      rerender(view({ ...waitsFarAbove, canDecide: true }));
      resize();
      expect(list().scrollTop).toBe(again);
    });
  });

  test('a double tap on the floating button does not lead straight back', () => {
    areaHeight = 150;
    openAtEnd({ ...waitsFarAbove, canDecide: true });
    wait(399);
    fireEvent.click(showWaiting());
    expect(focusedCommand()).toBeUndefined();
    wait(1);
    fireEvent.click(showWaiting());
    // Before the browser tells of the scroll.
    expect([focusedCommand(), floating(), latestShows()]).toEqual(['5', null, true]);
    wait(399);
    fireEvent.click(latest());
    expect(list().scrollTop).toBe(84);
    wait(1);
    fireEvent.click(latest());
    expect([list().scrollTop, floating() !== null, latestShows()]).toEqual([850, true, false]);
    wait(399);
    fireEvent.click(showWaiting());
    expect(list().scrollTop).toBe(850);
  });

  test('the floating button hands its focus to the list, and keeps it in the strip', () => {
    areaHeight = 150;
    openAtEnd(waitsFarAbove);
    showWaiting().focus();
    areaHeight = 400;
    tellOfSize();
    expect(strip()).not.toBeNull();
    expect(document.activeElement).toBe(showWaiting());
    areaHeight = 150;
    tellOfSize();
    expect(document.activeElement).toBe(showWaiting());
    ownerScrollsTo(700);
    expect(document.activeElement).toBe(list());
  });

  // The browser tells of the new height, or the chat is drawn first, as with text in the message box.
  describe.each(['the browser tells', 'the chat is drawn'])('and %s first', (first) => {
    // Its card has decision buttons, so the list goes to its end at once.
    const waitsWithButtons = { ...waits, canDecide: true };
    function setAreaHeight(height: number, rerender: (view: ReactNode) => void) {
      areaHeight = height;
      // The browser has laid the page out by then, and moves a list up that would pass its end.
      expect(list().scrollTop).toBeLessThanOrEqual(end());
      if (first === 'the chat is drawn') rerender(view(waitsWithButtons));
      tellOfSize();
      fireEvent.scroll(list());
      expect(strip() !== null).toBe(height >= 192);
    }

    test('a list that follows keeps its end', () => {
      areaHeight = 400;
      const { rerender } = openAtEnd(waitsWithButtons);
      for (const height of [150, 400, 191, 192, 180, 240]) {
        setAreaHeight(height, rerender);
        expect(list().scrollTop).toBe(end());
      }
      textArrives();
      expect(list().scrollTop).toBe(end());
    });

    test.each([
      ['opened with the strip', 400],
      ['opened without it', 150],
    ])('a list 30 px above its end keeps its place: %s', (_, height) => {
      areaHeight = height;
      const { rerender } = openAtEnd(waitsWithButtons);
      ownerScrollsTo(end() - 30);
      const top = list().scrollTop;
      for (const next of [150, 260, 191, 192]) {
        setAreaHeight(next, rerender);
        expect(list().scrollTop).toBe(top);
      }
      textArrives(400);
      expect(list().scrollTop).toBe(top);
    });
  });
});

test('Show waiting command ends a glide, and scrolls at once', () => {
  const { rerender } = openAtEnd();
  textComes(300);
  drawFrame();
  rerender(view({ waiting: { '5': 500 } }));
  wait(400);
  textComes(300);
  expect(pressShowWaiting()).toEqual(['5', 484]);
  drawFrames();
  expect(list().scrollTop).toBe(484);
});

test('a card already in place only gets the focus', () => {
  render(view({ waiting: { '5': 516 } }));
  wait(400);
  const scrolled = vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set');
  fireEvent.click(showWaiting());
  expect(focusedCommand()).toBe('5');
  expect(scrolled).not.toHaveBeenCalled();
});

test('the strip takes no press just after it came', () => {
  isMotionReduced = true;
  const { rerender } = render(view({}));
  wait(5000);
  stripComes(rerender);
  wait(399);
  fireEvent.click(latest());
  fireEvent.click(showWaiting());
  // Drawing it again is no coming.
  rerender(view({ waiting: { '5': 900 } }));
  expect(list().scrollTop).toBe(500);
  expect(focusedCommand()).toBeUndefined();
  wait(1);
  fireEvent.click(latest());
  expect(list().scrollTop).toBe(end());
});

const OPENS_STEP = 'Always allow this command';
const scrollIntoView = vi.fn();

/** The list at its end with a waiting command in it that can be always allowed. */
function openWithCommand() {
  // In view, so that a key counts on them.
  buttonsTop = 950;
  scrollIntoView.mockReset();
  // The browser goes just as far as the step needs, which ends 40 px above the end of the contents.
  scrollIntoView.mockImplementation(function (this: HTMLElement) {
    if (this.matches('.always-allow-step')) list().scrollTop = end() - 40;
  });
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  const opened = openAtEnd({ card: {} });
  fireEvent.click(screen.getByText('Show the whole command'));
  // So the list follows again.
  ownerScrollsTo(end() - 100);
  ownerScrollsTo(end());
  resize();
  expect(list().scrollTop).toBe(end());
  return opened;
}

function openStep() {
  fireEvent.click(screen.getByRole('button', { name: OPENS_STEP }));
}

function cancel() {
  return screen.getByRole('button', { name: 'Cancel' });
}

test('an opened step stays where it was', () => {
  openWithCommand();
  const top = list().scrollTop;
  openStep();
  // Only so far that the whole step is in view, in the same task.
  expect(list().scrollTop).toBe(top + STEP_GROWS_BY - 40);
  const calls = scrollIntoView.mock.contexts.length;
  expect(scrollIntoView.mock.contexts[0]).toBe(document.querySelector('.always-allow-step'));
  resize();
  textArrives();
  expect(list().scrollTop).toBe(top + STEP_GROWS_BY - 40);
  expect(scrollIntoView).toHaveBeenCalledTimes(calls);
  expect(latestShows()).toBe(true);
});

const pending: Shown = { card: { decisions: { '5': 'always-allow' } } };
const refused: Shown = { card: { notice: 'Not allowed. The credit is used up.' } };
const waysToClose: [string, (rerender: (view: ReactNode) => void) => void][] = [
  ['Cancel with the mouse', () => fireEvent.click(cancel())],
  ['Cancel with Enter', () => fireEvent.keyDown(cancel(), { key: 'Enter' })],
  ['Escape', () => fireEvent.keyDown(cancel(), { key: 'Escape' })],
  [
    'a refusal',
    (rerender) => {
      rerender(view(pending));
      rerender(view(refused));
    },
  ],
  ['a decision elsewhere', (rerender) => rerender(view({ card: { status: 'denied' } }))],
];

test.each(waysToClose)('following goes on after the step closed: %s', (_, close) => {
  const { rerender } = openWithCommand();
  openStep();
  resize();
  wait(800);
  close(rerender);
  expect(document.querySelector('.always-allow-step')).toBeNull();
  resize();
  textArrives();
  expect(list().scrollTop).toBe(end());
  expect(latestShows()).toBe(false);
});

test.each(waysToClose)('a list that did not follow does not begin to: %s', (_, close) => {
  const { rerender } = openWithCommand();
  ownerScrollsTo(end() - 30);
  openStep();
  resize();
  wait(800);
  close(rerender);
  resize();
  const top = list().scrollTop;
  textArrives();
  expect(list().scrollTop).toBe(top);
});

test('an owner who scrolled up from the open step is left there', () => {
  openWithCommand();
  openStep();
  resize();
  ownerScrollsTo(end() - 200);
  fireEvent.keyDown(cancel(), { key: 'Escape' });
  resize();
  const top = list().scrollTop;
  textArrives();
  expect(list().scrollTop).toBe(top);
});

test('an uncounted tap on Cancel does not start following', () => {
  openWithCommand();
  openStep();
  tellOfSize();
  fireEvent.click(cancel(), { detail: 1 });
  const top = list().scrollTop;
  textArrives();
  expect(cancel()).toBeDefined();
  expect(list().scrollTop).toBe(top);
});

test('a decided command whose reply comes with it is followed as after Allow', () => {
  const { rerender } = openWithCommand();
  openStep();
  resize();
  rerender(view(pending));
  contentsHeight += 200;
  lastMessageBottom += 200;
  rerender(view({ card: { status: 'used' } }));
  resize();
  expect(list().scrollTop).toBe(end());
});

test('a step that goes with the strip leaves the text where it is read', () => {
  const { rerender } = openWithCommand();
  viewHeight -= STRIP_HEIGHT;
  const waiting = { '5': 900 };
  rerender(view({ card: {}, waiting }));
  openStep();
  tellOfSize();
  ownerScrollsTo(end() - 100);
  const top = list().scrollTop;
  viewHeight += STRIP_HEIGHT;
  rerender(view({ card: { status: 'denied' } }));
  tellOfSize();
  expect(list().scrollTop).toBe(top);
});

describe('a point list under the last message', () => {
  type Drawn = {
    // Where the last message and the list start in the contents.
    messageAt?: number;
    listAt?: number;
    listHigh?: number;
    // Without it only Gengar has written, as at the start of a meeting.
    hasSent?: boolean;
    listStands?: 'above' | 'under';
    // It belongs under the reply already.
    isWaiting?: boolean;
    points?: MeetingPoint[];
    // A failure stands in its place.
    hasFailed?: boolean;
    isNew?: boolean;
    sentCount?: number;
    // Where its points start.
    rowsAt?: number[];
    buttonHigh?: number;
    afterPress?: object | string;
    // Where the sentence stands that tells why nothing was saved.
    reasonAt?: number;
    // It was saved, and its line stands there.
    lineAt?: number;
    // How high the contents are once it is drawn. Set before, the list would move too early.
    heightNow?: number;
    hasSkip?: boolean;
  };

  function drawn({ messageAt = 900, listAt = 1000, listHigh = 24, ...rest }: Drawn) {
    const {
      listStands,
      isWaiting = false,
      points = [],
      isNew = true,
      sentCount = 0,
      hasSent = true,
    } = rest;
    const pointList = listStands && (
      <section key="list" className="point-list" data-at={listAt} data-high={listHigh}>
        <h2 data-at={listAt}>What Gengar understood</h2>
        <button type="button">Kept</button>
        <ul>
          {rest.rowsAt?.map((at, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: each stays the same point
            <li key={index} data-at={at} data-high={48} />
          ))}
        </ul>
        {rest.reasonAt !== undefined && (
          <div className="point-list-reason">
            <p data-not-saved="true" data-at={rest.reasonAt} />
          </div>
        )}
        {rest.buttonHigh && (
          <button
            type="button"
            className="point-list-button"
            data-at={listAt + listHigh - rest.buttonHigh}
            data-high={rest.buttonHigh}
          />
        )}
      </section>
    );
    const line = rest.lineAt !== undefined && (
      <p key="line" className="point-list-saved" data-at={rest.lineAt} />
    );
    return (
      <StrictMode>
        <MessageList
          chatKey="1"
          sentCount={sentCount}
          waitingCommandIds={[]}
          linesChangedAt={linesChangedAt}
          latestGoneAt={latestGoneAt}
          pointList={
            listStands && {
              key: listStands,
              points: rest.hasFailed || line ? undefined : points,
              isNew,
              isWaiting,
              afterPress: rest.afterPress,
            }
          }
          onPointListMove={onPointListMove}
        >
          {hasSent && <article key="sent" data-role="user" data-top="500" />}
          {listStands === 'above' && (line || pointList)}
          <div
            key="reply"
            className="messages-message"
            ref={() => {
              contentsHeight = rest.heightNow ?? contentsHeight;
            }}
          >
            <p data-at={messageAt} data-high={500} />
          </div>
          {listStands === 'under' && (line || pointList)}
          {rest.hasSkip && <div key="skip" className="skip-question" />}
        </MessageList>
      </StrictMode>
    );
  }

  const onPointListMove = vi.fn();

  beforeEach(() => {
    onPointListMove.mockReset();
  });

  function openedAt(top: number, first: Drawn = {}) {
    const rendered = render(drawn(first));
    ownerScrollsTo(top);
    return rendered;
  }

  /** A list of this height comes under the message, whose reply has just ended. */
  function listComes(rerender: (list: ReactNode) => void, height = 600, changes: Drawn = {}) {
    contentsHeight += height;
    rerender(drawn({ listStands: 'under', ...changes }));
  }

  test('comes to half the height of a view that was at its end, and stays there', () => {
    const { rerender } = openedAt(600);
    listComes(rerender);
    expect(list().scrollTop).toBe(600);
    const places = drawFrames();
    expect(places.length).toBeGreaterThan(5);
    expect(list().scrollTop).toBe(800);
    expect(latestShows()).toBe(true);
    act(() => vi.advanceTimersByTime(1001));
    textArrives();
    expect(list().scrollTop).toBe(800);
    fireEvent.click(latest());
    drawFrames();
    expect(list().scrollTop).toBe(end());
  });

  test('goes no further than the end of the chat, and the view no longer follows', () => {
    const { rerender } = openedAt(600);
    listComes(rerender, 150);
    drawFrames();
    expect(list().scrollTop).toBe(750);
    act(() => vi.advanceTimersByTime(1001));
    textArrives();
    expect(list().scrollTop).toBe(750);
  });

  test('stays at half the height while the last words of the reply come', () => {
    const { rerender } = openedAt(600);
    listComes(rerender);
    drawFrames();
    contentsHeight += 48;
    rerender(drawn({ listStands: 'under', listAt: 1048 }));
    resize();
    expect(list().scrollTop).toBe(848);
  });

  test('a view that was scrolled away does not move', () => {
    const { rerender } = openedAt(300);
    listComes(rerender);
    resize();
    expect(list().scrollTop).toBe(300);
  });

  test('a chat just opened does not move, also at its end', () => {
    const { rerender } = openedAt(600);
    listComes(rerender, 600, { isNew: false });
    resize();
    expect(list().scrollTop).toBe(600);
    expect(latestShows()).toBe(true);
  });

  test('a chat just opened does not move either when the list takes the place of a failure', () => {
    const { rerender } = openedAt(600, { listStands: 'under', isNew: false, hasFailed: true });
    listComes(rerender, 600, { isNew: false });
    resize();
    expect(list().scrollTop).toBe(600);
  });

  test('nothing glides with reduced motion', () => {
    isMotionReduced = true;
    const { rerender } = openedAt(600);
    listComes(rerender);
    expect(list().scrollTop).toBe(800);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('the owner ends the glide, and the last words then move nothing', () => {
    const { rerender } = openedAt(600);
    listComes(rerender);
    drawFrame();
    const place = list().scrollTop - 50;
    ownerScrollsTo(place);
    textArrives();
    expect(list().scrollTop).toBe(place);
  });

  test('comes without a move while a finger is on the messages', () => {
    const { rerender } = openedAt(600);
    fireEvent.pointerDown(list(), { pointerId: 1, pointerType: 'mouse' });
    listComes(rerender);
    fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse' });
    resize();
    expect(list().scrollTop).toBe(600);
  });

  test('a message sent while the view glides to it leads on to the end', () => {
    const { rerender } = openedAt(600);
    listComes(rerender);
    drawFrame();
    rerender(drawn({ listStands: 'under', sentCount: 1 }));
    drawFrames();
    expect(list().scrollTop).toBe(end());
  });

  test('"Go to latest" pressed on the way to it leads on to the end', () => {
    const { rerender } = openedAt(600);
    listComes(rerender);
    drawFrame();
    fireEvent.click(latest());
    drawFrames();
    expect(list().scrollTop).toBe(end());
  });

  test('that leaves its place above the view keeps the text where it is read', () => {
    contentsHeight = 2000;
    const { rerender } = openedAt(900, { listStands: 'above', listAt: 200, messageAt: 1000 });
    rerender(drawn({ listStands: 'under', listAt: 1700, messageAt: 700 }));
    expect(list().scrollTop).toBe(600);
    resize();
    expect(list().scrollTop).toBe(600);
  });

  const waiting: Drawn = { listStands: 'above', isWaiting: true, messageAt: 1000 };

  test('that waits goes to its place once nothing of it is in sight', () => {
    contentsHeight = 2000;
    // 12 px of it are in sight.
    openedAt(900, { ...waiting, listAt: 600, listHigh: 312 });
    expect(onPointListMove).not.toHaveBeenCalled();
    ownerScrollsTo(911);
    expect(onPointListMove).not.toHaveBeenCalled();
    ownerScrollsTo(912);
    expect(onPointListMove).toHaveBeenCalled();
  });

  test('that waits goes to its place at once where it is under the view', () => {
    contentsHeight = 2000;
    const place: Drawn = { listStands: 'above', listAt: 1100, messageAt: 1500 };
    const { rerender } = openedAt(700, place);
    rerender(drawn({ ...place, isWaiting: true }));
    expect(onPointListMove).toHaveBeenCalled();
  });

  test('that waits in sight goes to its place when the view comes to its end', () => {
    contentsHeight = 1400;
    openedAt(900, { ...waiting, listAt: 850, listHigh: 400 });
    expect(onPointListMove).not.toHaveBeenCalled();
    fireEvent.click(latest());
    drawFrames();
    expect(onPointListMove).toHaveBeenCalled();
  });

  test('that waits in sight goes to its place while the page is hidden', () => {
    contentsHeight = 2000;
    openedAt(900, { ...waiting, listAt: 850, listHigh: 400 });
    isHidden = true;
    fireEvent(document, new Event('visibilitychange'));
    expect(onPointListMove).toHaveBeenCalled();
  });

  test('that waits goes to its place in a chat that fits the view', () => {
    contentsHeight = 300;
    const place: Drawn = { listStands: 'above', listAt: 100, messageAt: 200, isNew: false };
    const { rerender } = render(drawn({}));
    rerender(drawn({ ...place, listStands: 'under' }));
    rerender(drawn({ ...place, isWaiting: true }));
    expect(onPointListMove).toHaveBeenCalled();
  });

  test('that waits does not move under a finger', () => {
    contentsHeight = 2000;
    openedAt(900, { ...waiting, listAt: 850, listHigh: 400 });
    fireEvent.pointerDown(list(), { pointerId: 1, pointerType: 'mouse' });
    ownerScrollsTo(1300);
    expect(onPointListMove).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse' });
    expect(onPointListMove).toHaveBeenCalled();
  });

  test('that gets other points above the text that is read keeps that text in place', () => {
    contentsHeight = 2000;
    const { rerender } = openedAt(900, { listStands: 'above', listAt: 200, messageAt: 700 });
    linesChangedAt.current = Number.NEGATIVE_INFINITY;
    contentsHeight = 2100;
    rerender(drawn({ listStands: 'above', listAt: 200, messageAt: 800, points: [] }));
    expect(list().scrollTop).toBe(1000);
    expect(linesChangedAt.current).toBe(performance.now());
  });

  test('that gets other points fights no finger on the messages', () => {
    contentsHeight = 2000;
    const { rerender } = openedAt(900, { listStands: 'above', listAt: 200, messageAt: 700 });
    fireEvent.pointerDown(list(), { pointerId: 1, pointerType: 'mouse' });
    rerender(drawn({ listStands: 'above', listAt: 200, messageAt: 800, points: [] }));
    expect(list().scrollTop).toBe(900);
  });

  test('a meeting that was just opened does not move before the first answer either', () => {
    contentsHeight = 300;
    const { rerender } = render(drawn({ hasSent: false }));
    resize();
    contentsHeight = 1300;
    rerender(drawn({ hasSent: false, listStands: 'under', isNew: false, listAt: 300 }));
    resize();
    drawFrames();
    expect(list().scrollTop).toBe(0);
  });

  test('takes no press right after it moved in sight, but does where it stood', () => {
    contentsHeight = 2000;
    const points: MeetingPoint[] = [];
    const above: Drawn = { listStands: 'above', listAt: 1000, messageAt: 1100, points };
    const { rerender } = openedAt(900, { ...above, isNew: false });
    rerender(drawn({ ...above, isNew: false }));
    rerender(drawn({ ...above, listStands: 'under' }));
    expect(linesChangedAt.current).toBe(Number.NEGATIVE_INFINITY);
    rerender(drawn({ ...above, listAt: 1050 }));
    expect(linesChangedAt.current).toBe(performance.now());
  });

  test('a press on its switch stops a view that follows a fast reply', () => {
    openedAt(600, { listStands: 'above', isNew: false });
    textArrives();
    drawFrames();
    const place = list().scrollTop;
    fireEvent.click(screen.getByRole('button', { name: 'Kept' }));
    textArrives();
    drawFrames();
    expect(list().scrollTop).toBe(place);
  });

  test('a press on a switch that stands still leaves the view following', () => {
    openedAt(600, { listStands: 'above', isNew: false });
    fireEvent.click(screen.getByRole('button', { name: 'Kept' }));
    textArrives();
    expect(list().scrollTop).toBe(end());
  });

  test('that leaves its place in a view at its end glides on from the text there', () => {
    contentsHeight = 1500;
    const { rerender } = openedAt(1100, { listStands: 'above', listAt: 1110, messageAt: 1410 });
    rerender(drawn({ listStands: 'under', listAt: 1200, messageAt: 1110 }));
    expect(list().scrollTop).toBe(800);
    drawFrames();
    expect(list().scrollTop).toBe(1000);
  });

  test('that leaves its place under the text that is read moves nothing', () => {
    contentsHeight = 2000;
    const { rerender } = openedAt(900, { listStands: 'above', listAt: 1350, messageAt: 1650 });
    rerender(drawn({ listStands: 'under', listAt: 1700, messageAt: 1350 }));
    expect(list().scrollTop).toBe(900);
  });

  test('that comes above a running reply leaves the text of it in place', () => {
    const { rerender } = openedAt(550, { messageAt: 560 });
    contentsHeight += 300;
    rerender(drawn({ listStands: 'above', isNew: false, listAt: 540, messageAt: 860 }));
    expect(list().scrollTop).toBe(850);
  });

  const read: Drawn = { listStands: 'above', isNew: false, points: [] };

  test('that gets more points while it fills the view keeps the point at the top in place', () => {
    contentsHeight = 2000;
    const before: Drawn = { ...read, listAt: 600, messageAt: 1270 };
    const { rerender } = openedAt(900, { ...before, listHigh: 650, rowsAt: [880, 1000] });
    contentsHeight = 2080;
    const after = { ...read, listAt: 600, listHigh: 710, rowsAt: [940, 1070], messageAt: 1350 };
    rerender(drawn({ ...after, points: [] }));
    expect(list().scrollTop).toBe(960);
    // And with fewer of them. Where that brings the end of the chat too near, the view ends there.
    const fewer = { points: [], listHigh: 600, rowsAt: [880, 990], messageAt: 1210 };
    rerender(drawn({ ...before, ...fewer, heightNow: 1400 }));
    expect(list().scrollTop).toBe(900);
    rerender(drawn({ ...before, ...fewer, points: [], heightNow: 1260 }));
    resize();
    expect(list().scrollTop).toBe(860);
    expect(list().scrollHeight).toBe(1260);
  });

  test('that gets more points with its last bit in sight keeps the message under it in place', () => {
    contentsHeight = 2000;
    const { rerender } = openedAt(900, {
      ...read,
      listAt: 600,
      listHigh: 400,
      rowsAt: [920],
      messageAt: 1020,
    });
    contentsHeight = 2080;
    const after = { ...read, listAt: 600, listHigh: 480, rowsAt: [980], messageAt: 1100 };
    rerender(drawn({ ...after, points: [] }));
    expect(list().scrollTop).toBe(980);
  });

  test('that names a refused point leaves the points in place, also at the end of the chat', () => {
    contentsHeight = 2000;
    const points: MeetingPoint[] = [];
    const before: Drawn = { ...read, points, listStands: 'under', listAt: 1000, listHigh: 980 };
    const { rerender } = openedAt(1600, { ...before, rowsAt: [1700, 1800] });
    contentsHeight = 2048;
    rerender(drawn({ ...before, rowsAt: [1700, 1848], afterPress: {} }));
    resize();
    drawFrames();
    expect(list().scrollTop).toBe(1600);
    expect(linesChangedAt.current).toBe(performance.now());
  });

  test('that was not saved keeps the reason in place while other points and messages come', () => {
    contentsHeight = 2000;
    const points: MeetingPoint[] = [];
    const before: Drawn = { ...read, points, listAt: 1000, listHigh: 984, messageAt: 400 };
    const { rerender } = openedAt(1600, { ...before, rowsAt: [1700] });
    const answered = { ...before, afterPress: 'Not saved', heightNow: 2000 };
    rerender(drawn({ ...answered, rowsAt: [1700], reasonAt: 1890 }));
    // The chat is read again, and the view does not go on to its new end.
    rerender(drawn({ ...answered, rowsAt: [1700], reasonAt: 1890, heightNow: 2500 }));
    resize();
    drawFrames();
    expect(list().scrollTop).toBe(1600);
    const other = { points: [], rowsAt: [1700, 1785], reasonAt: 1975, heightNow: 2585 };
    rerender(drawn({ ...answered, ...other }));
    expect(list().scrollTop).toBe(1685);
  });

  const ofSave: Drawn = { ...read, listStands: 'under', afterPress: {} };

  test('whose reason goes as a reply ends leaves the view at the end of what comes', () => {
    contentsHeight = 1000;
    const points: MeetingPoint[] = [];
    const before: Drawn = { listStands: 'above', isNew: false, points, listAt: 100 };
    const { rerender } = openedAt(600, { ...before, afterPress: 'Not saved', reasonAt: 200 });
    // The reply has ended, and no press was answered.
    rerender(drawn(before));
    // Its last words.
    rerender(drawn({ ...before, heightNow: 1100 }));
    resize();
    expect(list().scrollTop).toBe(700);
  });

  test('that was saved leaves the message above in place where the chat is high enough', () => {
    contentsHeight = 3000;
    const { rerender } = openedAt(900, { ...read, messageAt: 460, listAt: 980, listHigh: 990 });
    const saved = { ...ofSave, afterPress: {}, messageAt: 460, lineAt: 984 };
    rerender(drawn({ ...saved, heightNow: 2034 }));
    expect(list().scrollTop).toBe(900);
    const reply = document.querySelector<HTMLElement>('.messages-message');
    if (!reply) throw new Error('No message');
    rerender(drawn({ ...saved, lineAt: 1084, heightNow: 2134 }));
    act(() => tellHeightChanges(reply, [{ bottomBefore: 60, grewBy: 100 }]));
    expect(list().scrollTop).toBe(900);
  });

  test('that was saved in a chat that gets too low ends the view with its line, at once', () => {
    contentsHeight = 1400;
    const before: Drawn = { ...read, listStands: 'under', messageAt: 540 };
    const { rerender } = openedAt(1000, { ...before, listAt: 1060, listHigh: 330 });
    const contents = document.querySelector<HTMLElement>('.message-list-contents');
    // The room that a press on an earlier memory can leave, at the same width.
    viewWidth = 0;
    if (contents) contents.style.minHeight = '1200px';
    const saved = { ...ofSave, afterPress: {}, messageAt: 540 };
    rerender(drawn({ ...saved, lineAt: 1064, heightNow: 1120 }));
    expect(list().scrollTop).toBe(720);
    expect(list().scrollHeight).toBe(1120);
    expect(vi.getTimerCount()).toBe(0);
    // The lines above it need less than they grow by, as in a chat that fitted the view before.
    const reply = document.querySelector<HTMLElement>('.messages-message');
    if (!reply) throw new Error('No message');
    rerender(drawn({ ...saved, lineAt: 1164, heightNow: 1180 }));
    act(() => tellHeightChanges(reply, [{ bottomBefore: 320, grewBy: 100 }]));
    expect(list().scrollTop).toBe(780);
    expect(list().scrollHeight).toBe(1180);
  });

  test('that was saved leaves its line in sight, which the lines above it do not move', () => {
    contentsHeight = 2000;
    const answer = {};
    const { rerender } = openedAt(1600, { ...read, listStands: 'under', listHigh: 990 });
    const saved = { ...ofSave, afterPress: answer, messageAt: 400, heightNow: 1040 };
    rerender(drawn({ ...saved, lineAt: 1000 }));
    fireEvent.scroll(list());
    resize();
    expect(list().scrollTop).toBe(640);
    rerender(drawn({ ...saved, lineAt: 1100, heightNow: 1140 }));
    const reply = document.querySelector<HTMLElement>('.messages-message');
    if (!reply) throw new Error('No message');
    act(() => tellHeightChanges(reply, [{ bottomBefore: 260, grewBy: 100 }]));
    expect(list().scrollTop).toBe(740);
  });

  test('that was saved in the middle of the chat brings its line into the view', () => {
    contentsHeight = 4000;
    const { rerender } = openedAt(1500, { ...read, listHigh: 990, messageAt: 2000 });
    const saved: Drawn = { ...ofSave, listStands: 'above', messageAt: 1050, lineAt: 1000 };
    rerender(drawn({ ...saved, heightNow: 3050 }));
    expect(list().scrollTop).toBe(1000);
  });

  test('hides "Go to latest" while its button is there, and gives the focus to the messages', () => {
    contentsHeight = 2000;
    openedAt(1000, { ...read, listStands: 'under', listAt: 1000, listHigh: 500, buttonHigh: 48 });
    latest().getBoundingClientRect = () => new DOMRect(136, 348, 118, 48);
    ownerScrollsTo(1050);
    expect(latest().dataset.shown).toBe('true');
    latest().focus();
    ownerScrollsTo(1100);
    expect(latest().dataset.shown).toBe('false');
    expect(document.activeElement).toBe(list());
    expect(list().scrollTop).toBe(1100);
    ownerScrollsTo(1160);
    expect(latest().dataset.shown).toBe('true');
  });

  test('that takes the place of the line of a save is followed as any other', () => {
    contentsHeight = 1040;
    const { rerender } = openedAt(640, { ...ofSave, lineAt: 1000 });
    listComes(rerender);
    drawFrames();
    expect(list().scrollTop).toBe(800);
  });

  test.each([
    [48, 1050, 1100],
    [72, 1030, 1070],
  ])(
    'its button of %d px alone waits once "Go to latest" has gone from over it',
    (high, from, to) => {
      contentsHeight = 2000;
      const place = { listAt: 1000, listHigh: 500, buttonHigh: high };
      openedAt(1000, { ...read, listStands: 'under', ...place });
      latest().getBoundingClientRect = () => new DOMRect(136, 348, 118, 48);
      ownerScrollsTo(from);
      expect(latest().dataset.shown).toBe('true');
      linesChangedAt.current = Number.NEGATIVE_INFINITY;
      latestGoneAt.current = Number.NEGATIVE_INFINITY;
      act(() => vi.advanceTimersByTime(1000));
      ownerScrollsTo(to);
      expect(latest().dataset.shown).toBe('false');
      expect(latestGoneAt.current).toBe(performance.now());
      // The switches are pressed right after a scroll.
      expect(linesChangedAt.current).toBe(Number.NEGATIVE_INFINITY);
    },
  );

  test('its button does not wait when "Go to latest" goes at the end beside it', () => {
    contentsHeight = 2000;
    openedAt(1000, { ...read, listStands: 'under', listHigh: 984, buttonHigh: 72 });
    // A wide view has them in different columns.
    latest().getBoundingClientRect = () => new DOMRect(500, 348, 118, 48);
    latestGoneAt.current = Number.NEGATIVE_INFINITY;
    ownerScrollsTo(1590);
    expect(latest().dataset.shown).toBe('false');
    expect(latestGoneAt.current).toBe(Number.NEGATIVE_INFINITY);
  });

  test('the room for Skip leaves a view at its end there, at once, and any other where it is', () => {
    const { rerender } = openedAt(600);
    contentsHeight += 40;
    rerender(drawn({ hasSkip: true }));
    expect(list().scrollTop).toBe(640);
    expect(vi.getTimerCount()).toBe(0);
    // Nothing is made up for when the button comes and goes.
    ownerScrollsTo(500);
    rerender(drawn({ hasSkip: false }));
    contentsHeight += 40;
    rerender(drawn({ hasSkip: true }));
    expect(list().scrollTop).toBe(500);
  });

  test('the room for Skip does not move a view near its end, nor one under a finger', () => {
    const { rerender, unmount } = openedAt(570);
    contentsHeight += 40;
    rerender(drawn({ hasSkip: true }));
    expect(list().scrollTop).toBe(570);
    unmount();

    contentsHeight = 1000;
    const second = openedAt(600);
    fireEvent.pointerDown(list(), { pointerId: 1, pointerType: 'mouse' });
    contentsHeight += 40;
    second.rerender(drawn({ hasSkip: true }));
    expect(list().scrollTop).toBe(600);
  });

  test('Skip waits once "Go to latest" has gone, as it comes into view then', () => {
    openedAt(300, { hasSkip: true });
    expect(latestShows()).toBe(true);
    act(() => vi.advanceTimersByTime(1000));
    ownerScrollsTo(550);
    expect(latestGoneAt.current).toBe(performance.now());
  });

  test('Skip is no message: room that is kept above it still counts as room', () => {
    const { rerender } = openedAt(600, { hasSkip: true });
    const contents = document.querySelector<HTMLElement>('.message-list-contents');
    if (!contents) throw new Error('No contents');
    // The room is of this width.
    viewWidth = 0;
    contents.style.minHeight = '1400px';
    // The message ends at 976, far above the end that Skip stands at.
    const last = document.querySelector<HTMLElement>('.skip-question');
    if (last) last.dataset.at = '1356';
    const reply = document.querySelector<HTMLElement>('.messages-message');
    if (reply) Object.assign(reply.dataset, { at: '900', high: '76' });
    rerender(drawn({ hasSkip: true }));
    expect(contents.style.minHeight).toBe('');
  });
});
