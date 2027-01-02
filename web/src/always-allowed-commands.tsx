import {
  type ReactNode,
  type RefObject,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AlertMark } from './alert-mark.tsx';
import { WHERE_ALWAYS_ALLOWED } from './always-allow-step.tsx';
import { ignoreHeldEnter, LoadFailure, SkeletonRows, shownDate } from './chat-list-rows.tsx';
import { CommandBox } from './command-box.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { withCodes } from './shown-characters.ts';
import { cutAfter } from './step-words.ts';
import type { AlwaysAllowedCommand } from './types.ts';
import type { AlwaysAllowedList, Removal } from './use-always-allowed-commands.ts';
import { bringIntoView } from './use-counted-press.ts';
import './always-allowed-commands.css';
import { useNewDay } from './use-new-day.ts';

const NAMED_CHARACTERS = 80;

/**
 * Where a part that leaves the view had the focus, the next entry's Remove gets it, else the one
 * before, else the heading, with the ring only when the old one showed it.
 */
function useFocusAfterRemoval(commands: AlwaysAllowedCommand[]) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const drawnIdsRef = useRef<string[]>([]);
  const lostRef = useRef<{ id: string; showedRing: boolean }>(null);

  // React runs what this returns while the part is still in the page.
  const rememberFocusOnRemoval = useCallback((part: HTMLElement | null) => {
    if (!part) return;
    return () => {
      const focused = document.activeElement;
      if (!focused || !part.contains(focused)) return;
      const showedRing = focused.matches(':focus-visible');
      // Try again is in no entry, so the heading takes its focus.
      lostRef.current = { id: part.dataset.entryId ?? '', showedRing };
    };
  }, []);

  useLayoutEffect(() => {
    const lost = lostRef.current;
    const drawnIds = drawnIdsRef.current;
    lostRef.current = null;
    drawnIdsRef.current = commands.map(({ id }) => id);
    // A removed part leaves the focus on the body. React's development mode also runs this for a
    // part that stays, and then the focus has not moved.
    if (!lost || document.activeElement !== document.body) return;
    const place = drawnIds.indexOf(lost.id);
    const nearestFirst = [...drawnIds.slice(place + 1), ...drawnIds.slice(0, place + 1).reverse()];
    const nextId = nearestFirst.find((id) => drawnIdsRef.current.includes(id));
    const remove = headingRef.current?.parentElement?.querySelector<HTMLElement>(
      `[data-entry-id="${nextId}"] .always-allowed-commands-remove`,
    );
    (remove ?? headingRef.current)?.focus({ focusVisible: lost.showedRing });
  });

  return { headingRef, rememberFocusOnRemoval };
}

type EntryProps = {
  entry: AlwaysAllowedCommand;
  isRemoving: boolean;
  failure: string | undefined;
  isCommandWhole: boolean;
  onShowWholeCommand(): void;
  onRemove(): void;
};

function Entry({ entry, isRemoving, failure, ...props }: EntryProps) {
  const word = isRemoving ? 'Removing' : 'Remove';
  return (
    <>
      <CommandBox
        command={entry.command}
        mostLines={3}
        isWhole={props.isCommandWhole}
        onShowWhole={props.onShowWholeCommand}
        onCutChange={() => {}}
      />
      <div className="always-allowed-commands-row">
        <span className="always-allowed-commands-added">
          Added <time dateTime={entry.createdAt}>{shownDate(entry.createdAt)}</time>
        </span>
        <button
          type="button"
          className="quiet-button always-allowed-commands-remove"
          aria-disabled={isRemoving}
          aria-label={`${word} ${cutAfter(withCodes(entry.command), NAMED_CHARACTERS)}`}
          onClick={props.onRemove}
          // The focus moves on to the next Remove, which a held Enter would press too.
          onKeyDown={ignoreHeldEnter}
        >
          {word}
        </button>
      </div>
      {/* The status line says it. */}
      {failure !== undefined && (
        <p ref={bringIntoView} className="chat-list-failure-line always-allowed-commands-failure">
          <AlertMark />
          <span>{failure}</span>
        </p>
      )}
    </>
  );
}

function failureOf(removal: Removal | undefined): string | undefined {
  return removal?.phase === 'failed' ? removal.sentence : undefined;
}

type AlwaysAllowedCommandsProps = {
  list: AlwaysAllowedList;
  // While the page loads anew for a login, no failure is told.
  isReloading: boolean;
  backRef: RefObject<HTMLButtonElement | null>;
  onBack(): void;
  // What else the panel tells a screen reader. It stands inside, or the drawer could scroll to it.
  children?: ReactNode;
};

/** What runs without asking, in the place of the chat list, and the way to take it back. */
export function AlwaysAllowedCommands(props: AlwaysAllowedCommandsProps) {
  const { list, isReloading, backRef, onBack } = props;
  const { commands, removals, said } = list;
  const headingId = useId();
  const [wholeIds, setWholeIds] = useState<string[]>([]);
  // A view that opens later does not say again what was said before.
  const [countAtOpening] = useState(said.count);
  useNewDay();
  const { headingRef, rememberFocusOnRemoval } = useFocusAfterRemoval(commands);

  const hasFailed = list.status === 'failed' && !isReloading;
  const isLoading = list.status !== 'loaded' && !hasFailed;
  const isSpoken = said.count !== countAtOpening && !isReloading;
  const entries = commands.map((entry) => {
    const removal = removals[entry.id];
    const isRemoving = removal !== undefined && (removal.phase === 'removing' || isReloading);
    return { entry, isRemoving, failure: isRemoving ? undefined : failureOf(removal) };
  });

  // Whatever changes this can put another Remove under a finger.
  const places = JSON.stringify([
    wholeIds,
    entries.map(({ entry, failure }) => [entry.id, failure]),
  ]);
  const placesChangedAt = useRef(Number.POSITIVE_INFINITY);
  // A long command can take longer than the pause to be drawn. Until the picture shows the change no
  // press counts, and the pause runs from there: the timer runs after the frame was painted.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the time is that of the change
  useLayoutEffect(() => {
    placesChangedAt.current = Number.POSITIVE_INFINITY;
    let timer: number | undefined;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        placesChangedAt.current = performance.now();
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [places]);

  function remove(id: string) {
    // While the page loads anew, a removal that failed is drawn as one that is still on its way.
    if (isReloading || isPressTooSoonAfter(placesChangedAt.current)) return;
    void list.remove(id);
  }

  function retry() {
    // Try again leaves while the list loads, and would take the focus with it.
    backRef.current?.focus();
    void list.read();
  }

  return (
    <section className="chat-list" aria-labelledby={headingId}>
      <button
        ref={backRef}
        type="button"
        className="chat-list-back"
        onClick={onBack}
        onKeyDown={ignoreHeldEnter}
      >
        Back
      </button>
      <h2 ref={headingRef} id={headingId} className="chat-list-heading" tabIndex={-1}>
        Always allowed commands
      </h2>
      <div className="always-allowed-commands-box">
        {((isLoading && !list.isKnownEmpty) || entries.length > 0) && (
          <p className="always-allowed-commands-introduction">
            These run without asking, {WHERE_ALWAYS_ALLOWED}.
          </p>
        )}
        {isLoading && <SkeletonRows />}
        {hasFailed && (
          <div ref={rememberFocusOnRemoval}>
            <LoadFailure sentence="The list did not load." onRetry={retry} />
          </div>
        )}
        {list.status === 'loaded' && entries.length === 0 && (
          <p className="chat-list-empty">
            No command is always allowed. You can choose it on the card of a waiting command.
          </p>
        )}
        {entries.length > 0 && (
          <ul className="always-allowed-commands-list">
            {entries.map(({ entry, isRemoving, failure }) => (
              <li
                key={entry.id}
                ref={rememberFocusOnRemoval}
                className="always-allowed-commands-entry"
                data-entry-id={entry.id}
              >
                <Entry
                  entry={entry}
                  isRemoving={isRemoving}
                  failure={failure}
                  isCommandWhole={wholeIds.includes(entry.id)}
                  onShowWholeCommand={() => setWholeIds([...wholeIds, entry.id])}
                  onRemove={() => remove(entry.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="visually-hidden" role="status">
        {isSpoken && <span key={said.count}>{said.words}</span>}
      </p>
      {props.children}
    </section>
  );
}
