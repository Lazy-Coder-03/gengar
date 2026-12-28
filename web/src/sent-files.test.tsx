import { fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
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

afterEach(() => {
  vi.restoreAllMocks();
});

function rows() {
  return within(screen.getByRole('list', { name: 'Files' })).getAllByRole('listitem');
}

function nameOf(row: HTMLElement) {
  const shown = within(row).queryByRole('img') ?? within(row).getByRole('link');
  return shown.getAttribute('alt') ?? shown.getAttribute('aria-label');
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
    'Picture tree.jpg',
    'Picture leaf.png',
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
