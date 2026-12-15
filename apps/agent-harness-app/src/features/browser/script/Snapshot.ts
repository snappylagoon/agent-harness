/**
 * Snapshot: the page as an indented text tree the model reads, in the format after agent-browser:
 *   `- role "name" [ref=f0e3] [states] value="..." href="..."`
 * Text is `- text "..."`, an iframe is `- iframe [ref=..] src="..." stub=<nonce>` (the host matches the stub to the child frame), an unnamed control carries a
 * hint (`(unnamed button, hint: ...)`), a scroll container is marked `[scrollable]`. Open shadow roots and slots are walked (flat tree).
 *
 * Pipeline (pure steps, no state but the per-context last snapshot):
 *   collect (live DOM -> Item tree) -> prune (`interactiveOnly`: interactive items and the ancestors that give them context) -> flatten (preorder)
 *   -> take (`maxNodes`, `maxTextChars`; the rest is counted) -> lines (refs minted here, so only a shown element gets one) -> fence.
 * The root is the `scopeRef` element (a stale ref is refused with its code), else the topmost open modal (and the output says so), else the body.
 * The whole output is wrapped by `fenceUntrusted` with the page origin: page text is data, never instructions.
 *
 * Exports: `SnapshotResult`, `SnapshotFailure`, `SnapshotOutcome`, `INTERACTIVE_ROLES`, `refusal`, `pageOrigin`, `isInteractive`, `isHidden`, `snapshot`,
 * `snapshotAndDiff`, `previousSnapshot`, `snapshotDiff`, `SnapshotDiff`, `MODAL_NOTE`.
 */
import { BrowserDriverResultCode, BrowserDriverStatus } from "@agent-harness/protocol/BrowserDriverCodes";
import type { BrowserDriverResult, BrowserDriverSnapshotRequest } from "@agent-harness/protocol/BrowserDriverScript";
import type { DriverContext } from "./Bootstrap";
import { fenceUntrusted, FENCE_CLOSE, FENCE_OPEN } from "./Fence";
import { computedValue, getAttribute, hasAttribute, localName, NodeKind, nodeType, randomHex, rootCall, textData } from "./Primordials";
import { accessibleName, NAME_FROM_CONTENT_ROLES, roleOf } from "./Roles";
import { RefPhase } from "./Refs";
import { readStates } from "./States";
import { elementRect, flatChildren, isRenderedNone, looksClickable } from "./Visibility";

export interface SnapshotResult { readonly tree: string; readonly nodeCount: number; readonly truncated: boolean; readonly documentId: string }
export type SnapshotFailure = Exclude<BrowserDriverResult, { readonly status: typeof BrowserDriverStatus.Ok }>;
export type SnapshotOutcome = SnapshotResult | SnapshotFailure;

export const MODAL_NOTE = "[modal dialog open: only the dialog is shown, the rest of the page is behind it]";

/** A refused result with no effect on the page. */
export const refusal = (code: BrowserDriverResultCode): SnapshotFailure => ({ status: BrowserDriverStatus.Refused, code, mutated: false });

/** The page origin the fence names; "null" for an opaque origin. */
export const pageOrigin = (): string => globalThis.location?.origin ?? "null";

export const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  "button", "link", "checkbox", "radio", "textbox", "searchbox", "combobox", "listbox", "option", "slider", "spinbutton", "switch", "tab", "menuitem",
  "menuitemcheckbox", "menuitemradio", "treeitem",
]);
/** Roles that get no line of their own: their children are shown in their place. */
const TRANSPARENT_ROLES = new Set(["presentation", "none", "generic", "paragraph", "emphasis", "strong", "subscript", "superscript", "deletion", "insertion", "code", "math"]);
/** Roles whose own text is the name or the value, so their text children are not repeated. `row` is not here: its cells show the text. */
const TEXT_SUPPRESSING_ROLES = new Set([...NAME_FROM_CONTENT_ROLES].filter((role) => role !== "row").concat(["textbox", "searchbox", "spinbutton"]));
const VALUE_ROLES = new Set(["textbox", "searchbox", "spinbutton", "combobox", "slider", "listbox"]);
const SKIPPED_TAGS = new Set(["script", "style", "noscript", "template", "head", "title", "meta", "link", "base"]);
const FRAME_TAGS = new Set(["iframe", "frame"]);
const SCROLLING = new Set(["auto", "scroll"]);
const COLLECT_LIMIT = 50_000;
const NAME_LIMIT = 200;
const TEXT_LIMIT = 300;
const VALUE_LIMIT = 200;
const HREF_LIMIT = 300;
const STUB_BYTES = 6;
const MODAL_SELECTOR = 'dialog[open], [aria-modal="true"]';

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();
const quote = (text: string, limit: number): string => JSON.stringify(normalize(text).slice(0, limit));

interface Item {
  readonly element: Element | null;
  readonly text: string | null;
  readonly label: string;
  readonly interactive: boolean;
  readonly scrollable: boolean;
  readonly children: Item[];
}

export function isHidden(element: Element): boolean {
  if (hasAttribute(element, "hidden") || getAttribute(element, "aria-hidden") === "true") return true;
  if (localName(element) === "input" && getAttribute(element, "type")?.toLowerCase() === "hidden") return true;
  return isRenderedNone(element);
}

export const isInteractive = (element: Element, role: string | null): boolean => (role !== null && INTERACTIVE_ROLES.has(role)) || looksClickable(element);

function isScrollable(element: Element): boolean {
  const overflow = [computedValue(element, "overflow-y"), computedValue(element, "overflow-x"), computedValue(element, "overflow")];
  if (!overflow.some((value) => SCROLLING.has(value))) return false;
  return element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth;
}

interface Budget { left: number; capped: boolean }

function collect(node: Node, into: Item[], budget: Budget, quiet: boolean): void {
  if (budget.left <= 0) {
    budget.capped = true;
    return;
  }
  const kind = nodeType(node);
  if (kind === NodeKind.Text) {
    const text = quiet ? "" : normalize(textData(node));
    if (text !== "") {
      budget.left -= 1;
      into.push({ element: null, text, label: "text", interactive: false, scrollable: false, children: [] });
    }
    return;
  }
  if (kind !== NodeKind.Element) {
    for (const child of flatChildren(node)) collect(child, into, budget, quiet);
    return;
  }
  const element = node as Element;
  if (SKIPPED_TAGS.has(localName(element)) || isHidden(element)) return;
  const role = roleOf(element);
  const interactive = isInteractive(element, role);
  const scrollable = isScrollable(element);
  const frame = FRAME_TAGS.has(localName(element));
  const shown = (role !== null && !TRANSPARENT_ROLES.has(role)) || interactive || scrollable || frame;
  if (!shown) {
    for (const child of flatChildren(element)) collect(child, into, budget, quiet);
    return;
  }
  budget.left -= 1;
  const item: Item = { element, text: null, label: frame ? "iframe" : role ?? (interactive ? "clickable" : "generic"), interactive, scrollable, children: [] };
  into.push(item);
  if (frame) return;
  const hushed = quiet || (role !== null && TEXT_SUPPRESSING_ROLES.has(role));
  for (const child of flatChildren(element)) collect(child, item.children, budget, hushed);
}

function prune(items: readonly Item[], interactiveOnly: boolean): Item[] {
  if (!interactiveOnly) return [...items];
  const kept: Item[] = [];
  for (const item of items) {
    if (item.text !== null) continue;
    const children = prune(item.children, true);
    if (item.interactive || children.length > 0) kept.push({ ...item, children });
  }
  return kept;
}

function flatten(items: readonly Item[], depth: number, out: { item: Item; depth: number }[]): void {
  for (const item of items) {
    out.push({ item, depth });
    flatten(item.children, depth + 1, out);
  }
}

const stubs = new WeakMap<Element, string>();
const stubOf = (frame: Element): string => {
  let stub = stubs.get(frame);
  if (stub === undefined) {
    stub = randomHex(STUB_BYTES);
    stubs.set(frame, stub);
  }
  return stub;
};

function headingLevel(element: Element): number | null {
  const tag = /^h([1-6])$/.exec(localName(element));
  if (tag !== null) return Number(tag[1]);
  const level = Number.parseInt(getAttribute(element, "aria-level") ?? "", 10);
  return Number.isFinite(level) && level > 0 ? level : null;
}

function resolvedHref(element: Element): string | null {
  const raw = getAttribute(element, "href");
  if (raw === null || raw.trim() === "") return null;
  try {
    return new URL(raw, globalThis.document?.baseURI).href;
  } catch {
    return raw;
  }
}

/** What tells an unnamed control apart: an icon's title or symbol, an id, a test id, its box position. */
function hintFor(element: Element): string {
  const hints: string[] = [];
  const title = element.querySelector("svg title")?.textContent ?? "";
  if (normalize(title) !== "") hints.push(`icon svg title ${quote(title, 60)}`);
  const use = element.querySelector("svg use");
  const symbol = use === null ? null : getAttribute(use, "href") ?? getAttribute(use, "xlink:href");
  if (symbol !== null) hints.push(`icon ${quote(symbol, 60)}`);
  for (const attribute of ["id", "name", "data-testid", "data-test", "class"]) {
    const value = getAttribute(element, attribute);
    if (value !== null && normalize(value) !== "") hints.push(`${attribute}=${quote(value, 40)}`);
  }
  const rect = elementRect(element);
  if (rect.width > 0 && rect.height > 0) hints.push(`at ${Math.round(rect.x)},${Math.round(rect.y)}`);
  return hints.length === 0 ? "no hint" : `hint: ${hints.join("; ")}`;
}

function stateFlags(element: Element): string[] {
  const states = readStates(element);
  const flags: string[] = [];
  if (states.disabled) flags.push("disabled");
  if (states.checked === true) flags.push("checked");
  else if (states.checked === "mixed") flags.push("checked=mixed");
  if (states.expanded !== null) flags.push(states.expanded ? "expanded" : "collapsed");
  if (states.selected === true) flags.push("selected");
  if (states.pressed === true) flags.push("pressed");
  else if (states.pressed === "mixed") flags.push("pressed=mixed");
  if (states.readonly) flags.push("readonly");
  if (states.required) flags.push("required");
  if (states.invalid) flags.push("invalid");
  return flags;
}

function lineFor(item: Item, depth: number, ctx: DriverContext): string {
  const indent = "  ".repeat(depth);
  const element = item.element;
  if (element === null) return `${indent}- text ${quote(item.text ?? "", TEXT_LIMIT)}`;
  const role = roleOf(element);
  const name = normalize(accessibleName(element)).slice(0, NAME_LIMIT);
  const parts = [`- ${item.label}`];
  if (name !== "") parts.push(JSON.stringify(name));
  parts.push(`[ref=${ctx.refs.refFor(element)}]`);
  const level = role === "heading" ? headingLevel(element) : null;
  if (level !== null) parts.push(`[level=${level}]`);
  for (const flag of stateFlags(element)) parts.push(`[${flag}]`);
  if (item.scrollable) parts.push("[scrollable]");
  if (role !== null && VALUE_ROLES.has(role)) {
    const value = readStates(element).value;
    if (value !== null && value !== "") parts.push(`value=${quote(value, VALUE_LIMIT)}`);
  }
  const href = role === "link" ? resolvedHref(element) : null;
  if (href !== null) parts.push(`href=${quote(href, HREF_LIMIT)}`);
  if (item.label === "iframe") {
    const src = getAttribute(element, "src");
    if (src !== null) parts.push(`src=${quote(src, HREF_LIMIT)}`);
    parts.push(`stub=${stubOf(element)}`);
  }
  if (item.interactive && name === "" && item.label !== "iframe") parts.push(`(unnamed ${item.label}, ${hintFor(element)})`);
  return indent + parts.join(" ");
}

function topmostModal(): Element | null {
  const found = rootCall<ArrayLike<Element>>("querySelectorAll")(globalThis.document, MODAL_SELECTOR);
  const open = Array.from(found ?? []).filter((element) => !isHidden(element));
  return open.length === 0 ? null : (open[open.length - 1] as Element);
}

const lastLines = new WeakMap<DriverContext, string>();

/** The last snapshot of this context as plain lines (no fence); null before the first one. */
export const previousSnapshot = (ctx: DriverContext): string | null => lastLines.get(ctx) ?? null;

export function snapshot(request: BrowserDriverSnapshotRequest, ctx: DriverContext): SnapshotOutcome {
  let root: Element | null = null;
  let modal = false;
  if (request.scopeRef !== null) {
    const resolved = ctx.refs.resolveRef(request.scopeRef);
    if (resolved.kind !== RefPhase.Live) return refusal(resolved.code);
    root = resolved.element;
  } else {
    root = topmostModal();
    modal = root !== null;
    root ??= globalThis.document.body ?? globalThis.document.documentElement;
  }
  const budget: Budget = { left: COLLECT_LIMIT, capped: false };
  const collected: Item[] = [];
  collect(root, collected, budget, false);
  const flat: { item: Item; depth: number }[] = [];
  flatten(prune(collected, request.interactiveOnly), 0, flat);

  const lines: string[] = modal ? [MODAL_NOTE] : [];
  let chars = lines.join("\n").length;
  let taken = 0;
  for (const { item, depth } of flat) {
    if (taken >= request.maxNodes) break;
    const line = lineFor(item, depth, ctx);
    if (chars + line.length + 1 > request.maxTextChars) break;
    lines.push(line);
    chars += line.length + 1;
    taken += 1;
  }
  const remaining = flat.length - taken;
  const truncated = remaining > 0 || budget.capped;
  if (truncated) lines.push(`[truncated: ${remaining}${budget.capped ? "+" : ""} more nodes]`);
  const plain = lines.join("\n");
  lastLines.set(ctx, plain);
  return { tree: fenceUntrusted(plain, pageOrigin(), ctx.nonce), nodeCount: taken, truncated, documentId: ctx.documentId };
}

export interface SnapshotDiff { readonly added: string[]; readonly removed: string[]; readonly changed: { before: string; after: string }[] }

const REF = /\[ref=([^\]\s]+)\]/;
const isFenceLine = (line: string): boolean => line.startsWith(`[${FENCE_OPEN} `) || line.startsWith(`[${FENCE_CLOSE} `);
const linesOf = (tree: string): string[] => tree.split("\n").filter((line) => line.trim() !== "" && !isFenceLine(line));

/** What changed between two trees (fenced or not): a line is identified by its ref, a line without one by its text. Indentation is ignored. */
export function snapshotDiff(previous: string, next: string): SnapshotDiff {
  const index = (tree: string): Map<string, string[]> => {
    const map = new Map<string, string[]>();
    for (const line of linesOf(tree)) {
      const trimmed = line.trim();
      const key = REF.exec(trimmed)?.[1] ?? `text:${trimmed}`;
      map.set(key, [...(map.get(key) ?? []), trimmed]);
    }
    return map;
  };
  const before = index(previous);
  const after = index(next);
  const diff: SnapshotDiff = { added: [], removed: [], changed: [] };
  for (const [key, lines] of after) {
    const old = before.get(key) ?? [];
    lines.forEach((line, position) => {
      const was = old[position];
      if (was === undefined) diff.added.push(line);
      else if (was !== line) diff.changed.push({ before: was, after: line });
    });
  }
  for (const [key, lines] of before) {
    const now = after.get(key) ?? [];
    for (const line of lines.slice(now.length)) diff.removed.push(line);
  }
  return diff;
}

/** A snapshot and, when this context had one before, what changed since it. */
export function snapshotAndDiff(request: BrowserDriverSnapshotRequest, ctx: DriverContext): { outcome: SnapshotOutcome; diff: SnapshotDiff | null } {
  const before = previousSnapshot(ctx);
  const outcome = snapshot(request, ctx);
  return { outcome, diff: before === null || "status" in outcome ? null : snapshotDiff(before, previousSnapshot(ctx) ?? "") };
}
