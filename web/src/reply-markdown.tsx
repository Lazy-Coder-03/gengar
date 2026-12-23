import './reply-markdown.css';
import { type ComponentProps, createContext, type ReactNode, useContext } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const InsideLink = createContext(false);

const components: Components = {
  // The page's own headings are the first two levels.
  h1: 'h3',
  h2: 'h4',
  h3: 'h5',
  h4: 'h6',
  h5: 'h6',
  a: ({ href, children }) => <ReplyLink address={href}>{children}</ReplyLink>,
  img: ReplyImage,
  pre: CodeBlock,
  table: TableBox,
};

// A reply can repeat text from anywhere, so nothing in it may run or load by itself.
export function ReplyMarkdown({ text }: { text: string }) {
  return (
    <div className="reply-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        // The way back from a footnote is an address inside the page, which is never a link.
        remarkRehypeOptions={{ footnoteBackContent: () => '' }}
        urlTransform={safeAddress}
        components={components}
      >
        {text}
      </Markdown>
    </div>
  );
}

// The slashes matter: a browser reads `https:chats/1` as an address on this page's own site.
function safeAddress(address: string): string | undefined {
  return /^(https?:\/\/|mailto:)/i.test(address) ? address : undefined;
}

function ReplyLink({ address, children }: { address: string | undefined; children: ReactNode }) {
  if (address === undefined) return children;
  return (
    <a href={address} target="_blank" rel="noopener noreferrer">
      <InsideLink value={true}>{children}</InsideLink>
    </a>
  );
}

// Loading an image would tell its server that the reply was read, and could carry text out.
function ReplyImage({ src, alt }: ComponentProps<'img'>) {
  const insideLink = useContext(InsideLink);
  const name = alt ? `Image: ${alt}` : 'Image';
  // A link cannot hold another link, so the outer one stays.
  if (insideLink) return name;
  return <ReplyLink address={src}>{name}</ReplyLink>;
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
