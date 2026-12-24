// Nobody opens more on purpose, and the parser works long on emphasis nested deeply.
const MOST_OPEN_MARKS = 10;

type OpenMark = { mark: string; length: number };

const fence = /^[ \t]*(?:(?:>|[-+*]|\d{1,9}[.)])[ \t]*)*(`{3,}|~{3,})(.*)$/;
// Emphasis ends with its paragraph, list item, quote, heading or table cell at the latest.
const beginsBlock = /^[ \t]*(?:$|>|\||#{1,6}[ \t]|(?:[-+*]|\d{1,9}[.)])[ \t])/;

/**
 * An arriving text as it will look once the marks open at its end are closed: `**quite an` becomes
 * `**quite an**`. A mark that has no word yet is left out, and so is the address of a link until it
 * is whole. All that is kept stays in its place.
 */
export function withMarksClosed(text: string): string {
  if (endsInCode(text)) return text;
  const start = lastBlockStart(text);
  const block = withoutUnfinishedEnd(text.slice(start));
  const open = openMarks(block);
  if (open.length === 0 || open.length > MOST_OPEN_MARKS) return text.slice(0, start) + block;
  // A mark after a blank would open and not close.
  const closing = open.reverse().map(({ mark, length }) => mark.repeat(length));
  return text.slice(0, start) + block.trimEnd() + closing.join('');
}

function endsInCode(text: string): boolean {
  let opened: string | undefined;
  for (const line of text.split('\n')) {
    const [, marks, rest] = fence.exec(line) ?? [];
    if (marks === undefined || rest === undefined) continue;
    if (opened === undefined) {
      // With a backtick after them they are inline code.
      if (marks.startsWith('~') || !rest.includes('`')) opened = marks;
    } else if (marks.startsWith(opened) && rest.trim() === '') {
      opened = undefined;
    }
  }
  const lastLine = text.slice(text.lastIndexOf('\n') + 1);
  return opened !== undefined || /^(?: {4}|\t)/.test(lastLine);
}

function lastBlockStart(text: string): number {
  let start = text.length;
  while (start > 0) {
    start = text.lastIndexOf('\n', start - 1) + 1;
    const end = text.indexOf('\n', start);
    if (beginsBlock.test(text.slice(start, end === -1 ? text.length : end))) return start;
    if (start > 0) start -= 1;
  }
  return 0;
}

function withoutUnfinishedEnd(block: string): string {
  const whole = block.replace(/(\]\()[^)\n]*$/, ']');
  const marks = /(?<!\\)([*_~`])\1*$/.exec(whole)?.[0];
  if (marks === undefined) return whole;
  const before = whole.slice(0, -marks.length);
  const open = openMarks(before).at(-1);
  const closes = open?.mark === marks.charAt(0) && marks.length >= open.length;
  return closes && /\S$/.test(before) ? whole : before;
}

function openMarks(block: string): OpenMark[] {
  const open: OpenMark[] = [];
  for (const { 0: found, index } of block.matchAll(/\\.|(`+)|(\*+)|(_+)|(~+)/gs)) {
    const mark = found.charAt(0);
    const inCode = open.at(-1)?.mark === '`';
    if (mark === '`') {
      if (!inCode) open.push({ mark, length: found.length });
      else if (open.at(-1)?.length === found.length) open.pop();
      continue;
    }
    if (inCode || mark === '\\' || (mark === '~' && found.length !== 2)) continue;
    const before = block.charAt(index - 1);
    const after = block.charAt(index + found.length);
    const left = isBlank(before) ? found.length : closeWith(open, mark, found.length);
    // Inside a word, as in `2*3` or `a_name`, it is most likely no emphasis.
    const canOpen = left > 0 && left <= 3 && !isBlank(after) && !/[\p{L}\p{N}]/u.test(before);
    if (canOpen) open.push({ mark, length: left });
  }
  return open;
}

/** Closes what is open with the same mark, and gives how many of the marks are left. */
function closeWith(open: OpenMark[], mark: string, count: number): number {
  let left = count;
  while (left > 0) {
    const last = open.at(-1);
    if (last?.mark !== mark) return left;
    const closed = Math.min(last.length, left);
    last.length -= closed;
    left -= closed;
    if (last.length === 0) open.pop();
  }
  return left;
}

function isBlank(character: string): boolean {
  return character.trim() === '';
}
