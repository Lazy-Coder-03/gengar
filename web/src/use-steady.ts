import { useInsertionEffect, useRef, useState } from 'react';

type Handlers = Record<string, (...given: never[]) => unknown>;

/**
 * The same functions at every render, each of which calls the newest one of its name. For what a
 * part drawn with `memo` calls on a press or in an effect, never while it draws.
 */
export function useSteady<Given extends Handlers>(handlers: Given): Given {
  const newest = useRef(handlers);
  // Before the layout effects of every part of the page, which may call one.
  useInsertionEffect(() => {
    newest.current = handlers;
  });
  const [steady] = useState(() => {
    const callsNewest = (name: string) => [
      name,
      (...given: never[]) => newest.current[name]?.(...given),
    ];
    return Object.fromEntries(Object.keys(handlers).map(callsNewest)) as Given;
  });
  return steady;
}
