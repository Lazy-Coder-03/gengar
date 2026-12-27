import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PictureView } from './picture-view.tsx';
import type { SentFile } from './types.ts';

const tree: SentFile = { id: '7', name: 'tree.jpg', mediaType: 'image/jpeg', sizeBytes: 2_100_000 };

const onClose = vi.fn();
const onLoaded = vi.fn();

// A dialog remembers its last change, so each test starts later than any one before it ended.
const LONGER_THAN_A_TEST = 60_000;
let testCount = 0;

// jsdom has no modal dialog: these do what the browser does that the view relies on.
beforeEach(() => {
  vi.useFakeTimers();
  testCount += 1;
  vi.advanceTimersByTime(testCount * LONGER_THAN_A_TEST);
  HTMLDialogElement.prototype.showModal = function show() {
    this.open = true;
    // As a browser, on the first that takes the focus.
    this.querySelector<HTMLElement>('a[href], button')?.focus();
  };
  HTMLDialogElement.prototype.close = function hide() {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

function pass(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function openView(file: SentFile = tree) {
  render(
    <PictureView
      file={file}
      open
      focusAfterClose={() => null}
      onLoaded={onLoaded}
      onClose={onClose}
    />,
    { wrapper: StrictMode },
  );
}

function picture() {
  return screen.getByRole('img');
}

test('named by the picture', () => {
  openView();
  const view = screen.getByRole('dialog', { name: 'Picture tree.jpg' });
  expect([...view.classList]).toEqual(['chat-dialog', 'picture-view']);
  expect(view.querySelector('.picture-view-name > *')?.textContent).toBe('tree.jpg');
  expect(picture().getAttribute('src')).toBe('/api/files/7');
  expect(picture().getAttribute('alt')).toBe('Picture tree.jpg');
  expect(picture().hasAttribute('loading')).toBe(false);
});

test('a long name stands whole for a screen reader, and keeps its end in a part of its own', () => {
  openView({ ...tree, name: 'the fence behind the shed.jpg' });
  const [whole, start, end] = document.querySelector('.picture-view-name')?.children ?? [];
  expect(whole?.className).toBe('visually-hidden');
  expect(whole?.textContent).toBe('the fence behind the shed.jpg');
  expect(start?.textContent).toBe('the fence behind the ');
  expect(end?.textContent).toBe('shed.jpg');
  expect([start, end].map((part) => part?.getAttribute('aria-hidden'))).toEqual(['true', 'true']);
});

test('it tells when its picture has loaded', () => {
  openView();
  expect(onLoaded).not.toHaveBeenCalled();
  fireEvent.load(picture());
  expect(onLoaded).toHaveBeenCalledTimes(1);
});

test('the focus starts on Close', () => {
  openView();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
});

test('Close closes it, and so does the browser on Escape', () => {
  openView();
  pass(400);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(onClose).toHaveBeenCalledTimes(1);

  const view = screen.getByRole<HTMLDialogElement>('dialog');
  view.close();
  fireEvent(view, new Event('close'));
  expect(onClose).toHaveBeenCalledTimes(2);
});

test('Loading after 300 ms', () => {
  openView();
  pass(299);
  expect(screen.queryByText('Loading')).toBeNull();
  expect(picture().hasAttribute('data-waiting')).toBe(true);
  pass(1);
  expect(screen.getByText('Loading')).toBeTruthy();

  fireEvent.load(picture());
  expect(screen.queryByText('Loading')).toBeNull();
  expect(picture().hasAttribute('data-waiting')).toBe(false);
});

test('a picture that is there at once shows no word', () => {
  openView();
  fireEvent.load(picture());
  pass(300);
  expect(screen.queryByText('Loading')).toBeNull();
});

test('a picture that did not load can be tried again', () => {
  openView();
  const first = picture();
  fireEvent.error(first);
  expect(screen.getByRole('alert').textContent).toBe('This picture did not load.');
  expect(screen.getByRole('alert').querySelector('svg')).toBeTruthy();
  expect(screen.queryByRole('img')).toBeNull();

  pass(400);
  const tryAgain = screen.getByRole('button', { name: 'Try again' });
  tryAgain.focus();
  fireEvent.click(tryAgain);
  // A new element, which asks again.
  expect(picture()).not.toBe(first);
  expect(picture().getAttribute('src')).toBe('/api/files/7');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));

  // The wait for the word begins again.
  expect(screen.queryByText('Loading')).toBeNull();
  pass(300);
  expect(screen.getByText('Loading')).toBeTruthy();
});

test('Save carries the stored name', () => {
  const name = 'holiday\u202Egpj.jpg';
  openView({ ...tree, name });
  const save = screen.getByRole('link', { name: 'Save' });
  expect(save.getAttribute('href')).toBe('/api/files/7');
  expect(save.getAttribute('download')).toBe(name);
  // What is drawn and read shows the character that turns the direction as its code.
  expect(screen.getByRole('dialog', { name: 'Picture holiday[U+202E]gpj.jpg' })).toBeTruthy();
  const drawnName = document.querySelector('.picture-view-name > *');
  expect(drawnName?.textContent).toBe('holiday[U+202E]gpj.jpg');
  const drawnParts = document.querySelectorAll('.picture-view-name > [aria-hidden]');
  expect(Array.from(drawnParts, (part) => part.textContent).join('')).toBe(
    'holiday[U+202E]gpj.jpg',
  );
});
