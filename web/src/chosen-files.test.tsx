import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChosenFiles } from './chosen-files.tsx';
import type { ChosenFile, SentFile } from './types.ts';

type Props = Parameters<typeof ChosenFiles>[0];

const drawImage = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom has no canvas.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ({ drawImage }) as never,
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  drawImage.mockClear();
});

function chosen(key: string, changes: Partial<ChosenFile> = {}): ChosenFile {
  return {
    key,
    name: `${key}.jpg`,
    state: 'getting-ready',
    canTryAgain: false,
    isNews: true,
    ...changes,
  };
}

function sent(id: string, mediaType = 'image/jpeg'): SentFile {
  return { id, name: `${id}.jpg`, mediaType, sizeBytes: 2_100_000 };
}

function there(key: string, changes: Partial<ChosenFile> = {}): ChosenFile {
  return chosen(key, { state: 'there', file: sent('7'), ...changes });
}

function failed(key: string, changes: Partial<ChosenFile> = {}): ChosenFile {
  return chosen(key, { state: 'failed', sentence: 'No answer from the server.', ...changes });
}

function renderFiles(files: ChosenFile[]) {
  const props: Props = {
    files,
    onRemove: vi.fn(),
    onTryAgain: vi.fn(),
    onLastRemoved: vi.fn(),
  };
  const view = render(<ChosenFiles {...props} />);
  return {
    props,
    container: view.container,
    change(next: ChosenFile[]) {
      view.rerender(<ChosenFiles {...props} files={next} />);
    },
  };
}

function rows() {
  return screen.queryAllByRole('listitem');
}

function remove(number: number, name: string) {
  return screen.getByRole('button', { name: `Remove file ${number}, ${name}` });
}

function closeRows() {
  act(() => vi.advanceTimersByTime(180));
}

test('a list named Files of this message', () => {
  renderFiles([chosen('a'), chosen('b')]);
  const list = screen.getByRole('list', { name: 'Files of this message' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  expect(rows()[0]?.textContent).toBe('a.jpga.jpgGetting readyRemove');
});

test('without files there is no list', () => {
  renderFiles([]);
  expect(screen.queryByRole('list')).toBeNull();
});

test("each state's second line", () => {
  const { change, container } = renderFiles([chosen('a')]);
  const line = () =>
    container.querySelector('.chosen-files-state, .chosen-files-failure')?.textContent;
  expect(line()).toBe('Getting ready');
  change([chosen('a', { state: 'on-its-way' })]);
  expect(line()).toBe('On its way');
  change([chosen('a', { state: 'on-its-way', percent: 40 })]);
  expect(line()).toBe('On its way, 40%');
  change([chosen('a', { state: 'being-checked' })]);
  expect(line()).toBe('Being checked');
  change([there('a')]);
  expect(line()).toBe('Picture, 2.1 MB');
  expect(container.querySelector('.chosen-files-size')?.textContent).toBe('2.1 MB');
  change([failed('a')]);
  expect(line()).toBe('a.jpg: No answer from the server.');
  const mark = container.querySelector('.chosen-files-failure svg');
  expect(mark?.getAttribute('aria-hidden')).toBe('true');
});

test('a name that turns the direction shows its code', () => {
  renderFiles([chosen('a', { name: 'gnp\u202E.exe' })]);
  expect(rows()[0]?.textContent).toContain('gnp[U+202E].exe');
  expect(remove(1, 'gnp[U+202E].exe')).toBeTruthy();
  const name = rows()[0]?.querySelector('.chosen-files-name');
  expect(name?.getAttribute('dir')).toBe('ltr');
});

test('a long name keeps its ending', () => {
  const { container } = renderFiles([chosen('a', { name: 'the apple tree in May_4211.jpg' })]);
  expect(container.querySelector('.chosen-files-name-start')?.textContent).toBe(
    'the apple tree in May_',
  );
  expect(container.querySelector('.chosen-files-name-end')?.textContent).toBe('4211.jpg');
});

test('the buttons are named by number and name', () => {
  const { props } = renderFiles([
    chosen('a', { name: 'IMG_4212.jpg' }),
    failed('b', { name: 'IMG_4212.jpg', canTryAgain: true }),
  ]);
  expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
    'Remove file 1, IMG_4212.jpg',
    'Try file 2 again, IMG_4212.jpg',
    'Remove file 2, IMG_4212.jpg',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Try file 2 again, IMG_4212.jpg' }));
  expect(props.onTryAgain).toHaveBeenCalledWith('b');
  fireEvent.click(remove(1, 'IMG_4212.jpg'));
  expect(props.onRemove).toHaveBeenCalledWith('a');
});

test('a failure is said once', () => {
  const { change } = renderFiles([chosen('a', { state: 'on-its-way', percent: 40 })]);
  // Percent and state words are not announced.
  expect(document.querySelector('[role="alert"], [role="status"], [aria-live]')).toBeNull();
  change([failed('a')]);
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe('a.jpg: No answer from the server.');
  expect(alert.querySelector('.visually-hidden')?.textContent).toBe('a.jpg: ');
  change([failed('a'), chosen('b')]);
  expect(screen.getAllByRole('alert')).toEqual([alert]);
});

test('a failure of a draft opened again is not an alert', () => {
  const { container } = renderFiles([failed('a', { isNews: false })]);
  expect(screen.queryByRole('alert')).toBeNull();
  const line = container.querySelector('.chosen-files-failure');
  expect(line?.textContent).toBe('No answer from the server.');
});

test('the focus after a removal', () => {
  const [a, b, c] = [chosen('a'), chosen('b'), chosen('c')];
  const { change, props } = renderFiles([a, b, c]);

  remove(2, 'b.jpg').focus();
  change([a, c]);
  expect(document.activeElement).toBe(remove(2, 'c.jpg'));
  closeRows();

  change([a]);
  expect(document.activeElement).toBe(remove(1, 'a.jpg'));
  closeRows();
  expect(props.onLastRemoved).not.toHaveBeenCalled();

  change([]);
  expect(props.onLastRemoved).toHaveBeenCalledTimes(1);
});

test('a row that goes without the focus moves no focus', () => {
  const [a, b] = [chosen('a'), chosen('b')];
  const { change, props } = renderFiles([a, b]);
  remove(1, 'a.jpg').focus();
  change([a]);
  expect(document.activeElement).toBe(remove(1, 'a.jpg'));
  closeRows();
  remove(1, 'a.jpg').blur();
  change([]);
  expect(props.onLastRemoved).not.toHaveBeenCalled();
});

test('a row stays where it was while it closes, and takes no press', () => {
  const [a, b, c] = [chosen('a'), chosen('b'), chosen('c')];
  const { change } = renderFiles([a, b, c]);
  change([a, c]);
  const items = document.querySelectorAll('.chosen-files-item');
  expect(items).toHaveLength(3);
  expect(items[1]?.hasAttribute('data-leaving')).toBe(true);
  expect(items[1]?.hasAttribute('inert')).toBe(true);
  act(() => vi.advanceTimersByTime(179));
  expect(rows()).toHaveLength(3);
  act(() => vi.advanceTimersByTime(1));
  expect(rows()).toHaveLength(2);
});

test('only a row added later grows', () => {
  const { change } = renderFiles([chosen('a')]);
  change([chosen('a'), chosen('b')]);
  const [first, second] = rows();
  expect(first?.hasAttribute('data-added')).toBe(false);
  expect(second?.hasAttribute('data-added')).toBe(true);
});

test('no press for 400 ms after a row closed', () => {
  const [a, b] = [chosen('a'), failed('b', { canTryAgain: true })];
  const { change, props } = renderFiles([a, b]);
  const pressBoth = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Try file 1 again, b.jpg' }));
    fireEvent.click(remove(1, 'b.jpg'));
  };
  change([b]);
  pressBoth();
  closeRows();
  act(() => vi.advanceTimersByTime(399));
  pressBoth();
  expect(props.onTryAgain).not.toHaveBeenCalled();
  expect(props.onRemove).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  pressBoth();
  expect(props.onTryAgain).toHaveBeenCalledTimes(1);
  expect(props.onRemove).toHaveBeenCalledTimes(1);
});

test('a held Enter presses only once', () => {
  renderFiles([chosen('a')]);
  expect(fireEvent.keyDown(remove(1, 'a.jpg'), { key: 'Enter', repeat: true })).toBe(false);
  expect(fireEvent.keyDown(remove(1, 'a.jpg'), { key: 'Enter' })).toBe(true);
});

test('a picture with a drawing shows a copy of it', () => {
  const drawing = document.createElement('canvas');
  drawing.width = 480;
  drawing.height = 360;
  const { container } = renderFiles([there('a', { drawing })]);
  const canvas = container.querySelector('canvas');
  expect(canvas).not.toBe(drawing);
  expect([canvas?.width, canvas?.height]).toEqual([480, 360]);
  expect(drawImage).toHaveBeenCalledWith(drawing, 0, 0);
  expect(container.querySelector('img')).toBeNull();
});

test('a picture without a drawing comes from the server', () => {
  const { container } = renderFiles([there('a')]);
  const image = container.querySelector('img') as HTMLImageElement;
  expect(image.getAttribute('src')).toBe('/api/files/7');
  expect(image.getAttribute('alt')).toBe('');
  expect(image.hasAttribute('data-loaded')).toBe(false);
  fireEvent.load(image);
  expect(image.hasAttribute('data-loaded')).toBe(true);
});

test('a picture that did not load leaves its square', () => {
  const { container } = renderFiles([there('a')]);
  fireEvent.error(container.querySelector('img') as HTMLImageElement);
  expect(container.querySelector('img')).toBeNull();
  expect(container.querySelector('.chosen-files-picture')).not.toBeNull();
});

test('a file that is no picture has no square', () => {
  const { container } = renderFiles([
    there('a', { file: sent('8', 'application/pdf') }),
    chosen('b'),
  ]);
  expect(container.querySelector('.chosen-files-picture')).toBeNull();
});

test('a later file that is there first moves no row', () => {
  const a = failed('a');
  const { change } = renderFiles([a, chosen('b', { state: 'on-its-way' })]);
  const list = screen.getByRole('list');
  const taken: Node[] = [];
  const changes = new MutationObserver(() => {});
  changes.observe(list, { childList: true, subtree: true });
  const alert = screen.getByRole('alert');

  change([there('b'), a]);

  for (const record of changes.takeRecords()) taken.push(...record.removedNodes);
  expect(taken).not.toContain(alert);
  expect(taken.filter((node) => (node as Element).tagName === 'LI')).toEqual([]);
  expect(rows().map((row) => row.querySelector('.chosen-files-name-end')?.textContent)).toEqual([
    'a.jpg',
    'b.jpg',
  ]);
  expect(remove(1, 'a.jpg')).toBeTruthy();
});

test('the whole name is read as one, the drawn parts are not', () => {
  const { container } = renderFiles([chosen('a', { name: 'the apple tree in May_4211.jpg' })]);
  const name = container.querySelector('.chosen-files-name');
  expect(name?.getAttribute('translate')).toBe('no');
  expect(name?.querySelector('.visually-hidden')?.textContent).toBe(
    'the apple tree in May_4211.jpg',
  );
  for (const part of ['.chosen-files-name-start', '.chosen-files-name-end']) {
    expect(name?.querySelector(part)?.getAttribute('aria-hidden')).toBe('true');
  }
});

test('a picture that is getting ready has its square', () => {
  const { container, change } = renderFiles([chosen('a', { isPicture: true })]);
  expect(container.querySelector('.chosen-files-picture')).not.toBeNull();
  // What the server found the file to be counts from then on.
  change([chosen('a', { isPicture: true, state: 'there', file: sent('7', 'text/plain') })]);
  expect(container.querySelector('.chosen-files-picture')).toBeNull();
});

test('the focus goes to Remove when the focused Try again goes', () => {
  const { change, props } = renderFiles([failed('a', { canTryAgain: true })]);
  screen.getByRole('button', { name: 'Try file 1 again, a.jpg' }).focus();
  change([chosen('a')]);
  expect(document.activeElement).toBe(remove(1, 'a.jpg'));
  // The second Enter of two removes nothing.
  fireEvent.click(remove(1, 'a.jpg'));
  expect(props.onRemove).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(400));
  fireEvent.click(remove(1, 'a.jpg'));
  expect(props.onRemove).toHaveBeenCalledWith('a');
});

test('the first row that stays, and any closing above it, have no gap above', () => {
  const [a, b, c, d] = [chosen('a'), chosen('b'), chosen('c'), chosen('d')];
  const { change } = renderFiles([a, b, c, d]);
  const first = () => rows().map((row) => row.hasAttribute('data-first'));
  expect(first()).toEqual([true, false, false, false]);
  change([c, d]);
  expect(document.querySelectorAll('[data-first]')).toHaveLength(3);
  closeRows();
  expect(first()).toEqual([true, false]);
  // With none that stays, the closing rows close without their gaps.
  change([]);
  expect(first()).toEqual([true, true]);
});

test('the ring goes along to Remove only where Try again showed it', () => {
  const { change } = renderFiles([failed('a', { canTryAgain: true })]);
  const tryAgain = screen.getByRole('button', { name: 'Try file 1 again, a.jpg' });
  tryAgain.focus();
  vi.spyOn(tryAgain, 'matches').mockReturnValue(true);
  const focus = vi.spyOn(remove(1, 'a.jpg'), 'focus');
  change([chosen('a')]);
  expect(focus).toHaveBeenCalledWith({ focusVisible: true });
});

test('a Try again that goes without the focus moves no focus', () => {
  const { change } = renderFiles([failed('a', { canTryAgain: true })]);
  change([chosen('a')]);
  expect(document.activeElement).toBe(document.body);
});

// The browser names no type for a photo without an ending, and the page finds it by its bytes.
test('a row with a drawing has its square, whatever type was claimed', () => {
  const drawing = document.createElement('canvas');
  const { container } = renderFiles([chosen('a', { state: 'on-its-way', drawing })]);
  expect(container.querySelector('.chosen-files-picture canvas')).not.toBeNull();
});
