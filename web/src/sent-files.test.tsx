import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Message } from './messages.tsx';
import { SentFiles } from './sent-files.tsx';
import type { SentFile } from './types.ts';

const tree: SentFile = { id: '7', name: 'tree.jpg', mediaType: 'image/jpeg', sizeBytes: 2_100_000 };
const leaf: SentFile = { id: '9', name: 'leaf.png', mediaType: 'image/png', sizeBytes: 48_000 };
const offer: SentFile = {
  id: '8',
  name: 'offer.pdf',
  mediaType: 'application/pdf',
  sizeBytes: 1_200_000,
};
const notes: SentFile = { id: '10', name: 'notes.txt', mediaType: 'text/plain', sizeBytes: 300 };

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
  };
  HTMLDialogElement.prototype.close = function hide() {
    this.open = false;
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function pass(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds));
}

function pictureButton(name: string) {
  return screen.getByRole('button', { name: `Open picture ${name}` });
}

function rows() {
  return within(screen.getByRole('list', { name: 'Files' })).getAllByRole('listitem');
}

function nameOf(row: HTMLElement) {
  const shown = within(row).queryByRole('button') ?? within(row).getByRole('link');
  return shown.getAttribute('aria-label');
}

/** jsdom draws nothing, so this tells what would be drawn. */
function watchDrawing() {
  const drawImage = vi.fn();
  const context = { drawImage } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  return drawImage;
}

function makeDrawing() {
  const drawing = document.createElement('canvas');
  drawing.width = 480;
  drawing.height = 360;
  return drawing;
}

test('pictures, files, then words', () => {
  render(
    // biome-ignore lint/a11y/useValidAriaRole: the role of a message, not an ARIA role
    <Message role="user">
      <SentFiles files={[tree, offer, leaf, notes]} />
      <p>Which one is it?</p>
    </Message>,
  );
  expect(rows().map(nameOf)).toEqual([
    'Open picture tree.jpg',
    'Open picture leaf.png',
    'Save offer.pdf, PDF, 1.2 MB',
    'Save notes.txt, Text, 300 bytes',
  ]);
  const parts = Array.from(screen.getByRole('article').children, ({ tagName }) => tagName);
  expect(parts).toEqual(['H2', 'UL', 'P']);
});

test('files alone have no empty line', () => {
  render(
    // biome-ignore lint/a11y/useValidAriaRole: the role of a message, not an ARIA role
    <Message role="user">
      <SentFiles files={[tree]} />
    </Message>,
  );
  expect(screen.getByRole('article').textContent).toBe('You');
  expect(screen.getByRole('article').lastElementChild).toBe(screen.getByRole('list'));
});

test('one picture has the large room, also beside another file', () => {
  const { rerender } = render(<SentFiles files={[tree, offer]} />);
  expect(rows().map((row) => row.hasAttribute('data-alone'))).toEqual([true, false]);
  rerender(<SentFiles files={[tree, leaf]} />);
  expect(rows().map((row) => row.hasAttribute('data-alone'))).toEqual([false, false]);
});

test('a picture comes from the server', () => {
  render(<SentFiles files={[tree]} drawingOf={() => undefined} />);
  const picture = screen.getByRole('img', { name: 'Picture tree.jpg' });
  expect(picture.tagName).toBe('IMG');
  expect(picture.getAttribute('src')).toBe('/api/files/7');
  expect(picture.getAttribute('loading')).toBe('lazy');
  expect(picture.hasAttribute('data-waiting')).toBe(true);

  fireEvent.load(picture);
  expect(picture.hasAttribute('data-waiting')).toBe(false);
});

test('a picture that did not load keeps its room', () => {
  render(<SentFiles files={[tree]} />);
  const [room] = rows();
  fireEvent.error(screen.getByRole('img'));

  expect(rows()).toEqual([room]);
  expect(room?.hasAttribute('data-alone')).toBe(true);
  expect(room?.textContent).toBe('Did not load');
  expect(screen.getByRole('img', { name: 'Picture tree.jpg, did not load' })).toBeTruthy();
  expect(pictureButton('tree.jpg, did not load')).toBeTruthy();
  expect(document.querySelector('img')).toBeNull();
});

test('a picture comes from the page’s drawing', () => {
  const drawImage = watchDrawing();
  const drawing = makeDrawing();
  render(
    <StrictMode>
      <SentFiles
        files={[tree, leaf]}
        drawingOf={(fileId) => (fileId === '7' ? drawing : undefined)}
      />
    </StrictMode>,
  );
  const copy = screen.getByRole<HTMLCanvasElement>('img', { name: 'Picture tree.jpg' });
  expect(copy.tagName).toBe('CANVAS');
  expect(copy).not.toBe(drawing);
  expect([copy.width, copy.height]).toEqual([480, 360]);
  expect(drawImage).toHaveBeenCalledWith(drawing, 0, 0);
  // Only the other one is asked for.
  const asked = Array.from(document.querySelectorAll('img'), (image) => image.getAttribute('src'));
  expect(asked).toEqual(['/api/files/9']);
});

test('a drawing that cannot be copied leaves the picture to the server', () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  render(<SentFiles files={[tree]} drawingOf={makeDrawing} />);
  expect(screen.getByRole('img').getAttribute('src')).toBe('/api/files/7');
});

test('a picture opens', () => {
  render(<SentFiles files={[tree, leaf]} drawingOf={makeDrawing} />);
  expect(screen.queryByRole('dialog')).toBeNull();

  fireEvent.click(pictureButton('leaf.png'));
  const view = screen.getByRole('dialog', { name: 'Picture leaf.png' });
  expect(view.parentElement).toBe(document.body);
  // From the server, also where the message shows the page's own drawing.
  const picture = within(view).getByRole('img', { name: 'Picture leaf.png' });
  expect(picture.tagName).toBe('IMG');
  expect(picture.getAttribute('src')).toBe('/api/files/9');
  expect(within(view).getByRole('button', { name: 'Close' })).toBe(document.activeElement);
});

test('a press on a picture saves nothing', () => {
  const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  render(<SentFiles files={[tree]} />);
  fireEvent.click(pictureButton('tree.jpg'));
  pass(400);
  expect(clicks).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog').querySelectorAll('a[download]')).toHaveLength(1);
});

test('the focus returns to the picture', () => {
  render(<SentFiles files={[tree, leaf]} />);
  const button = pictureButton('leaf.png');
  const focus = vi.spyOn(button, 'focus');
  // As in Safari, which gives a pressed button no focus.
  fireEvent.click(button);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  pass(400);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(button);
});

test('a picture opens again as new, after one that did not load in the view', () => {
  render(<SentFiles files={[tree]} />);
  fireEvent.click(pictureButton('tree.jpg'));
  fireEvent.error(within(screen.getByRole('dialog')).getByRole('img'));
  pass(400);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  pass(400);

  fireEvent.click(pictureButton('tree.jpg'));
  const picture = within(screen.getByRole('dialog')).getByRole('img');
  expect(picture.getAttribute('src')).toBe('/api/files/7');
  expect(document.querySelectorAll('dialog')).toHaveLength(1);
});

test('a picture that did not load in the chat is asked for again when opened', () => {
  render(<SentFiles files={[tree]} />);
  fireEvent.error(screen.getByRole('img'));
  fireEvent.click(pictureButton('tree.jpg, did not load'));
  const picture = within(screen.getByRole('dialog')).getByRole('img');
  expect(picture.getAttribute('src')).toBe('/api/files/7');
});

test('the focus goes to the messages when the chat leaves while the view is open', () => {
  const list = (isShown: boolean) => (
    <div className="message-list" tabIndex={-1}>
      {isShown && <SentFiles files={[tree]} />}
    </div>
  );
  const { rerender } = render(list(true));
  fireEvent.click(pictureButton('tree.jpg'));
  rerender(list(false));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(document.querySelector('.message-list'));
});

test('a picture that loads in the view is asked for again by its message, once', () => {
  render(<SentFiles files={[tree, leaf]} />);
  const [first, second] = screen.getAllByRole('img');
  if (!first || !second) throw new Error('A picture is missing');
  fireEvent.error(first);
  fireEvent.error(second);
  fireEvent.click(pictureButton('tree.jpg, did not load'));
  fireEvent.load(within(screen.getByRole('dialog')).getByRole('img'));
  pass(400);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));

  const again = within(pictureButton('tree.jpg')).getByRole('img');
  expect(again.getAttribute('src')).toBe('/api/files/7');
  expect(again.tagName).toBe('IMG');
  // The other one was not seen.
  expect(pictureButton('leaf.png, did not load')).toBeTruthy();

  fireEvent.error(again);
  expect(pictureButton('tree.jpg, did not load')).toBeTruthy();
});

test('a file is saved under its name', () => {
  const name = 'plan for the kitchen, second version, with prices.pdf';
  render(<SentFiles files={[{ ...offer, name }]} />);
  const link = screen.getByRole('link', { name: `Save ${name}, PDF, 1.2 MB` });
  expect(link.getAttribute('href')).toBe('/api/files/8');
  expect(link.getAttribute('download')).toBe(name);
  expect(link.textContent).toContain('PDF, 1.2\u00a0MBSave');
});

test('a name stands whole for a screen reader, and is drawn in two parts', () => {
  render(<SentFiles files={[{ ...offer, name: 'plan with prices.pdf' }]} />);
  const [whole, start, end] = document.querySelector('.sent-files-name')?.children ?? [];
  expect(whole?.className).toBe('visually-hidden');
  expect(whole?.textContent).toBe('plan with prices.pdf');
  expect(start?.textContent).toBe('plan with pr');
  expect(end?.textContent).toBe('ices.pdf');
  expect([start, end].map((part) => part?.getAttribute('aria-hidden'))).toEqual(['true', 'true']);
  expect(document.querySelector('.sent-files-name')?.getAttribute('translate')).toBe('no');
});

test('a name that turns the direction shows its code', () => {
  const name = 'invoice\u202Egnp.pdf';
  render(
    <SentFiles
      files={[
        { ...offer, name },
        { ...tree, name: 'a\u202Egpj.jpg' },
      ]}
    />,
  );
  const link = screen.getByRole('link', { name: 'Save invoice[U+202E]gnp.pdf, PDF, 1.2 MB' });
  expect(link.querySelector('.sent-files-name > *')?.textContent).toBe('invoice[U+202E]gnp.pdf');
  expect(link.getAttribute('download')).toBe(name);
  expect(screen.getByRole('img', { name: 'Picture a[U+202E]gpj.jpg' })).toBeTruthy();
});

test('a name is only ever text', () => {
  const name = '../<img src=x onerror=alert(1)>?a=1#b.txt';
  render(<SentFiles files={[{ ...notes, name }]} />);
  expect(screen.getByRole('link').getAttribute('href')).toBe('/api/files/10');
  expect(document.querySelector('.sent-files-name > *')?.textContent).toBe(name);
  expect(document.querySelector('img')).toBeNull();
});
