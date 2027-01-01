import { type MouseEvent, type RefObject, useLayoutEffect, useRef } from 'react';
import { isPressTooSoonAfter } from './press-pause.ts';

/** How far under the top of the region's contents each link and button stands. */
type Places = Map<string, number>;

/**
 * For what scrolls and is read anew while it is open. When a read has moved a link or a button, or
 * taken it away, a press was aimed at what stood there before. So for a moment only what kept its
 * place answers. Gives the handler for the clicks in the region, before they arrive.
 */
export function useRestAfterMove(regionRef: RefObject<HTMLElement | null>) {
  const places = useRef<Places>(new Map());
  // Each has its own time, since two answers can come within the moment.
  const movedAt = useRef(new Map<string, number>());

  // After each render, since any of them can bring what was read.
  useLayoutEffect(() => {
    if (!regionRef.current) return;
    const before = places.current;
    places.current = placesIn(regionRef.current);
    const hasKeptPlace = (name: string) => before.get(name) === places.current.get(name);
    if ([...before.keys()].every(hasKeptPlace)) return;
    for (const name of places.current.keys()) {
      if (!hasKeptPlace(name)) movedAt.current.set(name, performance.now());
    }
  });

  return (event: MouseEvent) => {
    const pressed = (event.target as Element).closest('a, button');
    const pressedMovedAt = pressed && movedAt.current.get(nameOf(pressed));
    if (typeof pressedMovedAt === 'number' && isPressTooSoonAfter(pressedMovedAt)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // What the press itself moves is no news of the next read.
    requestAnimationFrame(() => {
      if (regionRef.current) places.current = placesIn(regionRef.current);
    });
  };
}

function placesIn(region: HTMLElement): Places {
  const top = region.getBoundingClientRect().top - region.scrollTop;
  const pressable = [...region.querySelectorAll('a, button')];
  return new Map(
    pressable.map((one) => [nameOf(one), Math.round(one.getBoundingClientRect().top - top)]),
  );
}

/** A run keeps its address while its words change. */
function nameOf(pressable: Element): string {
  return pressable.getAttribute('href') ?? pressable.textContent ?? '';
}
