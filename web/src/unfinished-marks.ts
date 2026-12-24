type OpenMark = {
  mark: string;
  length: number;
  // Before some of its marks were closed.
  fullLength: number;
  canClose: boolean;
  start: number;
  end: number;
  // One inside a word or beside a slash is most likely no emphasis, so it is not closed for it.
  isLikely: boolean;
};
type Scan = { end: number; open: OpenMark[] };

// Nobody opens more on purpose, and the parser works long on emphasis nested deeply.
const MOST_OPEN_MARKS = 20;

const fence = /^[ \t]*(?:(?:>|[-+*]|\d{1,9}[.)])[ \t]*)*(`{3,}|~{3,})(.*)$/;
const listItem = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]/m;
// Emphasis ends with its paragraph, list item, quote, heading or table row at the latest.
const beginsBlock = /^[ \t]*(?:$|>|\||#{1,6}[ \t]|(?:[-+*]|\d{1,9}[.)])[ \t])/;

const nextOfInterest = /\\|`+|\*+|_+|~+|\]\(|https?:\/\//g;
const punctuation = /[\p{P}\p{S}]/u;
const writtenWithoutBlanks =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/**
 * An arriving text as it will look once the marks open at its end are closed: `**quite an` becomes
 * `**quite an**`. A mark that has no word yet is left out, and so is the address of a link until it
 * is whole. All that is kept stays in its place.
 */
export function withMarksClosed(text: string): string {
  // A paragraph goes on after one line end, and only a second one ends it.
  const lines = text.replace(/\n$/, '');
  if (endsInCode(lines)) return text;
  const start = lastBlockStart(lines);
  const block = lines.slice(start);
  const { end, open } = scan(block, lines !== text);
  const closing = open
    .filter(({ isLikely }) => isLikely)
    .reverse()
    .map(({ mark, length }) => mark.repeat(length))
    .join('');
  if (closing === '') return end === block.length ? text : text.slice(0, start + end);
  // A mark after a blank would open and not close.
  return text.slice(0, start) + block.slice(0, end).trimEnd() + closing;
}

function endsInCode(text: string): boolean {
  let opened: string | undefined;
  const lines = text.split('\n');
  for (const line of lines) {
    const [, marks, rest] = fence.exec(line) ?? [];
    if (marks === undefined || rest === undefined) continue;
    if (opened === undefined) {
      // With a backtick after them they are inline code.
      if (marks.startsWith('~') || !rest.includes('`')) opened = marks;
    } else if (marks.startsWith(opened) && rest.trim() === '') {
      opened = undefined;
    }
  }
  if (opened !== undefined) return true;
  // Indented lines are code after a blank line, but belong to the item in a list.
  let first = lines.length;
  while (first > 0 && /^(?: {4}|\t)/.test(lines[first - 1] ?? '')) first -= 1;
  if (first === lines.length) return false;
  return (lines[first - 1] ?? '').trim() === '' && !listItem.test(text);
}

function lastBlockStart(text: string): number {
  let start = text.length;
  while (start > 0) {
    start = text.lastIndexOf('\n', start - 1) + 1;
    const end = text.indexOf('\n', start);
    const line = text.slice(start, end === -1 ? text.length : end);
    if (/^[ \t]*\|/.test(line)) return start + lastCellStart(line);
    if (beginsBlock.test(line)) return start;
    if (start > 0) start -= 1;
  }
  return 0;
}

function lastCellStart(row: string): number {
  let bar = row.lastIndexOf('|');
  while (bar > 0 && row.charAt(bar - 1) === '\\') bar = row.lastIndexOf('|', bar - 1);
  return bar + 1;
}

/** Where the text to show ends, and the marks still open there. Marks before a line end are whole. */
function scan(block: string, hasLineEnded: boolean): Scan {
  const open: OpenMark[] = [];
  let at = 0;
  while (at < block.length) {
    nextOfInterest.lastIndex = at;
    const found = nextOfInterest.exec(block);
    if (!found) break;
    const start = found.index;
    const token = found[0];
    const end = start + token.length;
    const mark = token.charAt(0);

    if (mark === '\\') {
      // At the end it would take the closing mark's meaning away.
      if (end === block.length) return cutAt(start, open);
      at = end + 1;
    } else if (mark === '`') {
      const codeEnd = inlineCodeEnd(block, end, token.length);
      if (codeEnd === undefined) return openCode(block, start, end, open);
      at = codeEnd;
    } else if (mark === ']') {
      const address = addressEnd(block, end);
      if (address === undefined) return cutAt(start + 1, open);
      at = address;
    } else if (mark === 'h') {
      at = bareAddressEnd(block, end);
    } else {
      at = end;
      if (mark === '~' && token.length !== 2 && end < block.length) continue;
      const { opens, closes, isLikely } = flanks(block, start, end);
      if (end === block.length && !hasLineEnded) {
        // Only a part of the closing marks has come, or an opening one without its word.
        const closable = closes
          ? open[openedBy(open, mark, token.length, opens)]?.length
          : undefined;
        if (closable === undefined || closable > token.length) return cutAt(start, open);
      }
      const last = open.at(-1);
      // A name such as `_private_name`.
      if (mark === '_' && !opens && !closes && last?.mark === '_') {
        if (!/\s/.test(block.slice(last.end, start))) last.isLikely = false;
      }
      const left = closes ? closeWith(open, mark, token.length, opens) : token.length;
      if (left > 0 && opens) {
        open.push({
          mark,
          length: left,
          fullLength: token.length,
          canClose: closes,
          start: end - left,
          end,
          isLikely: isLikely && left <= 3,
        });
      }
      if (open.length > MOST_OPEN_MARKS) return { end: block.length, open: [] };
    }
  }
  return { end: block.length, open };
}

/** Leaves out the end, and the marks before it that lose their first word with it. */
function cutAt(position: number, open: OpenMark[]): Scan {
  let end = position;
  const kept = [...open];
  while (kept.at(-1)?.end === end) end = kept.pop()?.start ?? end;
  return { end, open: kept };
}

function inlineCodeEnd(block: string, from: number, length: number): number | undefined {
  const runs = /`+/g;
  runs.lastIndex = from;
  for (let run = runs.exec(block); run; run = runs.exec(block)) {
    if (run[0].length === length) return run.index + length;
  }
  return undefined;
}

function openCode(block: string, start: number, end: number, open: OpenMark[]): Scan {
  // Fewer backticks at the end than it needs are the first of the closing ones.
  let shownEnd = block.length;
  while (shownEnd > end && block.charAt(shownEnd - 1) === '`') shownEnd -= 1;
  if (block.slice(end, shownEnd).trim() === '') return cutAt(start, open);
  const length = end - start;
  const code = {
    mark: '`',
    length,
    fullLength: length,
    canClose: false,
    start,
    end,
    isLikely: true,
  };
  return { end: shownEnd, open: [...open, code] };
}

/** Where the address after `](` ends, or nothing while it is still arriving. */
function addressEnd(block: string, from: number): number | undefined {
  let depth = 1;
  let at = from;
  for (; at < block.length && !isBlank(block.charAt(at)); at += 1) {
    const character = block.charAt(at);
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (depth === 0) return at + 1;
  }
  if (at === block.length) return undefined;
  // After a blank only a title in quotes can follow. Anything else is no link.
  const title = /[ \t\n]+(?:$|"[^"]*(?:$|"(?:$|\))))/y;
  title.lastIndex = at;
  const found = title.exec(block);
  if (!found) return at;
  return found[0].endsWith(')') ? title.lastIndex : undefined;
}

function bareAddressEnd(block: string, from: number): number {
  let end = from;
  while (end < block.length && !/[\s<`]/.test(block.charAt(end))) end += 1;
  // Marks and punctuation at its end belong to the text around it.
  while (end > from && /[*_~.,:;!?'")\]]/.test(block.charAt(end - 1))) end -= 1;
  return end;
}

/** What Markdown lets a run of marks do in its place, and whether it looks meant as emphasis. */
function flanks(block: string, start: number, end: number) {
  const before = block.charAt(start - 1);
  const after = block.charAt(end);
  const isBeforeOpen = isBlank(before) || punctuation.test(before);
  const isAfterOpen = isBlank(after) || punctuation.test(after);
  const isLeft = !isBlank(after) && (!punctuation.test(after) || isBeforeOpen);
  const isRight = !isBlank(before) && (!punctuation.test(before) || isAfterOpen);
  const isUnderscore = block.charAt(start) === '_';
  const isInQuotes = /["']/.test(before) && before === after;
  const canFollow =
    isBlank(before) || /[([{"'>*_~-]/.test(before) || /[^\p{ASCII}\p{L}\p{N}]/u.test(before);
  const canPrecede = !/[/,;:!?)\]}%=>|]/.test(after) && !(after === '.' && end - start === 1);
  return {
    opens: isLeft && (!isUnderscore || !isRight || punctuation.test(before)),
    closes: isRight && (!isUnderscore || !isLeft || punctuation.test(after)),
    isLikely: (canFollow || writtenWithoutBlanks.test(before)) && canPrecede && !isInQuotes,
  };
}

/** Closes what is open with the same mark, and gives how many of the marks are left. */
function closeWith(open: OpenMark[], mark: string, count: number, canOpen: boolean): number {
  let left = count;
  while (left > 0) {
    const index = openedBy(open, mark, count, canOpen);
    const last = open[index];
    if (!last) break;
    const closed = Math.min(last.length, left);
    last.length -= closed;
    left -= closed;
    open.length = last.length === 0 ? index : index + 1;
  }
  return left;
}

function openedBy(open: OpenMark[], mark: string, count: number, canOpen: boolean): number {
  return open.findLastIndex((one) => {
    if (one.mark !== mark) return false;
    // Markdown's rule of three keeps the star of `2*3` from closing the bold around it.
    const isEitherBoth = canOpen || one.canClose;
    const isThree = (one.fullLength + count) % 3 === 0 && count % 3 !== 0;
    return mark === '~' || !(isEitherBoth && isThree);
  });
}

function isBlank(character: string): boolean {
  return character.trim() === '';
}
