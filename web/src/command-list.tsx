import { type MouseEvent, memo, type RefObject, useLayoutEffect, useRef } from 'react';
import { type Command, type CommandName, NO_SUCH_COMMAND } from './commands.ts';
import './command-list.css';

type CommandListProps = {
  id: string;
  rows: Command[];
  markedName: CommandName | undefined;
  onPressRow(name: CommandName): void;
};

/** The id of a command's row, by which the field names the marked one. */
export function commandRowId(listId: string, name: CommandName): string {
  return `${listId}-${name}`;
}

/** The commands over the message box. The field keeps the focus and has the keys. */
export const CommandList = memo(function CommandList(props: CommandListProps) {
  const { id, rows, markedName, onPressRow } = props;
  const listRef = useRef<HTMLDivElement>(null);
  useRoomOverBox(listRef);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the marked row is read from the page
  useLayoutEffect(() => {
    if (listRef.current) keepMarkedInView(listRef.current);
  }, [rows, markedName]);

  // A press would take the focus from the field, which closes the list.
  function keepFocus(event: MouseEvent) {
    event.preventDefault();
  }

  return (
    <div
      ref={listRef}
      id={id}
      className="command-list"
      role="listbox"
      aria-label="Commands"
      tabIndex={-1}
      onMouseDown={keepFocus}
    >
      {rows.length === 0 && <p className="command-list-none">{NO_SUCH_COMMAND}</p>}
      {rows.map(({ name, words }) => (
        <button
          key={name}
          type="button"
          id={commandRowId(id, name)}
          className="command-list-row"
          role="option"
          aria-selected={name === markedName}
          aria-label={`/${name}, ${words}`}
          tabIndex={-1}
          onClick={() => onPressRow(name)}
        >
          <code className="command-list-name">/{name}</code>
          <span className="command-list-words">{words}</span>
        </button>
      ))}
    </div>
  );
});

// How high the list may be depends on where the box stands, which no stylesheet can ask for. The
// list's lower end is fixed to the box, so what lies between it and the top is the room.
function useRoomOverBox(listRef: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;

    function measure(measured: HTMLDivElement) {
      const visibleTop = window.visualViewport?.offsetTop ?? 0;
      const room = measured.getBoundingClientRect().bottom - visibleTop;
      measured.style.setProperty('--command-list-room', `${room}px`);
      keepMarkedInView(measured);
    }

    measure(list);
    // The box it is placed against, which a longer text or a notice makes higher.
    const sizes = new ResizeObserver(() => measure(list));
    sizes.observe(list.offsetParent ?? list);

    const listening = new AbortController();
    // The page moves along with the visible part in a listener of its own. By the next frame it has.
    const measureNextFrame = () => requestAnimationFrame(() => measure(list));
    const viewport = window.visualViewport;
    const { signal } = listening;
    viewport?.addEventListener('resize', measureNextFrame, { signal });
    viewport?.addEventListener('scroll', measureNextFrame, { signal });

    return () => {
      sizes.disconnect();
      listening.abort();
    };
  }, [listRef]);
}

// By hand, because `scrollIntoView` would also scroll the page, which never scrolls.
function keepMarkedInView(list: HTMLElement) {
  const marked = list.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!marked) return;
  // The list's padding, which the first and the last row keep.
  const padding = 4;
  const highest = marked.offsetTop - padding;
  const lowest = marked.offsetTop + marked.offsetHeight + padding - list.clientHeight;
  if (list.scrollTop < lowest) list.scrollTop = lowest;
  // Last, so that of a row higher than the list the start shows.
  if (list.scrollTop > highest) list.scrollTop = highest;
}
