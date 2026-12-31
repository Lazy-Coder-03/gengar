import { type MouseEvent, useLayoutEffect, useRef } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { type Choice, wordsOfPlace } from './map-choice.ts';
import type { MemoryRow } from './memories-types.ts';
import {
  type Known,
  MemoryPin,
  type Pinning,
  strengthOrPinRemoved,
  useMemoryPin,
} from './memory-pin.tsx';
import { MemoryText } from './memory-text.tsx';
import { isPressTooSoonAfter } from './press-pause.ts';
import { NAMED_CHARACTERS } from './remembered-line.tsx';
import { withCodes } from './shown-characters.ts';
import { cutAfter } from './step-words.ts';
import './map-strip.css';

/** The chosen memory as it was read last, and where it stands. Without a place once it is gone. */
export type ShownMemory = { memory: MemoryRow; choice: Choice | undefined };

type MapStripProps = {
  shown: ShownMemory | undefined; // nothing while nothing is chosen
  isLoading: boolean;
  cutSentence?: string; // where the map has not all of them
  leftPinWords?: string; // of a pin that failed after its memory was left
  pinning: Pinning;
  onPrevious(): void;
  onNext(): void;
  onOpenMemory(memoryId: string): void;
};

/** What stands under the map: which memory is chosen, and what can be done with it. */
export function MapStrip({ shown, leftPinWords, pinning, ...props }: MapStripProps) {
  // Each memory starts without what came of an earlier press on its pin.
  const placeId = shown?.memory.placeId;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div className="map-strip" role="group" aria-label="Chosen memory" inert={props.isLoading}>
      <div
        className="map-strip-resting"
        aria-hidden={shown !== undefined || leftPinWords !== undefined}
      >
        <p>Tap a dot to read it, or press Next.</p>
        <p className="map-strip-key">
          Close, large and violet is strong. Far, small and grey is faint. A hole marks a pinned
          one.
        </p>
        {props.cutSentence && <p>{props.cutSentence}</p>}
        <p className="visually-hidden">The list has the same memories.</p>
      </div>
      {shown && (
        <Words
          key={`words ${placeId}`}
          {...shown}
          pinning={pinning}
          hasLeftPinWords={leftPinWords !== undefined}
        />
      )}
      {leftPinWords !== undefined && (
        <div className="memory-pin-notice map-strip-left-pin">
          <p className="chat-list-failure-line">
            <AlertMark />
            <span>{leftPinWords}</span>
          </p>
        </div>
      )}
      <div className="map-strip-steps">
        <button
          type="button"
          className="map-strip-button"
          aria-disabled={!shown}
          onClick={shown && props.onPrevious}
        >
          Previous
        </button>
        <button type="button" className="map-strip-button" onClick={props.onNext}>
          Next
        </button>
      </div>
      {shown ? (
        <Acts
          key={`acts ${placeId}`}
          {...shown}
          pinning={pinning}
          onOpenMemory={props.onOpenMemory}
        />
      ) : (
        <>
          <button
            type="button"
            className="memory-pin map-strip-button"
            aria-disabled="true"
            data-is-unchosen="true"
          >
            Pin
          </button>
          <button
            type="button"
            className="quiet-button map-strip-open"
            aria-disabled="true"
            data-is-unchosen="true"
          >
            Open
          </button>
        </>
      )}
    </div>
  );
}

/** Such as `Pinned, strong, decision.` */
export function factsOf(memory: Known): string {
  const word = strengthOrPinRemoved(memory);
  return `${word === 'Pinned' ? 'Pinned, strong' : word}, ${memory.kind}.`;
}

type ChosenProps = ShownMemory & { pinning: Pinning };

function Words({
  memory: read,
  choice,
  pinning,
  hasLeftPinWords,
}: ChosenProps & { hasLeftPinWords: boolean }) {
  const { known, outcome } = useMemoryPin(pinning.pins, read.id);
  // What came of the press on its pin stands in the place of the words.
  if (!choice || outcome?.kind === 'deleted' || outcome?.kind === 'login-ended') return null;
  const memory = { ...read, ...known };
  const hasNotice = hasLeftPinWords || (outcome !== undefined && outcome.kind !== 'done');
  const facts = factsOf(memory);
  return (
    <>
      {!hasNotice && (
        <p className="map-strip-facts">
          <span>
            {memory.isPinned && <strong>Pinned</strong>}
            {memory.isPinned ? facts.slice('Pinned'.length) : facts}
          </span>{' '}
          <MemoryText text={wordsOfPlace(choice)} />
        </p>
      )}
      <p className="map-strip-memory">
        <MemoryText text={memory.text} />
      </p>
    </>
  );
}

function Acts({
  memory: read,
  choice,
  pinning,
  onOpenMemory,
}: ChosenProps & Pick<MapStripProps, 'onOpenMemory'>) {
  const pin = useMemoryPin(pinning.pins, read.id);
  const memory = { ...read, ...pin.known };
  const isGone = !choice || pin.outcome?.kind === 'deleted';
  const shownAtRef = useRef(Number.NEGATIVE_INFINITY);
  // The press can still be meant for the memory that was chosen before.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each memory is noted once
  useLayoutEffect(() => {
    shownAtRef.current = performance.now();
  }, [memory.id]);

  function open(event: MouseEvent) {
    if (isPressTooSoonAfter(shownAtRef.current) || pin.refusePressTooSoon()) {
      event.preventDefault();
      return;
    }
    // A press with a modifier key asks the browser for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpenMemory(memory.id);
  }

  return (
    <>
      <MemoryPin memory={memory} pin={pin} pinning={pinning} className="map-strip-button" />
      {!isGone && (
        // The focus can come here while the Enter that brought it is still held.
        <a
          className="quiet-button map-strip-open"
          href={`/memories/${memory.id}`}
          aria-label={`Open ${cutAfter(withCodes(memory.text), NAMED_CHARACTERS)}`}
          onClick={open}
          onKeyDown={ignoreHeldEnter}
        >
          Open
        </a>
      )}
    </>
  );
}
