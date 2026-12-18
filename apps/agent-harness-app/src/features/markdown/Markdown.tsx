import { memo } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";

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

// The look of formatted text: Tailwind classes on each element (there is no typography plugin and no global element CSS).
const components: Components = {
  p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
  h1: ({ children }) => <h1 className="mt-3 mb-2 text-lg font-semibold">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-3 mb-2 text-base font-semibold">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-3 mb-1 text-sm font-semibold">{children}</h3>,
  h4: ({ children }) => <h4 className="mt-2 mb-1 text-sm font-medium">{children}</h4>,
  h5: ({ children }) => <h5 className="mt-2 mb-1 text-sm font-medium">{children}</h5>,
  h6: ({ children }) => <h6 className="mt-2 mb-1 text-sm font-medium">{children}</h6>,
  ul: ({ children }) => <ul className="mb-2 list-disc pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="mb-2 list-decimal pl-5">{children}</ol>,
  blockquote: ({ children }) => <blockquote className="mb-2 border-l-2 pl-3 text-muted-foreground">{children}</blockquote>,
  hr: () => <hr className="my-3" />,
  pre: ({ children }) => <pre className="mb-2 overflow-auto rounded-md bg-muted p-2 font-mono text-[0.8125rem] [&_code]:bg-transparent [&_code]:p-0">{children}</pre>,
  code: ({ children, className }) => <code className={className === undefined ? CODE : `${className} ${CODE}`}>{children}</code>,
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

/** One top-level block: parsed once (it only renders again when its own text changes), so a streamed answer parses its finished blocks once and only the open block per delta. */
export const MarkdownBlock = memo(function MarkdownBlock({ text }: { readonly text: string }) {
  probeRender("markdown-block");
  return <ReactMarkdown components={components} urlTransform={urlTransform}>{text}</ReactMarkdown>;
});

export const Markdown = memo(function Markdown({ children }: { children: string }) {
  return (
    <div className="min-w-0 break-words">
      {splitBlocks(children).map((text, index) => <MarkdownBlock key={index} text={text} />)}
    </div>
  );
});
