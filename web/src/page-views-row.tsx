import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import './page-views-row.css';

/** The two lists that share a page. */
export type PageView = 'reminders' | 'loops';

const VIEWS: { view: PageView; word: string }[] = [
  { view: 'reminders', word: 'Reminders' },
  { view: 'loops', word: 'Loops' },
];

type PageViewsRowProps = {
  view: PageView; // the one on show
  onOpenView?(view: PageView): void; // without it the browser follows the link itself
  isStaying: boolean; // the button, which leads to a form that is laid aside, stays in sight
  children?: ReactNode; // the button that adds to the list
};

/** Stands first over both lists, at the same place. */
export function PageViewsRow({ view, onOpenView, isStaying, children }: PageViewsRowProps) {
  function open(event: MouseEvent, opened: PageView) {
    // These ask the browser itself for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!onOpenView) return;
    event.preventDefault();
    onOpenView(opened);
  }

  return (
    <div className="all-memories-row page-views-row" data-stays={isStaying || undefined}>
      <div className="page-views">
        {VIEWS.map((one) => (
          <a
            key={one.view}
            href={`/${one.view}`}
            aria-current={one.view === view ? 'page' : undefined}
            data-word={one.word}
            onClick={(event) => open(event, one.view)}
          >
            {one.word}
          </a>
        ))}
      </div>
      {children && <div className="page-views-new">{children}</div>}
    </div>
  );
}

/**
 * For the app: whether the list on show came in the place of the other one, so that the row over it
 * stands still. `view` is undefined at any other place. `notePress` is for a press on a view, whose
 * link goes with its page: the same link of the other page then gets the focus.
 */
export function useViewSwitch(view: PageView | undefined) {
  const [shown, setShown] = useState({ view, isSwitched: false });
  if (shown.view !== view) {
    setShown({ view, isSwitched: shown.view !== undefined && view !== undefined });
  }
  const pressRef = useRef<{ showedRing: boolean }>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each step takes the focus once
  useEffect(() => {
    const press = pressRef.current;
    pressRef.current = undefined;
    if (!press) return;
    const link = document.querySelector<HTMLElement>('.page-views > a[aria-current="page"]');
    link?.focus({ preventScroll: true, focusVisible: press.showedRing });
  }, [view]);

  function notePress() {
    pressRef.current = { showedRing: document.activeElement?.matches(':focus-visible') === true };
  }

  return { isSwitched: shown.isSwitched, notePress };
}
