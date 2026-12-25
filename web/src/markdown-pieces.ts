type Fence = { mark: string; length: number };

const listMarker = /^(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/;
const indentedListMarker = /^[ \t]+(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/;
// Only a blank line ends most HTML, but these go on across it.
const longHtml = /^ {0,3}<(?:script|pre|style|textarea|[!?])/i;

/**
 * Cuts a reply where its Markdown can be drawn piece by piece and look the same as drawn whole. A
 * text that only grows keeps all its pieces but the last, so those are drawn once.
 */
export function markdownPieces(text: string): string[] {
  // A piece begins at a line without indentation after a blank one. Rare line ends are not cut.
  if (/[\r\uFEFF]/.test(text)) return [text];

  const pieces: string[] = [];
  let pieceStart = 0;
  let lineStart = 0;
  // The end of the last line that is not blank.
  let contentEnd = 0;
  let fence: Fence | undefined;
  let isAfterBlank = false;
  let hasList = false;
  // Up to the next blank line, what looks like a fence can be a part of the HTML.
  let mayBeHtml = false;
  // How far a line is indented to belong to the list item before it, when that is certain.
  let itemIndentation: number | undefined;

  // Set where the rest has to stay together, whatever it holds.
  let hasUnreadLines = false;

  for (const line of text.split('\n')) {
    if (hasUnreadLines) break;
    const start = lineStart;
    lineStart += line.length + 1;

    if (fence) {
      if (closesFence(line, fence)) fence = undefined;
      isAfterBlank = false;
      contentEnd = start + line.length;
      continue;
    }
    if (/^[ \t]*$/.test(line)) {
      isAfterBlank = true;
      mayBeHtml = false;
      continue;
    }
    // The address of a link or a footnote is used anywhere in the text, so it has to stay whole.
    if (line.includes(']:')) return [text];

    const isDividingLine = isDivider(line);
    const marker = isDividingLine ? undefined : listMarker.exec(line)?.[0];
    const isIndented = /^[ \t]/.test(line);
    // A list goes on over a blank line with its next item.
    if (isAfterBlank && !isIndented && !(marker && hasList) && start > pieceStart) {
      // Without its blank lines, which an unfinished code block at its end would show.
      pieces.push(text.slice(pieceStart, contentEnd));
      pieceStart = start;
      hasList = false;
      itemIndentation = undefined;
    }
    contentEnd = start + line.length;
    if (isIndented && indentationOf(line) < (itemIndentation ?? 0)) itemIndentation = undefined;
    // Directly under other text only some markers begin a list.
    const isListItem =
      isAfterBlank ||
      start === 0 ||
      itemIndentation !== undefined ||
      /^(?:[-+*]|1[.)])$/.test(marker ?? '');
    isAfterBlank = false;

    if (longHtml.test(line)) hasUnreadLines = true;
    if (/^ {0,3}</.test(line)) mayBeHtml = true;
    const opened = openedFence(line);
    if (opened && mayBeHtml) hasUnreadLines = true;
    if (opened && opened.indentation === 0) {
      fence = opened;
      itemIndentation = undefined;
    } else if (opened) {
      // Inside a list item a fence ends with the item. One beside the list goes on, and which of the
      // two it is can be unclear.
      if (!hasList) fence = opened;
      else if (opened.indentation < (itemIndentation ?? Infinity)) hasUnreadLines = true;
    } else if (marker) {
      hasList = true;
      const spaces = /^ {1,4}(?=[^ \t])/.exec(line.slice(marker.length))?.[0].length;
      const isCertain = isListItem && spaces !== undefined;
      itemIndentation = isCertain ? marker.length + spaces : undefined;
    } else if (indentedListMarker.test(line)) {
      hasList = true;
    } else if (!isIndented) {
      itemIndentation = undefined;
      if (isDividingLine) hasList = false;
    }
  }
  const rest = text.slice(pieceStart);
  // The lines after an uncertain one were not looked at. An address among them needs the whole text.
  if (hasUnreadLines && rest.includes(']:')) return [text];
  pieces.push(rest);
  return pieces;
}

/** How many characters of a text are the fenced code it begins with, its closing line included. */
export function openingCodeLength(text: string): number {
  // The parser ends a line at a carriage return too, so the code could be shorter than found here.
  if (text.includes('\r')) return 0;
  const [firstLine = '', ...nextLines] = text.split('\n');
  const fence = openedFence(firstLine);
  if (!fence) return 0;
  let length = firstLine.length;
  for (const line of nextLines) {
    length += 1 + line.length;
    if (closesFence(line, fence)) break;
  }
  return length;
}

// `- - -` begins like a list item.
function isDivider(line: string): boolean {
  return /^(?:-{3,}|\*{3,}|_{3,})$/.test(line.replace(/[ \t]/g, ''));
}

// A tab goes on to the next multiple of four.
function indentationOf(line: string): number {
  let columns = 0;
  for (const character of line) {
    if (character === '\t') columns += 4 - (columns % 4);
    else if (character === ' ') columns += 1;
    else break;
  }
  return columns;
}

function openedFence(line: string): (Fence & { indentation: number }) | undefined {
  const [, spaces, marks] = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})/.exec(line) ?? [];
  if (spaces === undefined || marks === undefined) return undefined;
  return { indentation: spaces.length, mark: marks.charAt(0), length: marks.length };
}

function closesFence(line: string, fence: Fence): boolean {
  const marks = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
  return marks?.startsWith(fence.mark) === true && marks.length >= fence.length;
}
