import './reply-markdown.css';
import {
  Component,
  type ComponentProps,
  createContext,
  Fragment,
  memo,
  type ReactNode,
  useContext,
} from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { markdownPieces } from './markdown-pieces.ts';
import { usePacedText } from './use-paced-text.ts';

type ReplyElement = NonNullable<ExtraProps['node']>;
type MarkdownNode = { type: string; align?: unknown[] | null; children?: MarkdownNode[] };

const mostTableCells = 5000;

const InsideLink = createContext(false);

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

// A reply can repeat text from anywhere, so nothing in it may run or load by itself.
export const ReplyMarkdown = memo(function ReplyMarkdown(props: { text: string }) {
  const text = usePacedText(props.text);
  if (hasLongRunOfMarks(text) || opensManyLevels(text)) {
    return (
      <div className="reply-markdown">
        <PlainText text={text} />
      </div>
    );
  }
  const whole = <MarkdownPiece text={text} mostCells={mostTableCells} />;
  return (
    <div className="reply-markdown">
      <Fallback text={text} instead={<PlainText text={text} />}>
        <Fallback text={text} instead={whole}>
          <Pieces text={text} />
        </Fallback>
      </Fallback>
    </div>
  );
});

// Text arrives many times a second, and drawing all of a long reply each time would stop the page.
function Pieces({ text }: { text: string }) {
  const pieces = markdownPieces(text);
  const canHoldTable = pieces.map(hasTableRule);
  const tableCount = canHoldTable.filter(Boolean).length;
  // The limit is for the whole reply. When a piece goes over its share, the reply is drawn whole.
  // A changed share draws every table again, so it changes only when their number doubles.
  const share = mostTableCells / 2 ** Math.ceil(Math.log2(Math.max(tableCount, 1)));
  return pieces.map((piece, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a piece keeps its place while the text grows.
    <Fragment key={index}>
      {/* Drawn whole, a reply has this between its blocks too. */}
      {index > 0 && '\n'}
      <MarkdownPiece text={piece} mostCells={canHoldTable[index] ? share : mostTableCells} />
    </Fragment>
  ));
}

// Looks for the line under a table's header. Other lines can match too, which only lowers the share.
function hasTableRule(piece: string): boolean {
  return piece.split('\n').some((line) => /-:?\|?$/.test(line.replace(/[ \t]/g, '')));
}

type MarkdownPieceProps = { text: string; mostCells: number };

const MarkdownPiece = memo(function MarkdownPiece({ text, mostCells }: MarkdownPieceProps) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm, [refuseLargeTables, mostCells]]}
      // The way back from a footnote is an address inside the page, which is never a link.
      remarkRehypeOptions={{ footnoteBackContent: () => '' }}
      urlTransform={safeAddress}
      components={components}
    >
      {text}
    </Markdown>
  );
});

function PlainText({ text }: { text: string }) {
  return (
    <>
      <p className="reply-markdown-note">
        This reply is too complex to format, so it is shown as plain text.
      </p>
      <p className="reply-markdown-plain">{text}</p>
    </>
  );
}

type Attempt = { text: string; failed: boolean };

type FallbackProps = { text: string; instead: ReactNode; children: ReactNode };

/** Shows `instead` when its children cannot be drawn. */
class Fallback extends Component<FallbackProps, Attempt> {
  override state: Attempt = { text: this.props.text, failed: false };

  static getDerivedStateFromError(): Partial<Attempt> {
    return { failed: true };
  }

  // More of an arriving reply can make it possible to draw, so a new text is tried again.
  static getDerivedStateFromProps(props: { text: string }, attempt: Attempt): Attempt | null {
    return props.text === attempt.text ? null : { text: props.text, failed: false };
  }

  override render() {
    return this.state.failed ? this.props.instead : this.props.children;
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
function refuseLargeTables(mostCells: number) {
  return (tree: MarkdownNode) => {
    if (countTableCells(tree) > mostCells) throw new Error('The tables are too large to draw');
  };
}

function countTableCells(node: MarkdownNode): number {
  const children = node.children ?? [];
  let cells = node.type === 'table' ? (node.align ?? []).length * children.length : 0;
  for (const child of children) cells += countTableCells(child);
  return cells;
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
