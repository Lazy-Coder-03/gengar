import {
  Component,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { ALWAYS_ALLOW_STEP_CLOSED, ALWAYS_ALLOW_STEP_OPENED } from './always-allow-step-state.ts';
import {
  haveLinesMoved,
  type LinePlaces,
  leaveOutScroll,
  MOVES_LINES_PIXELS,
} from './line-moves.ts';
import type { MeetingPoint } from './meeting-types.ts';
import { HEIGHT_CHANGED, type HeightChange, LineGrowth } from './message-growth.ts';
import { isPressTooSoonAfter, PAUSE_MILLISECONDS } from './press-pause.ts';
import type { ReadMemories } from './reply-parts.ts';
import { BROUGHT_INTO_VIEW } from './use-counted-press.ts';
import { WaitingStrip } from './waiting-strip.tsx';
import './message-list.css';

// Closer to the end than this counts as being at it.
const AT_END_PIXELS = 64;
// In this time a glide goes 63 % of the way that is left.
const GLIDE_MILLISECONDS = 80;
// In this time after the end of a reply its last words come, which move a point list under them.
const LAST_WORDS_MILLISECONDS = 1000;
// What opens more of a card or a step, as Show the whole command does.
const OPENS_A_PART = '.command-box-show-whole, .text-block-button, [aria-expanded]';
// The same buttons while a press on them closes that part again.
const CLOSES_A_PART = '.text-block-button[data-whole="true"], [aria-expanded="true"]';
// So far under the top of the list stands the frame of a card that was asked for.
const CARD_BELOW_TOP_PIXELS = 16;
// In a lower area the strip would leave the list too little to read, or nothing.
const STRIP_NEEDS_REM = 12;
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const SAVED_LINE = '.point-list-saved';
// It stands at the end of the contents, after the last message.
const SKIP_PART = '.skip-question';

// What the list remembers about the chat on screen between renders.
type Position = {
  chatKey: string;
  sentCount: number;
  isOpened: boolean;
  isFollowing: boolean;
  // The fingers and mouse buttons that are down on the list. Nothing moves it meanwhile.
  heldBy: Set<string>;
  // Something would have moved the list while it was held.
  isBehind: boolean;
  // The frame of the next step while the list glides to its end.
  glideFrame?: number;
  // Where the list was when last read or set, and how far down it could go then.
  lastScrollTop: number;
  lastEnd: number;
  // It followed until the owner opened something, and the owner has not scrolled since.
  followsOnceClosed: boolean;
  // The heights when the list was opened, or last seen to change its size.
  seenContentsHeight: number;
  seenViewHeight: number;
  // The width of the list when it last took room at its end.
  keptAtWidth: number;
  // Whether the strip for waiting commands took its height from the view at the last render.
  hasStrip: boolean;
  // Whether the contents had room at their end for the floating button then.
  hasButtonRoom: boolean;
  // Whether they had the room for Skip then.
  hasSkip: boolean;
  // The page put a list that does not follow where it stands, and the owner has not scrolled since.
  // It keeps that place in a view that grows, and does not begin to follow.
  wasPutInPlace: boolean;
  // The heading of a point list that has just come. The list then goes there in place of its end,
  // until the owner does anything to it.
  leadsTo?: { heading: Element; until: number };
  // Where the point list was drawn last.
  pointListKey: string | undefined;
  // Where it went to keep the place of what is read. The scroll event of that is still to come.
  movedItselfTo?: number;
  // The line on which a button was pressed last, until the owner presses something else or scrolls.
  // It stays where the finger is when lines of the chat change their height.
  pressedLine?: Element;
  // How far it moved the lines while it followed, but for what `linesChangedAt` counts already.
  moves: { at: number; by: number }[];
  linesChangedAt?: RefObject<number>;
  linePlaces: LinePlaces;
};

function unopened(chatKey: string, sentCount: number, heldBy = new Set<string>()): Position {
  return {
    chatKey,
    sentCount,
    isOpened: false,
    isFollowing: false,
    heldBy,
    isBehind: false,
    lastScrollTop: 0,
    lastEnd: 0,
    followsOnceClosed: false,
    seenContentsHeight: 0,
    seenViewHeight: 0,
    keptAtWidth: 0,
    hasStrip: false,
    hasButtonRoom: false,
    hasSkip: false,
    wasPutInPlace: false,
    pointListKey: undefined,
    moves: [],
    linePlaces: new Map(),
  };
}

function pixelsBelow(list: HTMLElement) {
  return list.scrollHeight - list.scrollTop - list.clientHeight;
}

// Safari reports a place above the top while the list bounces there.
function placeOf(list: HTMLElement) {
  return Math.max(list.scrollTop, 0);
}

/** How far the list goes down by itself: to its end, or to a point list that has just come. */
function pixelsToGo(list: HTMLElement, { leadsTo }: Position) {
  const below = pixelsBelow(list);
  if (!leadsTo) return below;
  const view = list.getBoundingClientRect();
  const heading = leadsTo.heading.getBoundingClientRect();
  // The last words of the reply and the first points are then both in sight.
  const belowMiddle = heading.top - view.top - list.clientHeight / 2;
  return Math.max(Math.min(below, belowMiddle), 0);
}

function rememberPlace(list: HTMLElement, position: Position) {
  position.lastScrollTop = placeOf(list);
  position.lastEnd = list.scrollHeight - list.clientHeight;
}

function rememberSize(list: HTMLElement, position: Position) {
  position.seenContentsHeight = list.scrollHeight;
  position.seenViewHeight = list.clientHeight;
}

function hasNewSize(list: HTMLElement, position: Position) {
  if (list.scrollHeight !== position.seenContentsHeight) return true;
  return list.clientHeight !== position.seenViewHeight;
}

function scrollList(list: HTMLElement, position: Position, top: number) {
  list.scrollTop = top;
  rememberPlace(list, position);
}

// While it follows its end, the list moves the lines under a finger. A glide does so in small steps,
// which add up for as long as a press is too soon.
function followTo(list: HTMLElement, position: Position, top: number) {
  const before = placeOf(list);
  scrollList(list, position, top);
  const now = performance.now();
  position.moves = position.moves.filter(({ at }) => now - at < PAUSE_MILLISECONDS);
  position.moves.push({ at: now, by: placeOf(list) - before });
  const movedBy = position.moves.reduce((sum, { by }) => sum + by, 0);
  if (Math.abs(movedBy) < MOVES_LINES_PIXELS) return;
  position.moves = [];
  noteLinesMoved(position);
}

function noteLinesMoved({ linesChangedAt }: Position) {
  if (linesChangedAt) linesChangedAt.current = performance.now();
}

// Whatever moved them: a step that got its result, a text shown whole, an explanation.
function noteMovedLines(list: HTMLElement, position: Position) {
  // The owner's scroll whose event has not arrived is no move of theirs.
  if (placeOf(list) !== position.lastScrollTop) noteScroll(list, position);
  if (haveLinesMoved(position.linePlaces, list)) noteLinesMoved(position);
}

function stopGlide(position: Position) {
  if (position.glideFrame) cancelAnimationFrame(position.glideFrame);
  position.glideFrame = undefined;
}

// The owner took over, so the place decides whether the list still follows.
function endGlideForOwner(list: HTMLElement, position: Position) {
  position.leadsTo = undefined;
  if (!position.glideFrame) return;
  stopGlide(position);
  if (pixelsBelow(list) > AT_END_PIXELS) position.isFollowing = false;
}

// A glide would carry Allow under a finger, also from below the view, and look to the button like
// the owner scrolling.
function holdsDecisionButtons(list: HTMLElement) {
  return list.querySelector('.decision-buttons') !== null;
}

function mustPlaceAtOnce(list: HTMLElement, position: Position) {
  if (holdsDecisionButtons(list) || document.hidden) return true;
  if (window.matchMedia(REDUCED_MOTION).matches) return true;
  return pixelsToGo(list, position) > list.clientHeight;
}

// At its end, or at the heading that `leadsTo` names.
function placeAtEnd(list: HTMLElement, position: Position) {
  stopGlide(position);
  if (!position.leadsTo) {
    followTo(list, position, list.scrollHeight);
    return;
  }
  followTo(list, position, placeOf(list) + pixelsToGo(list, position));
  stayInPlace(position);
}

// What comes later leaves the points where they are read.
function stayInPlace(position: Position) {
  position.isFollowing = false;
  position.followsOnceClosed = false;
  position.wasPutInPlace = true;
}

// To its end, or to the heading that `leadsTo` names.
function goToEnd(list: HTMLElement, position: Position) {
  position.isFollowing = true;
  if (position.heldBy.size > 0) {
    position.isBehind = true;
    return;
  }
  if (mustPlaceAtOnce(list, position) || pixelsToGo(list, position) < 1) {
    placeAtEnd(list, position);
    return;
  }
  rememberPlace(list, position);
  if (position.glideFrame) return;
  askForStep(list, position, performance.now());
}

function askForStep(list: HTMLElement, position: Position, steppedAt: number) {
  position.glideFrame = requestAnimationFrame((now) => {
    takeStep(list, position, now - steppedAt);
    if (position.glideFrame) askForStep(list, position, now);
  });
}

// Goes a part of the way that is left, which depends on the time and not on the number of frames.
function takeStep(list: HTMLElement, position: Position, passedMilliseconds: number) {
  // Ends the glide when the owner has scrolled.
  noteScroll(list, position);
  if (!position.glideFrame) return;
  if (mustPlaceAtOnce(list, position)) {
    placeAtEnd(list, position);
    return;
  }
  const before = placeOf(list);
  // The time of a frame can lie before the moment that asked for it.
  const part = 1 - Math.exp(-Math.max(passedMilliseconds, 0) / GLIDE_MILLISECONDS);
  // A browser that keeps whole pixels would take less for nothing.
  followTo(list, position, before + Math.max(pixelsToGo(list, position) * part, 1));
  const hasMoved = placeOf(list) > before;
  if (!hasMoved || pixelsToGo(list, position) < 1) placeAtEnd(list, position);
}

// Whether a list that stands at its end came there by the owner or by a view that grew. Contents
// that shrink bring the end to an owner who reads further up.
function isLedToEnd(list: HTMLElement, position: Position, top: number) {
  if (!position.isOpened || top > position.lastScrollTop) return true;
  const wasBelow = position.lastEnd - position.lastScrollTop;
  return wasBelow > 1 && list.clientHeight - position.seenViewHeight >= wasBelow - 1;
}

// Reads what the owner did since the last look. The list only scrolls itself down, and the browser
// moves it up only as far as the end, so any other move up is the owner's.
function noteScroll(list: HTMLElement, position: Position) {
  const top = placeOf(list);
  leaveOutScroll(position.linePlaces, placeOfOwner(list, position) - position.lastScrollTop);
  // A bounce past the end, or contents that shrank, leave the old position beyond the old or new end.
  // Not so for a list put in place: its heights are whole pixels, so its end can seem to lie above
  // its place, which is no move of the owner.
  const previousTop = position.wasPutInPlace
    ? position.lastScrollTop
    : Math.min(position.lastScrollTop, position.lastEnd);
  // Such as by the scrollbar. The glide itself remembers where it went.
  if (Math.abs(top - previousTop) >= 1) endGlideForOwner(list, position);
  const below = pixelsBelow(list);
  const reachedEnd = reachesEnd(list, position);
  // Zoom leaves fractions of a pixel.
  if (below <= 1) {
    if (isLedToEnd(list, position, top)) position.isFollowing = true;
  } else if (top < previousTop) {
    position.isFollowing = false;
    position.followsOnceClosed = false;
  } else if (top > previousTop) {
    if (reachedEnd) position.isFollowing = true;
    position.followsOnceClosed = false;
  }
  if (position.isFollowing || (below > 1 && top !== previousTop)) position.wasPutInPlace = false;
  if (!position.isFollowing) stopGlide(position);
  rememberPlace(list, position);
}

function hold(list: HTMLElement, position: Position, pointer: string) {
  position.heldBy.add(pointer);
  noteScroll(list, position);
  endGlideForOwner(list, position);
}

function letGo(list: HTMLElement, position: Position, pointer: string) {
  if (!position.heldBy.delete(pointer)) return;
  noteScroll(list, position);
  if (pixelsBelow(list) > AT_END_PIXELS) position.isFollowing = false;
  // With decision buttons the list waits for the next text: the finger may come down again.
  const goesOn = position.isBehind && position.isFollowing && !holdsDecisionButtons(list);
  position.isBehind = false;
  if (goesOn) goToEnd(list, position);
}

// What the owner opened grows where it stands. Taken for new text of a reply, it would be passed
// over unread, and Allow under it brought into view.
function stayAtOpened(_: HTMLElement, position: Position) {
  position.followsOnceClosed ||= position.isFollowing;
  position.isFollowing = false;
}

// The end as it is, or as it was before text arrived that the owner had not seen.
function reachesEnd(list: HTMLElement, position: Position) {
  return pixelsBelow(list) <= AT_END_PIXELS || position.lastEnd - placeOf(list) <= AT_END_PIXELS;
}

// A look at a part and back changes nothing for a list that followed, if it is at its end again.
function goOnAfterClosed(list: HTMLElement, position: Position) {
  const followed = position.isFollowing || position.followsOnceClosed;
  position.isFollowing = followed && reachesEnd(list, position);
  position.followsOnceClosed = followed && !position.isFollowing;
  // Where the browser put a list that got shorter is not the owner's scroll.
  rememberPlace(list, position);
}

// The page itself scrolled, as to a notice. That can end the following, and never starts it.
function notePageScroll(list: HTMLElement, position: Position) {
  const { isFollowing, followsOnceClosed, wasPutInPlace } = position;
  noteScroll(list, position);
  position.wasPutInPlace = wasPutInPlace;
  position.isFollowing &&= isFollowing;
  position.followsOnceClosed = followsOnceClosed || (isFollowing && !position.isFollowing);
}

// The end of a touch that was never told would hold the list for good.
function forgetTouchesBut(down: string[], { heldBy }: Position) {
  for (const pointer of heldBy) {
    if (pointer.startsWith('touch') && !down.includes(pointer)) heldBy.delete(pointer);
  }
}

// Calls back for what the owner does to the list with a finger, a mouse, a wheel or a key, until
// the signal.
function followOwner(
  list: HTMLElement,
  signal: AbortSignal,
  owner: {
    hold(pointer: string): void;
    letGo(pointer: string): void;
    forgetTouchesBut(down: string[]): void;
    takeOver(): void;
  },
) {
  list.addEventListener('wheel', owner.takeOver, { passive: true, signal });
  list.addEventListener('keydown', owner.takeOver, { signal });

  // A finger that scrolls ends its pointer events while it is still down, so fingers are followed
  // by their touch events.
  function handlePointerDown(event: PointerEvent) {
    if (event.pointerType !== 'touch') owner.hold(`pointer ${event.pointerId}`);
  }
  function handlePointerEnd(event: PointerEvent) {
    owner.letGo(`pointer ${event.pointerId}`);
  }
  list.addEventListener('pointerdown', handlePointerDown, { signal });
  window.addEventListener('pointerup', handlePointerEnd, { signal });
  window.addEventListener('pointercancel', handlePointerEnd, { signal });
  window.addEventListener(
    'pointermove',
    (event) => {
      // It came up where the page was not told, such as over a menu of the browser.
      if (event.buttons === 0) handlePointerEnd(event);
    },
    { signal },
  );

  function handleTouchEnd(event: TouchEvent) {
    for (const touch of event.changedTouches) owner.letGo(`touch ${touch.identifier}`);
  }
  list.addEventListener(
    'touchstart',
    (event) => {
      owner.forgetTouchesBut(Array.from(event.touches, ({ identifier }) => `touch ${identifier}`));
      for (const touch of event.changedTouches) owner.hold(`touch ${touch.identifier}`);
      // Text that is drawn anew under the finger takes the end of the touch out of the page with
      // it, so the touched element itself is listened to. The listeners go with the element.
      const touched = event.target as HTMLElement;
      touched.addEventListener('touchend', handleTouchEnd);
      touched.addEventListener('touchcancel', handleTouchEnd);
    },
    { passive: true, signal },
  );
}

// The owner's last message goes to the top; the browser stops at the end when less follows.
function openAtLastSent(list: HTMLElement, position: Position) {
  const sent = list.querySelectorAll<HTMLElement>('[data-role="user"]');
  const last = sent[sent.length - 1];
  if (last) openAt(last.offsetTop, list, position);
}

function openAt(top: number, list: HTMLElement, position: Position) {
  position.isOpened = true;
  scrollList(list, position, top);
  rememberSize(list, position);
  position.isFollowing = pixelsBelow(list) <= AT_END_PIXELS;
}

// A hidden page draws no frames and is not told that a finger came up. When it is shown again, what
// came meanwhile is there at once.
function settle(list: HTMLElement, position: Position) {
  for (const pointer of position.heldBy) letGo(list, position, pointer);
  noteScroll(list, position);
  const isLate = position.isFollowing && hasNewSize(list, position);
  if (position.glideFrame || isLate) placeAtEnd(list, position);
}

// Text glides in. The message box that grows, or the keyboard, takes the text along at once, or it
// would cover the last line meanwhile.
function followNewSize(list: HTMLElement, position: Position) {
  const viewShrankBy = position.seenViewHeight - list.clientHeight;
  if (viewShrankBy > 0 && position.heldBy.size === 0) {
    followTo(list, position, placeOf(list) + viewShrankBy);
  }
  goToEnd(list, position);
}

function isRunning(contents: HTMLElement) {
  return contents.querySelector('.reply-steps[data-running]') !== null;
}

// The padding is no kept room, and neither is that of Skip. In a low view it can be half as high as
// the list.
function roomBelowMessages(contents: HTMLElement) {
  const padding = Number.parseFloat(getComputedStyle(contents).paddingBottom || '0');
  let { bottom } = contents.getBoundingClientRect();
  bottom -= padding;
  let last = contents.lastElementChild;
  if (last?.matches(SKIP_PART)) {
    bottom = last.getBoundingClientRect().top;
    last = last.previousElementSibling;
  }
  return bottom - (last?.getBoundingClientRect().bottom ?? bottom);
}

// It comes with the first read of a meeting, right after the messages. A list at its end stays there,
// at once. Any other has the room below what is read.
function makeRoomForSkip(list: HTMLElement, position: Position) {
  const wasAtEnd = position.lastEnd - position.lastScrollTop <= 1;
  if (!wasAtEnd || !position.isFollowing || position.heldBy.size > 0) return;
  followTo(list, position, list.scrollHeight);
}

// Lines of steps that become one would let the text above them drop. While their reply runs, the
// contents stay as high as they were at the end, and what comes next fills the room. What is left of
// it when the reply ends stays, or the last words would drop just as they are read. In another width
// the text has another height, and keeps no place.
function keepRoomAtEnd(list: HTMLElement, contents: HTMLElement, position: Position) {
  const { height } = contents.getBoundingClientRect();
  const room = roomBelowMessages(contents);
  const hasNewWidth = contents.style.minHeight !== '' && list.clientWidth !== position.keptAtWidth;
  if (hasNewWidth || height <= list.clientHeight || room > list.clientHeight / 2) {
    contents.style.minHeight = '';
    // Without the room the list can stand higher, which is not the owner's scroll.
    rememberPlace(list, position);
  } else if (position.isFollowing && isRunning(contents)) {
    contents.style.minHeight = `${height}px`;
    position.keptAtWidth = list.clientWidth;
  }
}

// Where the owner was last. A list moved up and now at its end was moved by the browser, as its
// contents or its room got lower. Any other move is the owner's, whose event has not arrived.
function placeOfOwner(list: HTMLElement, position: Position) {
  const wasMovedByBrowser = pixelsBelow(list) <= 1 && placeOf(list) < position.lastScrollTop;
  return wasMovedByBrowser ? position.lastScrollTop : placeOf(list);
}

// A list that does not follow keeps its place when its view changes its height.
// A view that grows by the strip that goes leaves the text that is read where it is. Where less than
// that lies below, the browser has moved the list up to its new end by now, so it goes back, and the
// contents keep the room for that. A list that follows its end goes along instead.
function keepPlace(list: HTMLElement, contents: HTMLElement, position: Position) {
  if (position.isFollowing && position.heldBy.size === 0) return;
  const top = placeOfOwner(list, position);
  const keptBefore = Number.parseFloat(contents.style.minHeight || '0');
  contents.style.minHeight = '';
  const { height } = contents.getBoundingClientRect();
  const needed = Math.max(top + list.getBoundingClientRect().height, keptBefore);
  if (needed > height) {
    // More than half a view would be taken away again.
    const mostHeight = Math.floor(height - roomBelowMessages(contents) + list.clientHeight / 2);
    contents.style.minHeight = `${Math.min(needed, mostHeight)}px`;
    position.keptAtWidth = list.clientWidth;
  }
  scrollList(list, position, top);
  position.wasPutInPlace = !position.isFollowing;
}

// A keyboard takes the kept room with it when it opens, and gives the view back when it closes.
function keepPlaceInGrownView(list: HTMLElement, contents: HTMLElement, position: Position) {
  const hasGrown = list.clientHeight > position.seenViewHeight;
  if (position.wasPutInPlace && hasGrown) keepPlace(list, contents, position);
}

// Before the strip comes or goes for the height of the area. The browser may have moved the list up to
// the end of a higher view, and with the strip drawn that would look like the owner scrolling.
function keepPlaceBeforeStrip(list: HTMLElement, contents: HTMLElement, position: Position) {
  if (!position.isOpened) return;
  keepPlace(list, contents, position);
  noteScroll(list, position);
  // The area can grow by as much as the strip then takes, and the list would seem to have its old size.
  rememberSize(list, position);
}

// The page goes to a card, and not to the end, so the text that comes must not push the card away.
// Ending the following also ends a running glide.
function placeAtTop(frame: Element, list: HTMLElement, position: Position) {
  position.isFollowing = false;
  position.followsOnceClosed = false;
  position.wasPutInPlace = true;
  const belowTop = frame.getBoundingClientRect().top - list.getBoundingClientRect().top;
  const distance = belowTop - CARD_BELOW_TOP_PIXELS;
  if (Math.abs(distance) >= 1) scrollList(list, position, placeOf(list) + distance);
}

// Once the reply has ended, the owner's scroll gives the room back, but for the part of it that is on
// screen: without that everything above would drop. While it runs, the way back to the end must stay.
function giveRoomBack(list: HTMLElement, contents: HTMLElement, position: Position) {
  if (contents.style.minHeight === '' || isRunning(contents)) return;
  const inUse = placeOf(list) + list.clientHeight;
  if (inUse >= Number.parseFloat(contents.style.minHeight)) return;
  contents.style.minHeight = `${inUse}px`;
  rememberPlace(list, position);
}

// An explanation that arrives above the view, or a memory that is undone there, would move what is
// read. The browser does not make up for it, since the stylesheet turns its anchoring off. A finger
// on the list is not fought. The line whose button was pressed keeps its place too, whatever
// changes between it and the top of the view. A list that follows would else glide back to its end,
// and a glide goes on from the new place. What the list does not make up for moves all under it.
function keepPlaceUnder(
  changes: HeightChange[],
  list: HTMLElement,
  contents: HTMLElement,
  position: Position,
) {
  const top = placeOfOwner(list, position);
  noteScroll(list, position);
  const isHeld = position.heldBy.size > 0;
  const view = list.getBoundingClientRect();
  // Where the line stands now, as if the browser had not moved a list that got shorter.
  const line = position.pressedLine?.isConnected ? position.pressedLine : undefined;
  const lineTop = line
    ? line.getBoundingClientRect().top + placeOf(list) - top
    : Number.NEGATIVE_INFINITY;
  let grewBy = 0;
  let linesMovedBy = 0;
  for (const change of changes) {
    const lineTopBefore = lineTop - grewBy - change.grewBy;
    if (!isHeld && change.bottomBefore <= Math.max(view.top, lineTopBefore)) {
      grewBy += change.grewBy;
    } else if (Math.min(change.bottomBefore, change.bottomBefore + change.grewBy) < view.bottom) {
      linesMovedBy += change.grewBy;
      if (Math.abs(linesMovedBy) >= MOVES_LINES_PIXELS) noteLinesMoved(position);
    }
  }
  if (isHeld) return;
  if (line) {
    keepLineAt(top + grewBy, line, list, contents, position);
    return;
  }
  if (grewBy === 0) return;
  // Room at the end stays as high as it was, or the list could not go down as far.
  if (contents.style.minHeight !== '') {
    contents.style.minHeight = `${Number.parseFloat(contents.style.minHeight) + grewBy}px`;
  }
  scrollList(list, position, top + grewBy);
  position.movedItselfTo = position.lastScrollTop;
}

// The line stays under the finger also when it or a later one gets lower at the end of the chat, so
// the contents keep the room for that. Then what came of the press is brought into sight.
function keepLineAt(
  top: number,
  line: Element,
  list: HTMLElement,
  contents: HTMLElement,
  position: Position,
) {
  contents.style.minHeight = '';
  const needed = top + list.clientHeight;
  // The line of a save is at the end of the chat, and goes no higher than that leaves it.
  const mayKeepRoom = !line.matches(SAVED_LINE);
  if (mayKeepRoom && needed > contents.getBoundingClientRect().height) {
    contents.style.minHeight = `${needed}px`;
    position.keptAtWidth = list.clientWidth;
  }
  scrollList(list, position, top);
  // Under large text the pressed button is far below the first words, and the line gets lower. Once
  // Undo has gone, those are to be read, and after an answer on a pin the row with its button.
  const words = line.querySelector('button') ? null : line.querySelector('.remembered-line-words');
  const toRead = line.querySelector('.remembered-line-answer') ?? words;
  if (toRead) {
    const belowTop = toRead.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (belowTop < 0) scrollList(list, position, placeOf(list) + belowTop);
  }
  const notice = line.querySelector('.remembered-line-notice');
  if (notice) showNotice(notice, list, position);
  position.movedItselfTo = position.lastScrollTop;
}

function showNotice(notice: Element, list: HTMLElement, position: Position) {
  const place = notice.getBoundingClientRect();
  const view = list.getBoundingClientRect();
  let { bottom } = view;
  const latest = list.parentElement?.querySelector('.message-list-latest');
  // "Go to latest" floats over the end of the view, or stands in the strip under it.
  if (latest && isAwayFromEnd(list, position)) {
    bottom = Math.min(bottom, latest.getBoundingClientRect().top);
  }
  // Of one higher than the view its start comes first.
  const hidden = Math.min(place.bottom - bottom, place.top - view.top);
  if (hidden > 0) scrollList(list, position, placeOf(list) + hidden);
}

function waitingCardsOf(list: HTMLElement) {
  return [...list.querySelectorAll<HTMLElement>('[data-command-id]')];
}

function frameOf(card: HTMLElement) {
  return card.closest('.reply-card') ?? card;
}

type PointListPlace = {
  // Tells its place among the messages.
  key: string;
  // Missing while a failure stands in the place of the list.
  points: MeetingPoint[] | undefined;
  // Not the one that was there as the chat opened.
  isNew: boolean;
  // It belongs under a later message, but may still be in sight.
  isWaiting: boolean;
  // What came of a press on its button: a refused point, why nothing was saved, or the line of a save.
  afterPress?: object | string;
};

const POINT_LIST = `.point-list, .point-list-problem, ${SAVED_LINE}`;
const WHY_NOT_SAVED = '.point-list-reason > [data-not-saved="true"]';
const PARTS_OF_POINT_LIST = '.point-list > :not(ul), .point-list li, .point-list-problem';

// Places in the window, right before a change is drawn.
type PlacesBefore = {
  // The first of them that is still there afterwards stands still.
  parts: { element: Element; top: number }[];
  listTop: number | undefined;
  isAfterPress: boolean;
  hasFocus: boolean;
};

type PointListMovesProps = {
  pointList: PointListPlace | undefined;
  lookBefore(isAfterPress: boolean): PlacesBefore | null;
  onDrawn(before: PlacesBefore, last: PointListPlace | undefined): void;
};

/**
 * Around a draw with other points, another place of theirs or what came of a press on their button.
 * A class, since only that is called right before a change is drawn.
 */
class PointListMoves extends Component<PointListMovesProps> {
  override getSnapshotBeforeUpdate({ pointList: last }: PointListMovesProps): PlacesBefore | null {
    const { pointList, lookBefore } = this.props;
    const hasSamePoints = last?.points === pointList?.points;
    const hasSameAnswer = last?.afterPress === pointList?.afterPress;
    if (last?.key === pointList?.key && hasSamePoints && hasSameAnswer) return null;
    // An answer that only goes, as at the end of a reply, is none to a press.
    return lookBefore(!hasSameAnswer && pointList?.afterPress !== undefined);
  }

  override componentDidUpdate(
    last: PointListMovesProps,
    _state: unknown,
    before: PlacesBefore | null,
  ) {
    if (before) this.props.onDrawn(before, last.pointList);
  }

  override render() {
    return null;
  }
}

function placesInSight(list: HTMLElement, selector: string) {
  const view = list.getBoundingClientRect();
  const parts: PlacesBefore['parts'] = [];
  for (const element of list.querySelectorAll(selector)) {
    const { top, bottom } = element.getBoundingClientRect();
    if (bottom > view.top && top < view.bottom) parts.push({ element, top });
  }
  return parts;
}

// The points are then what is read, and else the message under or over them.
function fillsHalfTheView(list: HTMLElement) {
  const place = list.querySelector(POINT_LIST)?.getBoundingClientRect();
  if (!place) return false;
  const view = list.getBoundingClientRect();
  const shown = Math.min(place.bottom, view.bottom) - Math.max(place.top, view.top);
  return shown > list.clientHeight / 2;
}

// Where the owner does not see it: out of the view, at the end of a view that then glides to it, or
// while the page is hidden.
function canPointListMove(list: HTMLElement, position: Position) {
  if (document.hidden) return true;
  // Nor does a finger that scrolls get another place under it.
  if (position.heldBy.size > 0) return false;
  if (position.isFollowing && pixelsBelow(list) <= AT_END_PIXELS) return true;
  // Nothing can scroll in a chat that fits the view, so the view is always at its end.
  if (list.scrollHeight <= list.clientHeight) return true;
  return placesInSight(list, POINT_LIST).length === 0;
}

// A point list has come under the last message. A list at its end glides to it. A chat just opened
// does not move, and does not go on to its end either.
function goToPointList(list: HTMLElement, position: Position, isNew: boolean) {
  const heading = list.querySelector('.message-list-contents > .point-list:last-child h2');
  if (!heading || !position.isFollowing) return;
  // Nor does it move under a finger.
  if (!isNew || position.heldBy.size > 0) {
    stayInPlace(position);
    return;
  }
  position.leadsTo = { heading, until: performance.now() + LAST_WORDS_MILLISECONDS };
  goToEnd(list, position);
}

// The last words of the reply still come above the points, which else would leave the view.
function goOnToPointList(list: HTMLElement, position: Position) {
  if (!position.leadsTo || position.isFollowing) return;
  if (performance.now() > position.leadsTo.until) position.leadsTo = undefined;
  else goToEnd(list, position);
}

// How far the list has to scroll for a part of it to be in sight.
function pixelsOutOfSight(part: Element, list: HTMLElement) {
  const view = list.getBoundingClientRect();
  const { top, bottom } = part.getBoundingClientRect();
  if (top < view.top) return top - view.top;
  return Math.max(bottom - view.bottom, 0);
}

function isAwayFromEnd(list: HTMLElement, position: Position) {
  // On the way to a point list it does not go on to its end.
  const goesToEnd = position.isFollowing && !position.leadsTo;
  return !goesToEnd && pixelsBelow(list) > AT_END_PIXELS;
}

// The empty foot of the card, under Deny and Allow, tells nobody that a command waits.
function isInSight(card: HTMLElement, list: HTMLElement) {
  const view = list.getBoundingClientRect();
  const frame = frameOf(card);
  const { top } = frame.getBoundingClientRect();
  const lastPart = card.querySelector('.decision-buttons-row') ?? frame;
  const { bottom } = lastPart.getBoundingClientRect();
  return bottom > view.top && top < view.bottom;
}

// Also while "Go to latest" is hidden, which keeps its place. In the strip it is never over the list.
function isPointListButtonAtLatest(list: HTMLElement) {
  const pointListButton = list.querySelector('.point-list-button');
  const goToLatest = list.parentElement?.querySelector('.message-list-latest');
  if (!pointListButton || !goToLatest) return false;
  const button = pointListButton.getBoundingClientRect();
  const latest = goToLatest.getBoundingClientRect();
  const isBeside = button.right <= latest.left || button.left >= latest.right;
  return !isBeside && button.bottom > latest.top && button.top < latest.bottom;
}

// Which button leads to what is out of sight. In a low view only this one floats over the list.
function wayOutOf(list: HTMLElement, position: Position) {
  if (isAwayFromEnd(list, position)) {
    return isPointListButtonAtLatest(list) ? 'none' : 'to latest';
  }
  const cards = waitingCardsOf(list);
  if (cards.length === 0 || cards.some((card) => isInSight(card, list))) return 'none';
  return 'to waiting command';
}

// The height of the area does not change with the strip, so the strip cannot switch to and fro.
function isTooLowForStrip(area: HTMLElement) {
  const { fontSize } = getComputedStyle(document.documentElement);
  return area.clientHeight < STRIP_NEEDS_REM * Number.parseFloat(fontSize);
}

type MessageListProps = {
  chatKey: string;
  sentCount: number;
  // The commands that wait for a decision, in the order of the chat.
  waitingCommandIds: string[];
  // The lines of the replies change their height with them.
  memories?: ReadMemories;
  // Told when these lines were moved, by a list that follows its end or by a change above them, and
  // when the point list moved in sight or got other points.
  linesChangedAt?: RefObject<number>;
  // Told when "Go to latest" goes and leaves its place to what takes a press: the button of the
  // points under it, or, with no point list, Skip coming into view. A tap meant for it can still come.
  latestGoneAt?: RefObject<number>;
  // Missing while none is drawn.
  pointList?: PointListPlace;
  // It can go to its new place now without a sight of it.
  onPointListMove?(): void;
  // For messages that are there and of which none was sent, as in a run.
  opensAtStart?: boolean;
  children: ReactNode;
};

// The one scrolling box of the chat.
export function MessageList(props: MessageListProps) {
  const { chatKey, sentCount, waitingCommandIds, memories, linesChangedAt, children } = props;
  const { pointList, onPointListMove, latestGoneAt, opensAtStart = false } = props;
  const [isLow, setIsLow] = useState(false);
  const hasWaiting = waitingCommandIds.length > 0;
  const hasStrip = hasWaiting && !isLow;
  // Also while the button is not there, so its coming and going moves nothing.
  const hasButtonRoom = hasWaiting && isLow;
  const areaRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const contentsRef = useRef<HTMLDivElement>(null);
  const positionRef = useRef(unopened(chatKey, sentCount));
  // The commands up to the one shown last, which may have been decided since.
  const passedCommandIds = useRef<string[]>([]);
  const [wayOut, setWayOut] = useState<ReturnType<typeof wayOutOf>>('none');
  const wasLatestShown = useRef(false);

  // After every render and before the browser paints, as the messages may just have arrived.
  useLayoutEffect(() => {
    const list = listRef.current;
    const area = areaRef.current;
    if (!list || !area) return;
    if (isTooLowForStrip(area) !== isLow) {
      if (hasWaiting && contentsRef.current) {
        keepPlaceBeforeStrip(list, contentsRef.current, positionRef.current);
      }
      // React draws again and comes back here before the browser paints. A chat is opened only then.
      setIsLow(!isLow);
      return;
    }
    if (positionRef.current.chatKey !== chatKey) {
      stopGlide(positionRef.current);
      positionRef.current = unopened(chatKey, sentCount, positionRef.current.heldBy);
    }
    const position = positionRef.current;
    position.linesChangedAt = linesChangedAt;
    if (contentsRef.current) {
      const hasChanged = hasStrip !== position.hasStrip || hasButtonRoom !== position.hasButtonRoom;
      if (position.isOpened && hasChanged) keepPlace(list, contentsRef.current, position);
      else keepPlaceInGrownView(list, contentsRef.current, position);
    }
    position.hasStrip = hasStrip;
    position.hasButtonRoom = hasButtonRoom;
    const hasSkip = list.querySelector(SKIP_PART) !== null;
    if (position.isOpened && hasSkip && !position.hasSkip) makeRoomForSkip(list, position);
    position.hasSkip = hasSkip;
    const hasNewPlace = pointList?.points && pointList.key !== position.pointListKey;
    // Not that of a failure: the list that takes its place still has to come.
    position.pointListKey = pointList?.points && pointList.key;
    if (sentCount > position.sentCount) {
      position.isOpened = true;
      position.leadsTo = undefined;
      // What was sent stands where the room was.
      if (contentsRef.current) contentsRef.current.style.minHeight = '';
      goToEnd(list, position);
    } else if (position.isOpened) {
      // Before later text grows the contents, a move the browser made is noted.
      noteScroll(list, position);
      if (hasNewPlace) goToPointList(list, position, pointList.isNew);
    } else {
      openAtLastSent(list, position);
      if (!position.isOpened && opensAtStart) openAt(0, list, position);
      // A meeting in which only Gengar has written stays at its start.
      if (!position.isOpened && hasNewPlace) goToPointList(list, position, false);
    }
    position.sentCount = sentCount;
    if (contentsRef.current) keepRoomAtEnd(list, contentsRef.current, position);
    setWayOut(wayOutOf(list, position));
    movePointListUnseen();
  });

  function movePointListUnseen() {
    const list = listRef.current;
    if (!list || !pointList?.isWaiting) return;
    if (canPointListMove(list, positionRef.current)) onPointListMove?.();
  }

  const movePointListAfterEvent = useEffectEvent(movePointListUnseen);

  // Before the browser paints, and before the list is moved for its new height.
  const drawStripForHeight = useEffectEvent(
    (area: HTMLElement, list: HTMLElement, contents: HTMLElement) => {
      const isLowNow = isTooLowForStrip(area);
      if (isLowNow === isLow) return;
      if (hasWaiting) keepPlaceBeforeStrip(list, contents, positionRef.current);
      flushSync(() => setIsLow(isLowNow));
    },
  );

  // Text that arrives changes the height of the contents; the keyboard changes that of the view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each chat has new contents to watch
  useEffect(() => {
    const list = listRef.current;
    const contents = contentsRef.current;
    const area = areaRef.current;
    if (!list || !contents || !area) return;
    const observer = new ResizeObserver(() => {
      drawStripForHeight(area, list, contents);
      const position = positionRef.current;
      keepPlaceInGrownView(list, contents, position);
      // The owner may have scrolled up and the event of it not yet arrived.
      noteScroll(list, position);
      // The first call comes with nothing changed, and must not move a list just opened.
      if (position.isFollowing && hasNewSize(list, position)) followNewSize(list, position);
      else goOnToPointList(list, position);
      rememberSize(list, position);
      keepRoomAtEnd(list, contents, position);
      noteMovedLines(list, position);
      setWayOut(wayOutOf(list, position));
      movePointListAfterEvent();
    });
    observer.observe(list);
    observer.observe(contents);
    // A size watcher tells in the same frame only of boxes deeper than the shallowest one it has just
    // told of, so the area is watched to hear of the list that the strip changes.
    observer.observe(area);
    // The room at the end can keep the contents as high as they were while a message in them grows.
    const watchMessages = () => {
      for (const message of contents.children) observer.observe(message);
    };
    watchMessages();
    const messages = new MutationObserver(watchMessages);
    messages.observe(contents, { childList: true });
    return () => {
      messages.disconnect();
      observer.disconnect();
    };
  }, [chatKey]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const listening = new AbortController();
    const { signal } = listening;
    const update = (change: (list: HTMLElement, position: Position) => void) => {
      // A hidden page is not told that its view grew.
      if (contentsRef.current) keepPlaceInGrownView(list, contentsRef.current, positionRef.current);
      change(list, positionRef.current);
      noteMovedLines(list, positionRef.current);
      setWayOut(wayOutOf(list, positionRef.current));
      movePointListAfterEvent();
    };
    followOwner(list, signal, {
      hold: (pointer) => update((_, position) => hold(list, position, pointer)),
      letGo: (pointer) => update((_, position) => letGo(list, position, pointer)),
      forgetTouchesBut: (down) => forgetTouchesBut(down, positionRef.current),
      takeOver: () => update(endGlideForOwner),
    });
    document.addEventListener('visibilitychange', () => update(settle), { signal });
    document.addEventListener(BROUGHT_INTO_VIEW, () => update(notePageScroll), { signal });
    list.addEventListener(
      HEIGHT_CHANGED,
      (event) => {
        const { detail: changes } = event as CustomEvent<HeightChange[]>;
        const contents = contentsRef.current;
        if (!contents) return;
        update((_, position) => keepPlaceUnder(changes, list, contents, position));
      },
      { signal },
    );
    // Only once a room too high is gone does it show whether the list is at its end again.
    const partClosed = () => {
      if (contentsRef.current) keepRoomAtEnd(list, contentsRef.current, positionRef.current);
      update(goOnAfterClosed);
    };
    // The step can be opened and closed by a key, which makes no click, and by an answer.
    document.addEventListener(ALWAYS_ALLOW_STEP_OPENED, () => update(stayAtOpened), { signal });
    document.addEventListener(
      ALWAYS_ALLOW_STEP_CLOSED,
      () => {
        // Any other list keeps its place, as with everything that gets lower by itself.
        const { isFollowing, followsOnceClosed } = positionRef.current;
        if (isFollowing || followsOnceClosed) partClosed();
      },
      { signal },
    );
    let isClosing = false;
    // Before React draws, when the button still tells what the press will do.
    document.addEventListener(
      'click',
      (event) => {
        const target = event.target as Element;
        isClosing = target.closest(CLOSES_A_PART) !== null;
        // A view that followed a fast reply would else go on, and no later press would count either.
        const { linesChangedAt: changedAt } = positionRef.current;
        const isTooSoon = changedAt !== undefined && isPressTooSoonAfter(changedAt.current);
        if (isTooSoon && target.closest('.point-list button')) update(stayAtOpened);
        const button = target.closest('.remembered-line button');
        // While it waits for an answer a press does nothing, here too.
        if (button?.getAttribute('aria-disabled') === 'true') return;
        positionRef.current.pressedLine = button?.closest('.remembered-line') ?? undefined;
        // Also for a press that comes too soon after the lines have moved: a list that followed a fast
        // reply would go on moving them, and no later press would count either.
        if (button) update(stayAtOpened);
      },
      { capture: true, signal },
    );
    // On the document this comes after React has drawn what was opened, and the button may be gone.
    document.addEventListener(
      'click',
      (event) => {
        if (!event.composedPath().includes(list)) return;
        if (!(event.target as Element).closest(OPENS_A_PART)) return;
        if (isClosing) partClosed();
        else update(stayAtOpened);
      },
      { signal },
    );
    return () => {
      listening.abort();
      stopGlide(positionRef.current);
    };
  }, []);

  function handleScroll() {
    const list = listRef.current;
    if (!list) return;
    const position = positionRef.current;
    if (contentsRef.current) keepPlaceInGrownView(list, contentsRef.current, position);
    const isOwn = placeOf(list) === position.movedItselfTo;
    position.movedItselfTo = undefined;
    if (!isOwn) position.pressedLine = undefined;
    noteScroll(list, position);
    // A list that follows scrolls itself.
    if (contentsRef.current && !position.isFollowing && !isOwn) {
      giveRoomBack(list, contentsRef.current, position);
    }
    setWayOut(wayOutOf(list, position));
    movePointListUnseen();
  }

  useLayoutEffect(() => {
    const list = listRef.current;
    const hasGone = wasLatestShown.current && wayOut !== 'to latest';
    wasLatestShown.current = wayOut === 'to latest';
    if (!hasGone || !list || !latestGoneAt) return;
    const hasPoints = list.querySelector('.point-list-button') !== null;
    if (!hasPoints || isPointListButtonAtLatest(list)) latestGoneAt.current = performance.now();
  }, [wayOut, latestGoneAt]);

  function goToLatest(event: MouseEvent) {
    const list = listRef.current;
    if (!list) return;
    // The button hides on this press and would take the focus with it. A tap on an iPhone leaves the
    // focus in the message box, where it keeps the keyboard open.
    if (document.activeElement === event.currentTarget) list.focus();
    positionRef.current.leadsTo = undefined;
    goToEnd(list, positionRef.current);
    setWayOut(wayOutOf(list, positionRef.current));
  }

  function lookBeforePointList(isAfterPress: boolean): PlacesBefore | null {
    const list = listRef.current;
    const position = positionRef.current;
    // Another chat has contents of its own.
    if (!list || !position.isOpened || position.chatKey !== chatKey) return null;
    noteScroll(list, position);
    const messages = placesInSight(list, '.messages-message > *');
    const pointListBefore = list.querySelector(POINT_LIST);
    const listTop = pointListBefore?.getBoundingClientRect().top;
    const hasFocus = pointListBefore?.contains(document.activeElement) ?? false;
    const shared = { listTop, hasFocus, isAfterPress };
    // A view that follows its end keeps its last message in place, and glides on from there.
    if (position.isFollowing && !isAfterPress) {
      return { parts: messages.reverse(), ...shared };
    }
    const parts = [...messages, ...placesInSight(list, PARTS_OF_POINT_LIST)];
    // What stands topmost is read first. A message under the last bit of the list comes before that.
    if (isAfterPress || fillsHalfTheView(list)) parts.sort((one, other) => one.top - other.top);
    // The owner has just pressed and reads the answer, while the list that it tells of comes.
    return { parts: [...placesInSight(list, WHY_NOT_SAVED), ...parts], ...shared };
  }

  // What is on screen stands still, whatever has moved it: also lines of the chat that changed in the
  // same draw, for which the list has scrolled already.
  function keepPlaceAtPointList(before: PlacesBefore, last: PointListPlace | undefined) {
    const list = listRef.current;
    const contents = contentsRef.current;
    const position = positionRef.current;
    if (!list || !contents) return;
    // The line of a save went with the focus in it.
    if (before.hasFocus && document.activeElement === document.body) {
      list.focus({ preventScroll: true });
    }
    const line = before.isAfterPress ? list.querySelector(SAVED_LINE) : null;
    // At its end too the view would else go on to the end of what has changed.
    if (before.isAfterPress) stayInPlace(position);
    // What a reply has left of its room stood under the points.
    if (line) contents.style.minHeight = '';
    const kept = before.parts.find(({ element }) => element.isConnected);
    let movedBy = 0;
    if (kept) movedBy = kept.element.getBoundingClientRect().top - kept.top;
    else if (line) movedBy = pixelsOutOfSight(line, list);
    const top = placeOf(list) + movedBy;
    // A finger on the list is not fought.
    if (Math.abs(movedBy) >= 1 && position.heldBy.size === 0) {
      scrollList(list, position, top);
      position.movedItselfTo = position.lastScrollTop;
    }
    if (before.isAfterPress) {
      // The browser may have moved a list that got lower.
      rememberPlace(list, position);
      position.movedItselfTo = position.lastScrollTop;
      // Where no text over it stands still, the line does while those of the memories come above it.
      const isTextInPlace = kept !== undefined && placeOf(list) >= top - 1;
      position.pressedLine = (!isTextInPlace && line) || undefined;
    }
    const [now] = placesInSight(list, POINT_LIST);
    const hasMoved =
      now &&
      before.listTop !== undefined &&
      Math.abs(now.top - before.listTop) >= MOVES_LINES_PIXELS;
    const hasNewPoints = last ? last.points !== pointList?.points : pointList?.isNew;
    // What stood under a reason that goes has moved too.
    const hasOtherAnswer = last?.afterPress !== pointList?.afterPress;
    if (hasMoved || hasNewPoints || hasOtherAnswer) noteLinesMoved(position);
  }

  function showWaitingCommand() {
    const list = listRef.current;
    if (!list) return;
    // The last one is followed by the first.
    const next = waitingCommandIds.find((id) => !passedCommandIds.current.includes(id));
    const id = next ?? waitingCommandIds[0];
    const card = waitingCardsOf(list).find(({ dataset }) => dataset.commandId === id);
    if (!id || !card) return;
    passedCommandIds.current = waitingCommandIds.slice(0, waitingCommandIds.indexOf(id) + 1);
    placeAtTop(frameOf(card), list, positionRef.current);
    // The ring answers a tap too, also when nothing has moved.
    card.focus({ preventScroll: true, focusVisible: true });
    // A second tap can come before the browser tells of the scroll.
    setWayOut(wayOutOf(list, positionRef.current));
  }

  const placeWithoutStrip = wayOut === 'to waiting command' ? 'floating' : 'nowhere';

  return (
    <div ref={areaRef} className="message-list-area" data-has-button-room={hasButtonRoom}>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls */}
      <div
        ref={listRef}
        className="message-list"
        role="group"
        aria-label="Messages"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard scrolls the list
        tabIndex={0}
        onScroll={handleScroll}
      >
        {/* Keyed by the chat, so that another chat's contents fade in. */}
        <div key={chatKey} ref={contentsRef} className="message-list-contents">
          {children}
        </div>
        <LineGrowth contentsRef={contentsRef} memories={memories} />
        <PointListMoves
          pointList={pointList}
          lookBefore={lookBeforePointList}
          onDrawn={keepPlaceAtPointList}
        />
      </div>
      <WaitingStrip
        place={hasStrip ? 'strip' : placeWithoutStrip}
        isAway={wayOut === 'to latest'}
        onShowWaiting={showWaitingCommand}
        onGoToLatest={goToLatest}
      />
    </div>
  );
}
