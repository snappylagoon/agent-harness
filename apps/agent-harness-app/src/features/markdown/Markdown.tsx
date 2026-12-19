import { Fragment, memo } from "react";
import { Block, Streamdown, defaultRemarkPlugins } from "streamdown";
import type { BlockProps, Components, StreamdownProps } from "streamdown";
import { useHighlightedCode } from "@/components/ui/hooks/use-highlighted-code";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { native } from "../../native/Native";
import { probeRender } from "../../lib/RenderProbe";
import { splitBlocks } from "./Blocks";
import { safeLinkUrl } from "./Sanitize";

// The only way untrusted text reaches the page as formatted content. Raw HTML in the text is shown as text, a link is opened outside
// the app only after the person confirms the address, and an image is never fetched (a remote image is a tracking beacon and a way to
// leak what the model saw): it shows its alt text and the address instead.

const LINK = "text-primary underline underline-offset-4 hover:opacity-80";
const BLOCKED = "text-muted-foreground line-through decoration-dotted";
const CODE = "rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.8125rem]";

/** Reuse the app's lazy Shiki loader and incremental line cache; keep our own code surface and typography. */
function HighlightedCode({ text, language, className }: { text: string; language: string; className: string }) {
  const lines = useHighlightedCode(text, language);
  return <code className={`${className} ${CODE}`} data-language={language}>
    {lines.map((line, index) => <Fragment key={index}>{index === 0 ? null : "\n"}{line}</Fragment>)}
    {text.endsWith("\n") ? "\n" : null}
  </code>;
}

const MarkdownCode: NonNullable<Components["code"]> = ({ children, className }) => {
  const language = /\blanguage-([^\s]+)/.exec(className ?? "")?.[1];
  return language !== undefined && className !== undefined && typeof children === "string"
    ? <HighlightedCode key={language} text={children} language={language} className={className} />
    : <code className={className === undefined ? CODE : `${className} ${CODE}`}>{children}</code>;
};

// The look of formatted text: Tailwind classes on each element (there is no typography plugin and no global element CSS).
const components: Components = {
  // Explicit margins retain our spacing over Streamdown's first/last-child resets.
  p: ({ children }) => <p className="mb-2! last:mb-0!">{children}</p>,
  h1: ({ children }) => <h1 className="mt-3! mb-2! text-lg font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-3! mb-2! text-base font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-3! mb-1! text-sm font-semibold">{children}</h3>,
  h4: ({ children }) => <h4 className="mt-2! mb-1! text-sm font-medium">{children}</h4>,
  h5: ({ children }) => <h5 className="mt-2! mb-1! text-sm font-medium">{children}</h5>,
  h6: ({ children }) => <h6 className="mt-2! mb-1! text-sm font-medium">{children}</h6>,
  ul: ({ children }) => <ul className="mb-2! list-disc pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="mb-2! list-decimal pl-5">{children}</ol>,
  li: ({ children }) => <li>{children}</li>,
  strong: ({ children }) => <strong>{children}</strong>,
  em: ({ children }) => <em>{children}</em>,
  blockquote: ({ children }) => <blockquote className="mb-2! border-l-2 pl-3 text-muted-foreground">{children}</blockquote>,
  hr: () => <hr className="my-3!" />,
  pre: ({ children }) => <pre className="mb-2! overflow-auto rounded-md bg-muted p-2 font-mono text-[0.8125rem] [&_code]:bg-transparent [&_code]:p-0">{children}</pre>,
  code: MarkdownCode,
  table: ({ children }) => <Table className="mb-2!">{children}</Table>,
  thead: ({ children }) => <TableHeader>{children}</TableHeader>,
  tbody: ({ children }) => <TableBody>{children}</TableBody>,
  tr: ({ children }) => <TableRow>{children}</TableRow>,
  th: ({ children, style }) => <TableHead style={style}>{children}</TableHead>,
  td: ({ children, style }) => <TableCell style={style}>{children}</TableCell>,
  a({ href, children }) {
    const url = href === undefined ? null : safeLinkUrl(href);
    if (url === null) {
      return <span className={BLOCKED}>{children}</span>;
    }
    return (
      <a
        className={LINK}
        href={url}
        rel="noreferrer noopener"
        onClick={(event) => {
          event.preventDefault();
          if (url.startsWith("#")) {
            return;
          }
          if (window.confirm(`Open this link outside the app?\n\n${url}`)) {
            void native.openExternal(url);
          }
        }}
      >
        {children}
      </a>
    );
  },
  img({ alt, src }) {
    return (
      <span className="text-muted-foreground italic" title={src}>
        [image: {alt === undefined || alt === "" ? "no description" : alt}]
      </span>
    );
  },
};

const urlTransform = (url: string): string => safeLinkUrl(url) ?? "";
const noPlugins: [] = [];
const remarkPlugins = Object.values(defaultRemarkPlugins);
const singleBlock = (text: string): string[] => [text];
const linkSafety = { enabled: false } as const; // Our link component owns confirmation and native opening.

/** Memoized top-level block: only changed content or a streaming/completed boundary renders it again. */
const StreamdownBlock = memo(function StreamdownBlock(props: BlockProps) {
  probeRender("markdown-block");
  return <Block {...props} />;
});

/** One theme and safety policy for every formatted surface; GFM enables tables while raw HTML stays disabled. */
const markdownOptions = {
  components, urlTransform, remarkPlugins, rehypePlugins: noPlugins,
  controls: false, linkSafety, BlockComponent: StreamdownBlock,
  className: "min-w-0 break-words space-y-0", parseIncompleteMarkdown: false,
} satisfies Omit<StreamdownProps, "children">;

/** A whole Markdown fragment, including cross-block link definitions. */
export const MarkdownBlock = memo(function MarkdownBlock({ text }: { readonly text: string }) {
  return <Streamdown {...markdownOptions} parseMarkdownIntoBlocksFn={singleBlock}>{text}</Streamdown>;
});

export const Markdown = memo(function Markdown({ children, streaming = false }: { children: string; streaming?: boolean }) {
  return <Streamdown {...markdownOptions} parseMarkdownIntoBlocksFn={splitBlocks} parseIncompleteMarkdown={streaming} isAnimating={streaming}>{children}</Streamdown>;
});
