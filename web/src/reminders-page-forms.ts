import { useLayoutEffect, useRef, useState } from 'react';
import type { LoopsPlace, RemindersPlace } from './chat-address.ts';
import type { PressResult } from './reminder-row-presses.ts';
import type { Reminder } from './reminders-types.ts';

/** Where a page can be while a form of it is open or laid aside. */
type PagePlace = RemindersPlace | LoopsPlace;

/** What `useForms` keeps of any form. */
type KeptForm = {
  key: string;
  place: PagePlace; // where it is in sight
  isTouched?: boolean; // something was changed in it or sent from it
};

/** In the place of the list, until it is closed or another address is opened. */
export type OpenForm = KeptForm & {
  key: string; // of the reminder to edit, or of the one new one
  place: RemindersPlace; // where it is in sight
  reminder?: Reminder; // the one to edit
  scrollTop: number; // of the list
  pressNumber: number; // what comes of it after Back is told under this one
};

/**
 * The form in sight, and those that a step to another place has laid aside. These stay unseen with what
 * was typed in them, until the same form is opened again. One in which nothing was changed is dropped.
 */
export function useForms<Form extends KeptForm>(place: PagePlace) {
  const [state, setState] = useState({ place, forms: [] as Form[] });
  let { forms } = state;
  if (state.place !== place) {
    forms = forms.filter((one) => one.place !== state.place || one.isTouched);
    setState({ place, forms });
  }
  // For an answer that comes after later steps.
  const latestRef = useRef({ place, forms });
  useLayoutEffect(() => {
    latestRef.current = { place, forms };
  });

  function drop(key: string) {
    setState((before) => ({ ...before, forms: before.forms.filter((one) => one.key !== key) }));
  }

  return {
    forms,
    formInSight: forms.find((one) => one.place === place),
    /** Brings back the one that was laid aside, where there is one. */
    open(form: Form) {
      setState((before) => {
        const others = before.forms.filter(({ key }) => key !== form.key);
        const isTouched = before.forms.find(({ key }) => key === form.key)?.isTouched;
        return { ...before, forms: [...others, { ...form, isTouched }] };
      });
    },
    noteTouched(key: string, isTouched: boolean) {
      setState((before) => ({
        ...before,
        forms: before.forms.map((one) => (one.key === key ? { ...one, isTouched } : one)),
      }));
    },
    drop,
    /** The place where the form is in sight now, if it is. */
    placeInSight(key: string): PagePlace | undefined {
      const { place: placeNow, forms: formsNow } = latestRef.current;
      return formsNow.some((one) => one.key === key && one.place === placeNow)
        ? placeNow
        : undefined;
    },
  };
}

/**
 * What came of a form that is laid aside, until the next press or another address. While the page is
 * out of sight it waits for the address at which that comes back. `pressNumber` is that of the last
 * press here.
 */
export function useUnseenResult(
  place: RemindersPlace,
  isInSight: boolean,
  pressNumber: number | undefined,
) {
  const [told, setTold] = useState<Told>();
  if (told?.place === 'next' && isInSight) setTold({ ...told, place, pressNumber });
  // For an answer that comes after later steps.
  const latestRef = useRef({ place, isInSight, pressNumber });
  useLayoutEffect(() => {
    latestRef.current = { place, isInSight, pressNumber };
  });
  const isHere = told?.place === place;
  return {
    hasStrip: isHere, // which keeps its room
    result: isHere && told.pressNumber === pressNumber ? told.result : undefined,
    tell(result: PressResult) {
      const latest = latestRef.current;
      const shownAt = latest.isInSight ? latest.place : 'next';
      setTold({ place: shownAt, pressNumber: latest.pressNumber, result });
    },
  };
}

type Told = {
  place: RemindersPlace | 'next';
  pressNumber: number | undefined;
  result: PressResult;
};
