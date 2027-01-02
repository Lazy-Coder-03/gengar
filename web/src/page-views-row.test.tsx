import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { expect, test, vi } from 'vitest';
import { type PageView, PageViewsRow, useViewSwitch } from './page-views-row.tsx';

function link(name: string) {
  return screen.getByRole('link', { name });
}

test('two links, of which the view on show is the current page', () => {
  const { rerender } = render(
    <PageViewsRow view="reminders" isStaying={false} onOpenView={() => {}} />,
  );
  expect(screen.getAllByRole('link').map((one) => one.getAttribute('href'))).toEqual([
    '/reminders',
    '/loops',
  ]);
  expect(link('Reminders').getAttribute('aria-current')).toBe('page');
  expect(link('Loops').hasAttribute('aria-current')).toBe(false);
  rerender(<PageViewsRow view="loops" isStaying={false} onOpenView={() => {}} />);
  expect(link('Loops').getAttribute('aria-current')).toBe('page');
  expect(link('Reminders').hasAttribute('aria-current')).toBe(false);
});

test('a press opens the other view here, and one with a modifier key is for the browser', () => {
  const onOpenView = vi.fn();
  render(<PageViewsRow view="reminders" isStaying={false} onOpenView={onOpenView} />);
  const press = createEvent.click(link('Loops'));
  fireEvent(link('Loops'), press);
  expect(press.defaultPrevented).toBe(true);
  expect(onOpenView).toHaveBeenCalledExactlyOnceWith('loops');
  // jsdom follows no link, so the press is left to it.
  fireEvent.click(link('Loops'), { ctrlKey: true });
  expect(onOpenView).toHaveBeenCalledOnce();
});

test('the button of the view stands after the links, and can be left out', () => {
  const { rerender } = render(
    <PageViewsRow view="loops" isStaying={true} onOpenView={() => {}}>
      <button type="button">Go on</button>
    </PageViewsRow>,
  );
  const button = screen.getByRole('button');
  expect(link('Loops').compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(button.closest<HTMLElement>('.page-views-row')?.dataset.stays).toBe('true');
  rerender(<PageViewsRow view="loops" isStaying={false} onOpenView={() => {}} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(document.querySelector('.page-views-row [class]:empty')).toBeNull();
});

function Views({ view }: { view: PageView | undefined }) {
  const { isSwitched, notePress } = useViewSwitch(view);
  if (!view) return <p>Elsewhere</p>;
  return (
    <div className="memories-page" data-is-switched={isSwitched} key={view} tabIndex={-1}>
      <PageViewsRow view={view} isStaying={false} onOpenView={notePress} />
    </div>
  );
}

test('only a step from one view to the other is a switch, and a press keeps the focus', () => {
  const views = (view: PageView | undefined) => (
    <StrictMode>
      <Views view={view} />
    </StrictMode>
  );
  const { rerender } = render(views('reminders'));
  const isSwitched = () =>
    document.querySelector<HTMLElement>('.memories-page')?.dataset.isSwitched === 'true';
  expect(isSwitched()).toBe(false);
  link('Loops').focus();
  fireEvent.click(link('Loops'));
  rerender(views('loops'));
  expect(isSwitched()).toBe(true);
  expect(document.activeElement).toBe(link('Loops'));

  // By the browser's Back, which presses nothing.
  rerender(views('reminders'));
  expect(isSwitched()).toBe(true);
  expect(document.activeElement).toBe(document.body);
  rerender(views(undefined));
  rerender(views('reminders'));
  expect(isSwitched()).toBe(false);
});
