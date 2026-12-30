// A mark belongs to the letter before it, and a line break to its line.
const BELONGS_TO_WHAT_IS_BEFORE = /^(?:\p{M}|\r?\n)/u;
// Marks can go on without end.
const MOST_STEPS_BACK = 30;

/** Where to cut a text at the latest. Never inside an emoji or another character of two halves. */
export function cutAt(text: string, at: number): number {
  const isInsideCharacter = (place: number) => (text.codePointAt(place - 1) ?? 0) > 0xffff;
  const isBadPlace = (place: number) =>
    isInsideCharacter(place) || BELONGS_TO_WHAT_IS_BEFORE.test(text.slice(place, place + 2));
  let place = at;
  while (place > at - MOST_STEPS_BACK && isBadPlace(place)) place -= 1;
  return isInsideCharacter(place) ? place - 1 : place;
}
