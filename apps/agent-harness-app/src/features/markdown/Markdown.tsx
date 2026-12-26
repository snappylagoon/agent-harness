import { createContext, memo, useRef, isValidElement, lazy, Suspense, useContext } from "react";
import type { ReactElement, ReactNode } from "react";
import type { Element, RootContent } from "hast";
import { math } from "@streamdown/math";
import type { DiagramPlugin, MermaidConfig } from "@streamdown/mermaid";
import "./RichBlocks.css";
import "katex/dist/katex.min.css";
import { Block, Streamdown, defaultRemarkPlugins, defaultComponents, extractTableDataFromElement, tableDataToMarkdown, StreamdownContext } from "streamdown";
import type { BlockProps, Components, StreamdownProps } from "streamdown";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import { native } from "../../native/Native";
import { probeRender } from "../../lib/RenderProbe";
import { splitBlocks } from "./Blocks";
import { remarkTypedText } from "./TypedText";
import { safeLinkUrl } from "./Sanitize";
import { parseFileLink, type FileLinkTarget } from "./FileLink";
import { RichBlock } from "./RichBlock";
import { CodeFence } from "./CodeFence";
import { MarkdownImage } from "./MarkdownImage";
const VegaChart = lazy(() => import("./VegaChart"));


const LINK = "text-primary underline underline-offset-4 hover:opacity-80";
const BLOCKED = "text-muted-foreground line-through decoration-dotted";
const CODE = "rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.8125rem]";

const MarkdownCode: NonNullable<Components["code"]> = ({ children, className }) => <code className={className === undefined ? CODE : `${className} ${CODE}`}>{children}</code>;

function nodeText(node: RootContent): string {
  return node.type === "text" ? node.value : "children" in node ? node.children.map(nodeText).join("") : "";
}
function mathSource(node: Element): string {
  if (node.tagName === "annotation") return nodeText(node);
  for (const child of node.children) {
    if (child.type === "element") { const source = mathSource(child); if (source !== "") return source; }
  }
  return "";
}
const DefaultCode = defaultComponents.code!;
const MarkdownPre: NonNullable<Components["pre"]> = ({ children, node }) => {
  const { isAnimating } = useContext(StreamdownContext);
  const code = node?.children.find((child): child is Element => child.type === "element" && child.tagName === "code");
  const source = code === undefined ? "" : nodeText(code);
  const className = code?.properties.className;
  const language = /language-([^\s]+)/.exec(Array.isArray(className) ? className.join(" ") : String(className ?? ""))?.[1] ?? "text";
  if (language === "vega-lite" || language === "vega") return <RichBlock type={language === "vega" ? "Vega" : "Vega-Lite"} copyText={() => source}><Suspense fallback={<p role="status" className="p-3 text-xs text-muted-foreground">Loading chart?</p>}><VegaChart source={source} language={language} streaming={isAnimating} /></Suspense></RichBlock>;
  if (language !== "mermaid") return <CodeFence text={source} language={language} />;
  return <RichBlock type="Mermaid" copyText={() => source}>
    {language === "mermaid" && isValidElement(children)
      ? <DefaultCode {...(children as ReactElement<{ children: string; className?: string }>).props} data-block="true" />
      : <pre className="overflow-auto rounded-b-md bg-muted p-2 font-mono text-[0.8125rem] [&_code]:bg-transparent [&_code]:p-0">{children}</pre>}
  </RichBlock>;
};
const MarkdownTable: NonNullable<Components["table"]> = ({ children }) => {
  const root = useRef<HTMLDivElement>(null);
  return <RichBlock type="Table" transparent copyText={() => {
    const table = root.current?.querySelector("table");
    return table == null ? "" : tableDataToMarkdown(extractTableDataFromElement(table));
  }}><div ref={root}><Table>{children}</Table></div></RichBlock>;
};
const Slots = createContext<readonly ReactNode[]>([]);
const MarkdownSpan: NonNullable<Components["span"]> = ({ children, className, node, ...props }) => {
  const slots = useContext(Slots);
  if (className?.split(" ").includes("katex-display") && node !== undefined) {
    return <RichBlock type="KaTeX" copyText={() => mathSource(node)}><div className="overflow-x-auto bg-muted"><span className={className}>{children}</span></div></RichBlock>;
  }
  const at = (props as { readonly "data-slot-at"?: string })["data-slot-at"];
  if (at !== undefined) return <>{slots[Number(at)]}</>;
  return <span {...props} className={className}>{children}</span>;
};

const components: Components = {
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
  pre: MarkdownPre,
  span: MarkdownSpan,
  code: MarkdownCode,
  table: MarkdownTable,
  thead: ({ children }) => <TableHeader>{children}</TableHeader>,
  tbody: ({ children }) => <TableBody>{children}</TableBody>,
  tr: ({ children }) => <TableRow>{children}</TableRow>,
  th: ({ children, style }) => <TableHead style={style}>{children}</TableHead>,
  td: ({ children, style }) => <TableCell style={style}>{children}</TableCell>,
  a: MarkdownLink,
  img: ({ alt, src }) => <MarkdownImage {...(alt === undefined ? {} : { alt })} {...(src === undefined ? {} : { src })} />,

};

const OpenFileLink = createContext<((target: FileLinkTarget) => void) | undefined>(undefined);

export function MarkdownLink({ href, children }: { href?: string; children?: ReactNode; node?: Element }) {
  const openFile = useContext(OpenFileLink);
  const url = href === undefined ? null : safeLinkUrl(href);
  const file = url === null && href !== undefined && openFile !== undefined ? parseFileLink(href) : null;
  if (file !== null && openFile !== undefined) {
    return <button type="button" className={`${LINK} inline text-left`} onClick={() => openFile(file)}>{children}</button>;
  }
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
}

const urlTransform = (url: string): string => safeLinkUrl(url) ?? "";
const transcriptUrlTransform: NonNullable<StreamdownProps["urlTransform"]> = (url, key, node) =>
  safeLinkUrl(url) ?? (key === "href" && node.tagName === "a" && parseFileLink(url) !== null ? url : "");
const noPlugins: [] = [];
const mermaid: DiagramPlugin = {
  name: "mermaid", type: "diagram", language: "mermaid",
  getMermaid(initial) {
    let config: MermaidConfig = initial ?? {};
    return {
      initialize(next) { config = next; },
      async render(id, source) {
        const { createMermaidPlugin } = await import("@streamdown/mermaid");
        return createMermaidPlugin().getMermaid({ ...config, securityLevel: "strict", flowchart: { ...config.flowchart, htmlLabels: false } }).render(id, source);
      },
    };
  },
};
const remarkPlugins = Object.values(defaultRemarkPlugins);
const singleBlock = (text: string): string[] => [text];
const linkSafety = { enabled: false } as const;

const StreamdownBlock = memo(function StreamdownBlock(props: BlockProps) {
  probeRender("markdown-block");
  return <Block {...props} />;
});

const markdownOptions = {
  components, urlTransform, remarkPlugins, rehypePlugins: noPlugins,
  plugins: { math, mermaid },
  mermaid: { config: { securityLevel: "strict", flowchart: { htmlLabels: false } } },
  controls: false, linkSafety, BlockComponent: StreamdownBlock,
  className: "min-w-0 break-words space-y-0", parseIncompleteMarkdown: false,
} satisfies Omit<StreamdownProps, "children">;

export const MarkdownBlock = memo(function MarkdownBlock({ text }: { readonly text: string }) {
  return <Streamdown {...markdownOptions} parseMarkdownIntoBlocksFn={singleBlock}>{text}</Streamdown>;
});

export const DocumentMarkdown = memo(function DocumentMarkdown({ text, link, rehypePlugins }: {
  readonly text: string;
  readonly link: typeof MarkdownLink;
  readonly rehypePlugins: NonNullable<StreamdownProps["rehypePlugins"]>;
}) {
  return <Streamdown {...markdownOptions} mode="static" skipHtml components={{ ...components, a: link }} rehypePlugins={rehypePlugins}>{text}</Streamdown>;
});

/** A person's message. `text` carries `slotMark(n)` where `slots[n]` goes; `raws[n]` is what was typed there, for code. */
export function TypedMarkdown({ text, slots, raws }: { readonly text: string; readonly slots: readonly ReactNode[]; readonly raws: readonly string[] }) {
  return (
    <Slots.Provider value={slots}>
      <Streamdown key={raws.join("\n")} {...markdownOptions} remarkPlugins={[...remarkPlugins, [remarkTypedText, { raws }]]} parseMarkdownIntoBlocksFn={singleBlock}>{text}</Streamdown>
    </Slots.Provider>
  );
}

export const Markdown = memo(function Markdown({ children, streaming = false, openFile }: {
  children: string;
  streaming?: boolean;
  openFile?: ((target: FileLinkTarget) => void) | undefined;
}) {
  return <OpenFileLink.Provider value={openFile}>
    <Streamdown {...markdownOptions} urlTransform={openFile === undefined ? urlTransform : transcriptUrlTransform} parseMarkdownIntoBlocksFn={splitBlocks} parseIncompleteMarkdown={streaming} isAnimating={streaming}>{children}</Streamdown>
  </OpenFileLink.Provider>;
});
