/**
 * Extract: the readable text of a page. `read` turns the main content into markdown; `grep` searches the readable lines and names the nearest interactive
 * ancestor's ref. Both outputs are fenced (`fenceUntrusted`): page text is data.
 *
 * `read` works on a CLONE (`cloneNode(true)`), so the page is never touched. A hidden element is found on the live original (the clone has no styles), by walking
 * the original and the clone in step. Then, Readability-style: an explicit `main` / `article` / `[role=main]` holding a good share of the text wins, else the
 * block with the best paragraph score (length, commas, discounted by link density), else the whole body. The conversion to markdown (turndown-style:
 * headings, links, lists, code, tables, emphasis, quotes, images) is written for this project; see NOTICE-extract.md.
 *
 * Exports: `ReadRequest`, `ReadResult`, `GrepRequest`, `GrepResult`, `read`, `grep`, `toMarkdown`, `readableLines`.
 */
import { BrowserDriverResultCode } from "@agent-harness/protocol/BrowserDriverScript";
import type { DriverContext } from "./Bootstrap";
import { fenceUntrusted } from "./Fence";
import { childNodes, getAttribute, localName, NodeKind, nodeType, textData } from "./Primordials";
import { RefPhase } from "./Refs";
import { roleOf } from "./Roles";
import { flatChildren } from "./Visibility";
import { isHidden, isInteractive, pageOrigin, refusal, type SnapshotFailure } from "./Snapshot";

export interface ReadRequest { readonly maxChars: number; readonly scopeRef?: string | null }
export interface ReadResult { readonly text: string; readonly truncated: boolean; readonly documentId: string }
export interface GrepRequest { readonly pattern: string; readonly flags: string; readonly context: number; readonly maxMatches: number }
export interface GrepResult { readonly text: string; readonly matchCount: number; readonly truncated: boolean; readonly documentId: string }

const STRIP_TAGS = new Set(["script", "style", "noscript", "template", "nav", "aside", "footer", "iframe", "frame", "svg", "canvas", "head", "button", "select"]);
const STRIP_ROLES = new Set(["navigation", "complementary", "contentinfo", "banner", "search"]);
const EXPLICIT_MAIN = "main, article, [role=main]";
const MIN_MAIN_SHARE = 0.25;
const MIN_PARAGRAPH = 25;
const MIN_SCORE = 10;
const GREP_LINE_LIMIT = 300;
const GREP_PATTERN_LIMIT = 500;
const SAFE_FLAGS = /^[imsu]*$/;
const TRUNCATED_NOTE = "\n[truncated]";

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

function shouldStrip(original: Element): boolean {
  if (STRIP_TAGS.has(localName(original))) return true;
  if (STRIP_ROLES.has(getAttribute(original, "role")?.trim().toLowerCase() ?? "")) return true;
  return isHidden(original);
}

/** Removes from `copy` every node whose original is stripped; both are walked by position (a clone has the same shape). */
function pruneClone(original: Node, copy: Node): void {
  const originals = Array.from(childNodes(original));
  const copies = Array.from(childNodes(copy));
  const doomed: Node[] = [];
  originals.forEach((child, position) => {
    const twin = copies[position];
    if (twin === undefined || nodeType(child) !== NodeKind.Element) return;
    if (shouldStrip(child as Element)) doomed.push(twin);
    else pruneClone(child, twin);
  });
  for (const node of doomed) (node as ChildNode).remove();
}

const textOf = (element: Element): string => normalize(element.textContent ?? "");

function linkDensity(element: Element): number {
  const total = textOf(element).length;
  if (total === 0) return 1;
  const linked = Array.from(element.querySelectorAll("a")).reduce((sum, anchor) => sum + textOf(anchor).length, 0);
  return Math.min(1, linked / total);
}

/** The element that holds the main content of an already pruned clone. */
function pickContent(body: Element): Element {
  const total = textOf(body).length;
  const explicit = Array.from(body.querySelectorAll(EXPLICIT_MAIN)).sort((a, b) => textOf(b).length - textOf(a).length)[0];
  if (explicit !== undefined && textOf(explicit).length >= total * MIN_MAIN_SHARE) return explicit;
  const scores = new Map<Element, number>();
  for (const paragraph of Array.from(body.querySelectorAll("p, pre, td"))) {
    const text = textOf(paragraph);
    if (text.length < MIN_PARAGRAPH) continue;
    const points = 1 + (text.match(/[,，]/g)?.length ?? 0) + Math.min(Math.floor(text.length / 100), 3);
    const parent = paragraph.parentElement;
    if (parent === null) continue;
    scores.set(parent, (scores.get(parent) ?? 0) + points);
    const grand = parent.parentElement;
    if (grand !== null) scores.set(grand, (scores.get(grand) ?? 0) + points / 2);
  }
  let best: Element | null = null;
  let bestScore = MIN_SCORE;
  for (const [candidate, score] of scores) {
    const adjusted = score * (1 - linkDensity(candidate));
    if (adjusted > bestScore) {
      best = candidate;
      bestScore = adjusted;
    }
  }
  return best ?? body;
}

const collapse = (text: string): string => text.replace(/\s+/g, " ");
const block = (text: string): string => (text.trim() === "" ? "" : `\n\n${text.trim()}\n\n`);

function resolvedUrl(raw: string | null): string | null {
  if (raw === null || raw.trim() === "" || raw.trim().startsWith("#")) return null;
  if (/^\s*javascript:/i.test(raw)) return null;
  try {
    return new URL(raw, globalThis.document?.baseURI).href;
  } catch {
    return raw;
  }
}

function tableRows(table: Element): Element[] {
  const rows: Element[] = [];
  const visit = (node: Node): void => {
    for (const child of Array.from(childNodes(node))) {
      if (nodeType(child) !== NodeKind.Element) continue;
      const tag = localName(child);
      if (tag === "tr") rows.push(child as Element);
      else if (tag !== "table") visit(child);
    }
  };
  visit(table);
  return rows;
}

function convertTable(table: Element): string {
  const rows = tableRows(table).map((row) =>
    Array.from(childNodes(row)).filter((cell) => nodeType(cell) === NodeKind.Element && ["td", "th"].includes(localName(cell))).map((cell) => convertChildren(cell as Element).replace(/\s*\n+\s*/g, " ").replace(/\|/g, "\\|").trim()),
  );
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const pad = (row: string[]): string => `| ${Array.from({ length: width }, (_, index) => row[index] ?? "").join(" | ")} |`;
  const [head, ...rest] = rows as [string[], ...string[][]];
  return block([pad(head), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...rest.map(pad)].join("\n"));
}

function convertList(list: Element, ordered: boolean): string {
  const items = Array.from(childNodes(list)).filter((child) => nodeType(child) === NodeKind.Element && localName(child) === "li") as Element[];
  const lines = items.map((item, position) => {
    const marker = ordered ? `${position + 1}. ` : "- ";
    const body = convertChildren(item).trim().replace(/\n{2,}/g, "\n").replace(/\n/g, `\n${" ".repeat(marker.length)}`);
    return `${marker}${body}`;
  });
  return block(lines.join("\n"));
}

function convertChildren(element: Node): string {
  return Array.from(childNodes(element)).map(convertNode).join("");
}

function convertNode(node: Node): string {
  const kind = nodeType(node);
  if (kind === NodeKind.Text) return collapse(textData(node));
  if (kind !== NodeKind.Element) return "";
  const element = node as Element;
  const tag = localName(element);
  const inner = (): string => convertChildren(element);
  const heading = /^h([1-6])$/.exec(tag);
  if (heading !== null) return block(`${"#".repeat(Number(heading[1]))} ${collapse(inner()).trim()}`);
  switch (tag) {
    case "ul":
      return convertList(element, false);
    case "ol":
      return convertList(element, true);
    case "pre":
      return block(`\`\`\`\n${(element.textContent ?? "").replace(/\n$/, "")}\n\`\`\``);
    case "code":
      return `\`${(element.textContent ?? "").replace(/\s+/g, " ").trim()}\``;
    case "a": {
      const text = collapse(inner()).trim();
      const href = resolvedUrl(getAttribute(element, "href"));
      return text === "" ? "" : href === null ? text : `[${text}](${href})`;
    }
    case "strong":
    case "b":
      return emphasis(inner(), "**");
    case "em":
    case "i":
      return emphasis(inner(), "*");
    case "br":
      return "  \n";
    case "hr":
      return block("---");
    case "blockquote":
      return block(convertChildren(element).trim().split("\n").map((line) => `> ${line}`.trimEnd()).join("\n"));
    case "img": {
      const alt = collapse(getAttribute(element, "alt") ?? "").trim();
      const src = resolvedUrl(getAttribute(element, "src"));
      return alt === "" || src === null ? "" : `![${alt}](${src})`;
    }
    case "table":
      return convertTable(element);
    case "p":
    case "div":
    case "section":
    case "article":
    case "main":
    case "figure":
    case "figcaption":
    case "details":
    case "summary":
    case "dl":
    case "dt":
    case "dd":
    case "header":
    case "address":
      return block(inner());
    default:
      return inner();
  }
}

function emphasis(text: string, mark: string): string {
  const trimmed = collapse(text).trim();
  if (trimmed === "") return text;
  return `${text.startsWith(" ") ? " " : ""}${mark}${trimmed}${mark}${text.endsWith(" ") ? " " : ""}`;
}

/** Markdown of a DOM subtree (turndown-style); blank lines between blocks, no more than one in a row. */
export function toMarkdown(root: Element): string {
  return convertNode(root).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function read(request: ReadRequest, ctx: DriverContext): ReadResult | SnapshotFailure {
  const document = globalThis.document;
  let source: Element = document.body ?? document.documentElement;
  if (request.scopeRef !== undefined && request.scopeRef !== null) {
    const resolved = ctx.refs.resolveRef(request.scopeRef);
    if (resolved.kind !== RefPhase.Live) return refusal(resolved.code);
    source = resolved.element;
  }
  const copy = source.cloneNode(true) as Element;
  pruneClone(source, copy);
  const content = request.scopeRef === undefined || request.scopeRef === null ? pickContent(copy) : copy;
  const markdown = toMarkdown(content);
  const truncated = markdown.length > request.maxChars;
  const text = truncated ? markdown.slice(0, request.maxChars) + TRUNCATED_NOTE : markdown;
  return { text: fenceUntrusted(text, pageOrigin(), ctx.nonce), truncated, documentId: ctx.documentId };
}

const LINE_BREAKERS = new Set([
  "address", "article", "aside", "blockquote", "br", "dd", "details", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4",
  "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "summary", "table", "td", "th", "tr", "ul", "option",
]);
const GREP_SKIPPED = new Set(["script", "style", "noscript", "template", "head", "svg", "canvas"]);

interface ReadableLine { text: string; ref: string | null }

/** The visible text of the page as lines (a line break at each block element), each with the ref of its first interactive ancestor. */
export function readableLines(ctx: DriverContext): ReadableLine[] {
  const lines: ReadableLine[] = [];
  let current: ReadableLine = { text: "", ref: null };
  const flush = (): void => {
    const text = normalize(current.text);
    if (text !== "") lines.push({ text, ref: current.ref });
    current = { text: "", ref: null };
  };
  const walk = (node: Node, owner: Element | null): void => {
    const kind = nodeType(node);
    if (kind === NodeKind.Text) {
      const text = textData(node);
      if (normalize(text) === "") {
        current.text += " ";
        return;
      }
      current.text += text;
      if (current.ref === null && owner !== null) current.ref = ctx.refs.refFor(owner);
      return;
    }
    if (kind !== NodeKind.Element) {
      for (const child of flatChildren(node)) walk(child, owner);
      return;
    }
    const element = node as Element;
    const tag = localName(element);
    if (GREP_SKIPPED.has(tag) || isHidden(element)) return;
    const breaks = LINE_BREAKERS.has(tag);
    if (breaks) flush();
    const own = isInteractive(element, roleOf(element)) ? element : owner;
    for (const child of flatChildren(element)) walk(child, own);
    if (breaks) flush();
  };
  walk(globalThis.document.body ?? globalThis.document.documentElement, null);
  flush();
  return lines;
}

function compile(request: GrepRequest): RegExp | null {
  if (request.pattern === "" || request.pattern.length > GREP_PATTERN_LIMIT || !SAFE_FLAGS.test(request.flags)) return null;
  try {
    return new RegExp(request.pattern, request.flags);
  } catch {
    return null;
  }
}

export function grep(request: GrepRequest, ctx: DriverContext): GrepResult | SnapshotFailure {
  const expression = compile(request);
  if (expression === null) return refusal(BrowserDriverResultCode.InvalidRequest);
  const lines = readableLines(ctx);
  const matching: number[] = [];
  lines.forEach((line, position) => {
    if (expression.test(line.text.slice(0, GREP_LINE_LIMIT))) matching.push(position);
  });
  const shown = matching.slice(0, request.maxMatches);
  const context = Math.max(0, request.context);
  const wanted = new Set<number>();
  for (const position of shown) for (let near = position - context; near <= position + context; near += 1) if (near >= 0 && near < lines.length) wanted.add(near);
  const hits = new Set(shown);
  const out: string[] = [];
  let previous = -2;
  for (const position of [...wanted].sort((a, b) => a - b)) {
    if (previous >= 0 && position > previous + 1) out.push("--");
    const line = lines[position] as ReadableLine;
    const text = line.text.slice(0, GREP_LINE_LIMIT);
    out.push(hits.has(position) ? `${position + 1}: ${text}${line.ref === null ? "" : ` [ref=${line.ref}]`}` : `${position + 1}- ${text}`);
    previous = position;
  }
  const omitted = matching.length - shown.length;
  if (omitted > 0) out.push(`[${omitted} more matches omitted]`);
  const text = out.length === 0 ? "(no matches)" : out.join("\n");
  return { text: fenceUntrusted(text, pageOrigin(), ctx.nonce), matchCount: matching.length, truncated: omitted > 0, documentId: ctx.documentId };
}
