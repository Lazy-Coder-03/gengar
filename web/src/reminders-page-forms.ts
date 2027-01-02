import { useLayoutEffect, useRef, useState } from 'react';
import type { LoopsPlace, RemindersPlace } from './chat-address.ts';
import type { PressResult } from './reminder-row-presses.ts';
import type { Reminder } from './reminders-types.ts';

/** Where a page can be while a form of it is open or laid aside. */
type PagePlace = RemindersPlace | LoopsPlace;

/** In the place of the list, until it is left or another address is opened. */
export type OpenForm = {
  key: string; // of the reminder to edit, or of the one new one
  place: RemindersPlace; // where it is in sight
  reminder?: Reminder; // the one to edit
  scrollTop: number; // of the list
  pressNumber: number; // what comes of it after Back is told under this one
};

/**
 * The form in sight, and those that a tap on a notification has laid aside. These stay unseen with
 * what was typed in them, until the same form is opened again. Any other step drops the one in sight.
 */
export function useForms<Form extends { key: string; place: PagePlace }>(place: PagePlace) {
  const [state, setState] = useState({ place, forms: [] as Form[] });
  let { forms } = state;
  if (state.place !== place) {
    if (!place.isFromTap) forms = forms.filter((one) => one.place !== state.place);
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
        return { ...before, forms: [...others, form] };
      });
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
 * What came of a form that is laid aside, until the next press or another address. `pressNumber` is
 * that of the last press here.
 */
export function useUnseenResult(place: RemindersPlace, pressNumber: number | undefined) {
  const [told, setTold] = useState<Told>();
  // For an answer that comes after later steps.
  const latestRef = useRef({ place, pressNumber });
  useLayoutEffect(() => {
    latestRef.current = { place, pressNumber };
  });
  const isHere = told?.place === place;
  return {
    hasStrip: isHere, // which keeps its room
    result: isHere && told.pressNumber === pressNumber ? told.result : undefined,
    tell: (result: PressResult) => setTold({ ...latestRef.current, result }),
  };
}

type Told = { place: RemindersPlace; pressNumber: number | undefined; result: PressResult };
