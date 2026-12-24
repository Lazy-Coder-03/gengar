import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { followVisibleHeight } from './app-height.ts';

class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
  scale = 1;

  change(values: Partial<{ height: number; offsetTop: number; scale: number }>, event = 'resize') {
    Object.assign(this, values);
    this.dispatchEvent(new Event(event));
  }
}

const root = document.documentElement;
let viewport: FakeViewport;
let stop: () => void;

function property(name: string): string {
  return root.style.getPropertyValue(name);
}

beforeEach(() => {
  viewport = new FakeViewport();
  vi.stubGlobal('visualViewport', viewport);
  vi.spyOn(root, 'clientHeight', 'get').mockReturnValue(800);
});

afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('the height and the top of the visible area are set at once', () => {
  viewport.height = 700;
  viewport.offsetTop = 30;
  stop = followVisibleHeight();
  expect(property('--app-height')).toBe('700px');
  expect(property('--app-top')).toBe('30px');
});

test('a resize changes the height', () => {
  stop = followVisibleHeight();
  viewport.change({ height: 500 });
  expect(property('--app-height')).toBe('500px');
});

test('a scroll of the visible area moves the top', () => {
  stop = followVisibleHeight();
  viewport.change({ offsetTop: 120 }, 'scroll');
  expect(property('--app-top')).toBe('120px');
});

test('nothing changes while the page is pinch zoomed', () => {
  stop = followVisibleHeight();
  viewport.change({ height: 400, offsetTop: 90, scale: 2 });
  expect(property('--app-height')).toBe('800px');
  expect(property('--app-top')).toBe('0px');
  expect(property('--safe-area-bottom')).toBe('');
});

test('the bottom safe area is dropped while the keyboard is open', () => {
  stop = followVisibleHeight();
  viewport.change({ height: 650 });
  expect(property('--safe-area-bottom')).toBe('0px');
  viewport.change({ height: 800 });
  expect(property('--safe-area-bottom')).toBe('');
});

test('a browser toolbar is not taken for the keyboard', () => {
  stop = followVisibleHeight();
  viewport.change({ height: 651 });
  expect(property('--safe-area-bottom')).toBe('');
});

test('without a visual viewport the height is the whole dynamic viewport', () => {
  vi.stubGlobal('visualViewport', null);
  stop = followVisibleHeight();
  expect(property('--app-height')).toBe('100dvh');
  stop();
  expect(property('--app-height')).toBe('');
});

test('stopping takes the properties away and stops following', () => {
  stop = followVisibleHeight();
  viewport.change({ height: 500 });
  stop();
  expect(property('--app-height')).toBe('');
  expect(property('--app-top')).toBe('');
  expect(property('--safe-area-bottom')).toBe('');
  viewport.change({ height: 400 });
  viewport.change({ offsetTop: 50 }, 'scroll');
  expect(property('--app-height')).toBe('');
  expect(property('--app-top')).toBe('');
});
