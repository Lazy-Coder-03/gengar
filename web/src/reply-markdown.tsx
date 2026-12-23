import './reply-markdown.css';
import {
  Component,
  type ComponentProps,
  createContext,
  memo,
  type ReactNode,
  useContext,
} from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';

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
  pre: CodeBlock,
  table: TableBox,
};

// A reply can repeat text from anywhere, so nothing in it may run or load by itself.
export const ReplyMarkdown = memo(function ReplyMarkdown({ text }: { text: string }) {
  return (
    <div className="reply-markdown">
      {hasLongRunOfMarks(text) ? (
        <PlainText text={text} />
      ) : (
        <PlainTextOnFailure text={text}>
          <Markdown
            remarkPlugins={[remarkGfm, refuseLargeTables]}
            // The way back from a footnote is an address inside the page, which is never a link.
            remarkRehypeOptions={{ footnoteBackContent: () => '' }}
            urlTransform={safeAddress}
            components={components}
          >
            {text}
          </Markdown>
        </PlainTextOnFailure>
      )}
    </div>
  );
});

function PlainText({ text }: { text: string }) {
  return <p className="reply-markdown-plain">{text}</p>;
}

type Attempt = { text: string; failed: boolean };

class PlainTextOnFailure extends Component<{ text: string; children: ReactNode }, Attempt> {
  override state: Attempt = { text: this.props.text, failed: false };

  static getDerivedStateFromError(): Partial<Attempt> {
    return { failed: true };
  }

  // More of an arriving reply can make it possible to draw, so a new text is tried again.
  static getDerivedStateFromProps(props: { text: string }, attempt: Attempt): Attempt | null {
    return props.text === attempt.text ? null : { text: props.text, failed: false };
  }

  override render() {
    return this.state.failed ? <PlainText text={this.props.text} /> : this.props.children;
  }
}

// The parser works for seconds on emphasis nested this deep.
function hasLongRunOfMarks(text: string): boolean {
  return /([*_~])\1{100}/.test(text);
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

// The slashes matter: a browser reads `https:chats/1` as an address on this page's own site.
function safeAddress(address: string): string | undefined {
  if (/^mailto:/i.test(address)) return address;
  if (!/^https?:\/\//i.test(address) || !URL.canParse(address)) return undefined;
  // In `https://bank.example@evil.example` the first name is only a user name.
  const { username, password } = new URL(address);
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
    const mailAddress = address.slice('mailto:'.length);
    return text === mailAddress || text === address ? undefined : mailAddress;
  }
  // A bare `www.` address in the text is linked as http.
  const namedAddress = text.startsWith('www.') ? `http://${text}` : text;
  const start = namedAddress.slice(0, origin.length).toLowerCase();
  const next = namedAddress.charAt(origin.length);
  // `https://a.example.evil.example` begins with an origin but names another host.
  return start === origin && ['', '/', '?', '#'].includes(next) ? undefined : host;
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
