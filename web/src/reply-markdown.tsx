import './reply-markdown.css';
import {
  Component,
  type ComponentProps,
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isSlowToLayOut, withBoundedLayout } from './bounded-layout.ts';
import { markdownPieces, openingCodeLength } from './markdown-pieces.ts';
import { withMarksClosed } from './unfinished-marks.ts';
import { usePacedText } from './use-paced-text.ts';

type ReplyElement = NonNullable<ExtraProps['node']>;
type MarkdownNode = {
  type: string;
  value?: string;
  alt?: string | null;
  url?: string;
  align?: unknown[] | null;
  children?: MarkdownNode[];
};

const mostTableCells = 5000;
// A text made to be slow and just under it can still hold the page for about 1.5 seconds on a desktop.
export const mostParsingWork = 12_000_000;
// Each piece takes time to draw, however short it is.
const workOfOnePiece = 2200;
const workOfOneCell = 200;
const workOfOneCharacter = 120;

const InsideLink = createContext(false);

/** When each fade of a piece began, by the name of its element. */
const FadeStarts = createContext(new Map<string, number>());

const components: Components = {
  // The page's own headings are the first two levels.
  h1: 'h3',
  // Footnotes bring an `id` on their heading and items; two replies would repeat it.
  h2: ({ children }) => <h4>{children}</h4>,
  li: ({ className, children }) => <li className={className}>{children}</li>,
  h3: 'h5',
  h4: 'h6',
  h5: 'h6',
  a: ({ node, href, children }) => (
    <ReplyLink address={href} text={visibleText(node)}>
      {children}
    </ReplyLink>
  ),
  img: ReplyImage,
  input: TaskBox,
  pre: CodeBlock,
  table: TableBox,
};

type ReplyMarkdownProps = {
  text: string;
  /** How much of the text was read from the server. Left out, all of it is whole at once. */
  readLength?: number;
  isArriving?: boolean;
  /** Shows what still waits: after Stop, a failure or a lost connection. */
  endsAtOnce?: boolean;
  /** Formatting it takes too long together with the rest of the reply. */
  isPlain?: boolean;
  /** Tells when the text gets its first word on screen, or has none again. */
  onShown?: (hasText: boolean) => void;
};

// A reply can repeat text from anywhere, so nothing in it may run or load by itself.
export const ReplyMarkdown = memo(function ReplyMarkdown(props: ReplyMarkdownProps) {
  const { readLength = props.text.length, isArriving = false, endsAtOnce = false } = props;
  const input = { readLength, isArriving, endsAtOnce };
  const { shown: text, newFrom } = usePacedText(props.text, input);
  const isUnfinished = isArriving || text.length < props.text.length;
  const box = useTellShown(text, props.onShown);
  if (props.isPlain || hasLongRunOfMarks(text) || opensManyLevels(text)) {
    return (
      <div ref={box} className="reply-markdown">
        <PlainText text={text} />
      </div>
    );
  }
  return (
    <div ref={box} className="reply-markdown">
      <PlainTextOnFailure text={text}>
        <Pieces text={text} newFrom={newFrom} isUnfinished={isUnfinished} />
      </PlainTextOnFailure>
    </div>
  );
});

// Markdown can turn the first text into marks alone, so what was drawn is what counts.
function useTellShown(text: string, onShown: ReplyMarkdownProps['onShown']) {
  const box = useRef<HTMLDivElement>(null);
  const hadText = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new text changes what is in the box.
  useLayoutEffect(() => {
    if (!onShown) {
      // Asked again, it tells anew.
      hadText.current = false;
      return;
    }
    const hasText = (box.current?.textContent ?? '').trim() !== '';
    if (hasText === hadText.current) return;
    hadText.current = hasText;
    onShown(hasText);
  }, [text, onShown]);
  return box;
}

type NewWords = { text: string; newFrom: number[] };

const nothingNew: number[] = [];

// Text arrives many times a second, and drawing all of a long reply each time would stop the page.
function Pieces({ text, newFrom, isUnfinished }: NewWords & { isUnfinished: boolean }) {
  const [refusedText, setRefusedText] = useState<string>();
  // A refused reply stays plain while it grows: it keeps its look, and no step checks it again.
  if (refusedText !== undefined && text.startsWith(refusedText)) return <PlainText text={text} />;

  const drawnPieces = piecesToDraw(text);
  const parsedTexts = drawnPieces.map((piece, index) => {
    const isStillWritten = isUnfinished && index === drawnPieces.length - 1;
    return isStillWritten ? withMarksClosed(piece) : piece;
  });
  if (workOf(parsedTexts) > mostParsingWork) {
    setRefusedText(text);
    return <PlainText text={text} />;
  }
  let end = 0;
  return drawnPieces.map((piece, index) => {
    // Between two pieces are only blank lines.
    const start = text.indexOf(piece, end);
    end = start + piece.length;
    const newInPiece = newFrom.filter((from) => from > start && from < end);
    const newFromStart = newInPiece.map((from) => from - start);
    // All of the text after the first new word is new.
    if ((newFrom[0] ?? Infinity) <= start) newFromStart.unshift(0);
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: a piece keeps its place while the text grows.
      <Fragment key={index}>
        {/* Drawn whole, a reply has this between its blocks too. */}
        {index > 0 && '\n'}
        <MarkdownPiece
          text={parsedTexts[index] ?? piece}
          newFrom={newFromStart.length > 0 ? newFromStart : nothingNew}
        />
      </Fragment>
    );
  });
}

function piecesToDraw(text: string): string[] {
  const pieces = markdownPieces(text);
  // The limit for tables is for the whole text, so one that may go over it is drawn whole.
  return mostCellsInAll(pieces) > mostTableCells ? [text] : pieces;
}

function mostCellsInAll(pieces: string[]): number {
  return pieces.reduce((sum, piece) => sum + mostCellsIn(piece), 0);
}

export type FormattingWork = { parsing: number; withTables: number };

/** How long a text may take to format, to be held against `mostParsingWork`. */
export function formattingWork(text: string): FormattingWork {
  const pieces = piecesToDraw(text);
  const parsing = workOf(pieces);
  // A text with more cells is never formatted, or has fewer than its lines let expect.
  const cells = Math.min(mostCellsInAll(pieces), mostTableCells);
  return { parsing, withTables: parsing + cells * workOfOneCell };
}

// Each mark can make the parser look through the whole text again, and so do words after an open
// bracket. Fenced code at the start takes little time, but it makes the text after it slower to parse.
function workOf(texts: string[]): number {
  let work = 0;
  for (const text of texts) {
    const rest = text.slice(openingCodeLength(text));
    work += marksIn(rest) * text.length + rest.length * workOfOneCharacter + workOfOnePiece;
    work += workOfBrackets(rest);
  }
  return work;
}

/** Counts what is no letter, digit or space. Line ends count, and so do tabs, which take as long. */
function marksIn(text: string): number {
  return text.length - text.replace(/[^\p{L}\p{M}\p{N} ]/gu, '').length;
}

/** The parser's time grows with the square of the words from an open bracket to the next blank line. */
function workOfBrackets(text: string): number {
  let work = 0;
  for (const block of text.split(/\n[ \t]*\n/)) {
    const bracket = block.indexOf('[');
    if (bracket === -1) continue;
    work += block.slice(bracket).replace(/[^ ]/g, '').length ** 2;
  }
  return work;
}

/** Never less than the tables in it have. The line under a header has a mark between two columns. */
function mostCellsIn(piece: string): number {
  const lines = piece.split('\n');
  let mostColumns = 0;
  for (const line of lines) {
    // Other lines can end like this too, which only makes the number larger.
    if (!/-:?\|?$/.test(line.replace(/\s/g, ''))) continue;
    mostColumns = Math.max(mostColumns, line.split('|').length);
  }
  return mostColumns * lines.length;
}

const MarkdownPiece = memo(function MarkdownPiece({ text, newFrom }: NewWords) {
  const fadingComponents = newFrom.map((from) => [fadingTag(from), FadingWords]);
  const [fadeStarts] = useState(() => new Map<string, number>());
  return (
    <FadeStarts value={fadeStarts}>
      <Markdown
        remarkPlugins={[remarkGfm, refuseLargeTables, refuseSlowBlocks]}
        // The way back from a footnote is an address inside the page, which is never a link.
        remarkRehypeOptions={{ footnoteBackContent: () => '' }}
        urlTransform={safeAddress}
        rehypePlugins={newFrom.length > 0 ? [[markNewWords, newFrom]] : []}
        components={{ ...components, ...Object.fromEntries(fadingComponents) }}
      >
        {text}
      </Markdown>
    </FadeStarts>
  );
}, looksTheSame);

// Without new words a piece is drawn once more, when all its fades are over.
function looksTheSame(before: NewWords, after: NewWords): boolean {
  const endsFades = before.newFrom.length > 0 && after.newFrom.length === 0;
  return before.text === after.text && !endsFades;
}

// Markdown moves words to another element when the bold or the link around them closes. There they
// go on with their fade.
function FadingWords({ node, children }: ExtraProps & { children?: ReactNode }) {
  const fadeStarts = useContext(FadeStarts);
  const [delay] = useState(() => {
    const now = performance.now();
    const name = node?.tagName ?? '';
    const start = fadeStarts.get(name) ?? now;
    fadeStarts.set(name, start);
    return Math.round(start - now);
  });
  const style = delay < 0 ? { animationDelay: `${delay}ms` } : undefined;
  return (
    <span className="reply-markdown-new" style={style}>
      {children}
    </span>
  );
}

// The library makes an element's key from its name. With the place in the name, words that fade
// keep their element when the ones before them are joined to the text.
function fadingTag(from: number): string {
  return `new-words-${from}`;
}

type ReplyNode = {
  type: string;
  tagName?: string;
  properties?: object;
  value?: string;
  children?: ReplyNode[];
  position?: { start: { offset?: number }; end: { offset?: number } } | undefined;
};
/** A part of the Markdown. */
type Part = { source: string; start: number; end: number };

/** Puts the words from each place in `newFrom` on into an element of their own. */
function markNewWords(newFrom: number[]) {
  return (tree: { children: ReplyNode[] }, file: object) => {
    const source = String(file);
    tree.children = withNewWords(tree.children, { source, start: 0, end: source.length }, newFrom);
  };
}

function withNewWords(nodes: ReplyNode[], part: Part, newFrom: number[]): ReplyNode[] {
  let place = part.start;
  return nodes.flatMap((node) => {
    // Some nodes do not know their place. They come after the one before, inside the parent.
    const start = node.position?.start.offset ?? place;
    const end = node.position?.end.offset;
    const ofNode = { source: part.source, start, end: end ?? part.end };
    if (node.children) {
      if (node.tagName === 'code') ofNode.start += openingFenceLength(ofNode);
      node.children = withNewWords(node.children, ofNode, newFrom);
    }
    const runs = node.value === undefined ? undefined : textRuns(node.value, ofNode, newFrom);
    place = end ?? runs?.end ?? start;
    return runs?.nodes ?? node;
  });
}

function openingFenceLength({ source, start }: Part): number {
  const line = source.slice(start, source.indexOf('\n', start) + 1);
  return /^(?:`{3,}[^`]*|~{3,}.*)\n$/.test(line) ? line.length : 0;
}

/**
 * Cuts a text where new words start. The Markdown can hold more than the text shows: signs before a
 * character, marks at the start of a line. A text that is not found in it stays as it is.
 */
function textRuns(text: string, part: Part, newFrom: number[]) {
  const { source, end } = part;
  if (end <= (newFrom[0] ?? 0)) return undefined;

  const runs: { from: number | undefined; text: string }[] = [];
  let place = part.start;
  let index = 0;
  while (index < text.length) {
    if (place >= end) {
      const rest = text.slice(index);
      const lastRun = runs.at(-1);
      if (rest.trim() !== '' || !lastRun) return undefined;
      // A code block always ends with a new line.
      lastRun.text += rest;
      break;
    }
    const entity = entityAt(source, place);
    const isEntity = entity !== undefined && !text.startsWith(entity, index);
    if (!isEntity && !showsAs(source.charAt(place), text.charAt(index))) {
      place += 1;
      continue;
    }
    const character = isEntity
      ? String.fromCodePoint(text.codePointAt(index) ?? 0)
      : text.charAt(index);
    const from = newFrom.findLast((start) => start <= place);
    const run = runs.at(-1);
    if (run && run.from === from) run.text += character;
    else runs.push({ from, text: character });
    place += isEntity ? entity.length : 1;
    index += character.length;
  }
  return { nodes: runs.map(runNode), end: place };
}

// A sign written by its name or number, such as `&lt;`.
function entityAt(source: string, place: number): string | undefined {
  if (source.charAt(place) !== '&') return undefined;
  return /^&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/i.exec(source.slice(place, place + 40))?.[0];
}

function showsAs(inSource: string, inText: string): boolean {
  return inSource === inText || (/\s/.test(inSource) && /\s/.test(inText));
}

function runNode({ from, text }: { from: number | undefined; text: string }): ReplyNode {
  const node: ReplyNode = { type: 'text', value: text };
  // What is only blank can stand where no element may, as between the rows of a table.
  if (from === undefined || text.trim() === '') return node;
  return { type: 'element', tagName: fadingTag(from), properties: {}, children: [node] };
}

function PlainText({ text }: { text: string }) {
  return (
    <>
      <p className="reply-markdown-note">
        This reply is too long or too complex to format, so it is shown as plain text.
      </p>
      <p className="reply-markdown-plain">{withBoundedLayout(text)}</p>
    </>
  );
}

class SlowBlockError extends Error {}

type Attempt = { text: string; failed: boolean; staysPlain: boolean };

class PlainTextOnFailure extends Component<{ text: string; children: ReactNode }, Attempt> {
  override state: Attempt = { text: this.props.text, failed: false, staysPlain: false };

  static getDerivedStateFromError(error: unknown): Partial<Attempt> {
    return { failed: true, staysPlain: error instanceof SlowBlockError };
  }

  // More of an arriving reply can make it possible to draw, so a new text is tried again. A block
  // that is too long only grows.
  static getDerivedStateFromProps({ text }: { text: string }, attempt: Attempt): Attempt | null {
    if (text === attempt.text) return null;
    if (attempt.staysPlain && text.startsWith(attempt.text)) return { ...attempt, text };
    return { text, failed: false, staysPlain: false };
  }

  override render() {
    return this.state.failed ? <PlainText text={this.props.text} /> : this.props.children;
  }
}

// The parser works for seconds on emphasis nested deeper. The limit leaves room for the banners and
// blanks to fill in that ordinary answers hold.
function hasLongRunOfMarks(text: string): boolean {
  return /([*_~])\1{200}/.test(text);
}

const oddSpace = ' (?! )';
// A line can go on inside the lists of the line before, so every two spaces count as a level.
const indentation = ' {2}';
const quote = '>';
const listMarker = String.raw`(?:[-+*]|\d{1,9}[.)])(?= )`;
// Leaving the backslash out of the second choice keeps a row of backslashes quick to check.
const footnoteLabel = String.raw`\[\^(?:\\.|[^\]\\\s])+\]:`;
const level = `(?:${oddSpace})?(?:${indentation}|${quote}|${listMarker}|${footnoteLabel})`;
const lineOfManyLevels = new RegExp(`^(?:${level}){101}`, 'm');

// Quotes and lists opened inside each other cost the parser as much as nested emphasis.
function opensManyLevels(text: string): boolean {
  // The parser skips a byte order mark, and reads a tab as up to four spaces.
  const spaced = text.replace(/^\uFEFF/, '').replaceAll('\t', '    ');
  return lineOfManyLevels.test(spaced);
}

// Every row is filled up to the header's width, so a short text can make a huge table.
function refuseLargeTables() {
  return (tree: MarkdownNode) => {
    if (countTableCells(tree) > mostTableCells) throw new Error('The tables are too large to draw');
  };
}

function countTableCells(node: MarkdownNode): number {
  const children = node.children ?? [];
  let cells = node.type === 'table' ? (node.align ?? []).length * children.length : 0;
  for (const child of children) cells += countTableCells(child);
  return cells;
}

// Each of these is laid out by itself. All other nodes are part of the text of the one around them.
const blockTypes = new Set([
  'root',
  'blockquote',
  'list',
  'listItem',
  'table',
  'tableRow',
  'tableCell',
  'paragraph',
  'heading',
  'code',
  'definition',
  'footnoteDefinition',
]);

function refuseSlowBlocks() {
  return (tree: MarkdownNode) => {
    textOutsideBlocks(tree);
  };
}

/** The text that a node adds to the block around it, once the blocks in it were looked at. */
function textOutsideBlocks({ type, value, alt, url, children = [] }: MarkdownNode): string {
  const text = [value, alt, url, ...children.map(textOutsideBlocks)].join('');
  if (!blockTypes.has(type)) return text;
  if (isSlowToLayOut(text)) throw new SlowBlockError('A block of text takes too long to draw');
  return '';
}

// The slashes matter: a browser reads `https:chats/1` as an address on this page's own site.
function safeAddress(address: string): string | undefined {
  if (!/^(https?:\/\/|mailto:)/i.test(address) || !URL.canParse(address)) return undefined;
  const { protocol, hostname, username, password } = new URL(address);
  // Every use of a link shows where it leads, so a long address could fill the page many times.
  if (protocol === 'mailto:') {
    // Encoding the receivers again can make them longer than the address.
    const longest = Math.max(address.length, mailReceivers(address).length);
    return longest > 500 ? undefined : address;
  }
  if (hostname.length > 253) return undefined;
  // In `https://bank.example@evil.example` the first name is only a user name.
  return username === '' && password === '' ? address : undefined;
}

type ReplyLinkProps = { address: string | undefined; text: string; children: ReactNode };

function ReplyLink({ address, text, children }: ReplyLinkProps) {
  const insideLink = useContext(InsideLink);
  // A link cannot hold another link, so the outer one stays.
  if (address === undefined || insideLink) return children;
  const destination = unnamedDestination(address, text);
  return (
    <>
      <a href={address} target="_blank" rel="noopener noreferrer">
        <InsideLink value={true}>{children}</InsideLink>
      </a>
      {destination !== undefined && (
        <span className="reply-markdown-destination"> ({destination})</span>
      )}
    </>
  );
}

// Where a link leads, when its text does not say so itself.
function unnamedDestination(address: string, text: string): string | undefined {
  const { protocol, origin, host } = new URL(address);
  if (protocol === 'mailto:') {
    const receivers = mailReceivers(address);
    if (receivers === '' || receivers === text || text === address) return undefined;
    return receivers;
  }
  return beginsWithSite(text, origin) || beginsWithSite(text, host) ? undefined : host;
}

// `https://a.example.evil.example` begins with an origin but names another host.
function beginsWithSite(text: string, site: string): boolean {
  const next = text.charAt(site.length);
  return text.toLowerCase().startsWith(site) && ['', '/', '?', '#'].includes(next);
}

// Everyone who gets the mail. A `mailto:` address can add more receivers beside the first.
function mailReceivers(address: string): string {
  const [, first = '', query = ''] = /^mailto:([^?]*)\??(.*)$/i.exec(address) ?? [];
  const receivers = first === '' ? [] : [first];
  // In a mail address a plus sign is itself, where URLSearchParams reads a space.
  for (const [name, value] of new URLSearchParams(query.replaceAll('+', '%2B'))) {
    const field = name.toLowerCase();
    // Encoded again, so marks that turn the writing direction stay visible.
    if (['to', 'cc', 'bcc'].includes(field)) receivers.push(`${field} ${encodeURI(value)}`);
  }
  return receivers.join(', ');
}

function visibleText(node: ReplyElement | ReplyElement['children'][number] | undefined): string {
  if (node?.type === 'text') return node.value;
  if (node?.type !== 'element') return '';
  if (node.tagName === 'img') return imageName(String(node.properties.alt ?? ''));
  return node.children.map(visibleText).join('');
}

function imageName(description: string | undefined): string {
  return description ? `Image: ${description}` : 'Image';
}

// Loading an image would tell its server that the reply was read, and could carry text out.
function ReplyImage({ src, alt }: ComponentProps<'img'>) {
  const name = imageName(alt);
  return (
    <ReplyLink address={src} text={name}>
      {name}
    </ReplyLink>
  );
}

function TaskBox({ checked }: ComponentProps<'input'>) {
  return (
    <input type="checkbox" checked={checked} disabled aria-label={checked ? 'Done' : 'Not done'} />
  );
}

function CodeBlock({ children }: ComponentProps<'pre'>) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields.
    // biome-ignore lint/a11y/noNoninteractiveTabindex: focus lets the keyboard scroll it.
    <pre role="group" aria-label="Code" tabIndex={0}>
      {children}
    </pre>
  );
}

function TableBox({ children }: ComponentProps<'table'>) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields.
    // biome-ignore lint/a11y/noNoninteractiveTabindex: focus lets the keyboard scroll it.
    <div className="reply-markdown-table" role="group" aria-label="Table" tabIndex={0}>
      <table>{children}</table>
    </div>
  );
}
