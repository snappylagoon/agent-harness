/**
 * Roles: the ARIA role of an element, its accessible name and its description. A compact implementation of the HTML-AAM / accname
 * subset the snapshot needs, written for this project (it is NOT a copy of Playwright's `roleUtils.ts`; see NOTICE.md). Open shadow roots and
 * slots are walked through `flatChildren`.
 *
 * Exports: `implicitRole(el)`, `roleOf(el)` (explicit first token, else implicit), `accessibleName(el)`, `accessibleDescription(el)`, `NAME_FROM_CONTENT_ROLES`.
 */
import { getAttribute, getRootNode, hasAttribute, localName, NodeKind, nodeType, textData, control, rootCall } from "./Primordials";
import { flatChildren, flatParent, isRenderedNone } from "./Visibility";


const TAG_ROLES: Readonly<Record<string, string>> = {
  article: "article", aside: "complementary", button: "button", datalist: "listbox", dd: "definition", dfn: "term", details: "group", dialog: "dialog", dt: "term",
  fieldset: "group", figure: "figure", footer: "contentinfo", form: "form", h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading",
  header: "banner", hr: "separator", li: "listitem", main: "main", math: "math", menu: "list", meter: "meter", nav: "navigation", ol: "list", ul: "list",
  optgroup: "group", option: "option", output: "status", p: "paragraph", progress: "progressbar", section: "region", table: "table", tbody: "rowgroup", thead: "rowgroup",
  tfoot: "rowgroup", td: "cell", th: "columnheader", tr: "row", textarea: "textbox", caption: "caption", blockquote: "blockquote", code: "code", em: "emphasis",
  strong: "strong", sub: "subscript", sup: "superscript", del: "deletion", ins: "insertion", dl: "list",
};

const INPUT_ROLES: Readonly<Record<string, string | null>> = {
  button: "button", image: "button", reset: "button", submit: "button", file: "button", checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton",
  search: "searchbox", hidden: null,
};

/** Roles whose name may come from their content. */
export const NAME_FROM_CONTENT_ROLES: ReadonlySet<string> = new Set([
  "button", "cell", "checkbox", "columnheader", "gridcell", "heading", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "row", "rowheader",
  "switch", "tab", "tooltip", "treeitem", "caption", "term", "definition",
]);

const INLINE_TAGS = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "i", "kbd", "label", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var"]);
const LABELABLE = new Set(["input", "select", "textarea", "button", "meter", "progress", "output"]);

const attr = (element: Element, name: string): string | null => getAttribute(element, name);
const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The role HTML gives the element by its tag and attributes; null for none (a generic container). */
export function implicitRole(element: Element): string | null {
  const tag = localName(element);
  if (tag === "a" || tag === "area") return hasAttribute(element, "href") ? "link" : null;
  if (tag === "img") return attr(element, "alt") === "" ? "presentation" : "img";
  if (tag === "input") {
    const type = (control<string>(element, "type") ?? attr(element, "type") ?? "text").toLowerCase();
    if (type in INPUT_ROLES) return INPUT_ROLES[type] ?? null;
    return hasAttribute(element, "list") ? "combobox" : "textbox";
  }
  if (tag === "select") {
    const multiple = control<boolean>(element, "multiple") === true || hasAttribute(element, "multiple");
    const size = Number.parseInt(attr(element, "size") ?? "1", 10);
    return multiple || size > 1 ? "listbox" : "combobox";
  }
  return TAG_ROLES[tag] ?? null;
}

/** The explicit `role` attribute's first token when there is one, else the implicit role. */
export function roleOf(element: Element): string | null {
  const explicit = (attr(element, "role") ?? "").trim().toLowerCase().split(/\s+/)[0];
  return explicit ? explicit : implicitRole(element);
}

function byId(element: Element, id: string): Element | null {
  const root = getRootNode(element);
  const found = rootCall<Element | null>("getElementById")(root, id);
  return found ?? null;
}

function referenced(element: Element, attribute: string): Element[] {
  return (attr(element, attribute) ?? "").split(/\s+/).filter(Boolean).map((id) => byId(element, id)).filter((found): found is Element => found !== null);
}

interface Walk { readonly visited: Set<Element>; readonly skip: Element | null }

function labelsOf(element: Element): Element[] {
  const labels: Element[] = [];
  const id = attr(element, "id");
  const root = getRootNode(element);
  if (id) for (const label of Array.from(rootCall<ArrayLike<Element>>("querySelectorAll")(root, "label[for]") ?? [])) if (attr(label, "for") === id) labels.push(label);
  for (let parent = flatParent(element); parent !== null; parent = flatParent(parent)) {
    if (nodeType(parent) === NodeKind.Element && localName(parent) === "label" && !labels.includes(parent as Element) && !hasAttribute(parent as Element, "for")) labels.push(parent as Element);
  }
  return labels;
}

function firstChild(element: Element, tag: string): Element | null {
  for (const child of flatChildren(element)) if (nodeType(child) === NodeKind.Element && localName(child) === tag) return child as Element;
  return null;
}

function nativeName(element: Element, walk: Walk): string | null {
  const tag = localName(element);
  if (tag === "img" || tag === "area") return attr(element, "alt");
  if (tag === "input") {
    const type = (control<string>(element, "type") ?? "text").toLowerCase();
    if (type === "image") return attr(element, "alt") || (attr(element, "value") ?? null);
    if (["button", "submit", "reset"].includes(type)) {
      const value = control<string>(element, "value") ?? attr(element, "value");
      if (value) return value;
      if (type !== "button") return type === "submit" ? "Submit" : "Reset";
    }
  }
  if (LABELABLE.has(tag)) {
    const text = labelsOf(element).map((label) => contentText(label, { visited: walk.visited, skip: element })).filter(Boolean).join(" ");
    if (text) return text;
  }
  if (tag === "fieldset") {
    const legend = firstChild(element, "legend");
    return legend ? contentText(legend, walk) : null;
  }
  if (tag === "figure") {
    const caption = firstChild(element, "figcaption");
    return caption ? contentText(caption, walk) : null;
  }
  if (tag === "table") {
    const caption = firstChild(element, "caption");
    return caption ? contentText(caption, walk) : null;
  }
  return null;
}

function contentText(element: Element, walk: Walk): string {
  const parts: string[] = [];
  const pieces = (nodes: Node[]): void => {
    for (const node of nodes) {
      if (nodeType(node) === NodeKind.Text) parts.push(textData(node) ?? "");
      else if (nodeType(node) === NodeKind.Element) {
        const child = node as Element;
        if (child === walk.skip || hiddenForName(child)) continue;
        const block = !INLINE_TAGS.has(localName(child));
        const text = computeName(child, { visited: walk.visited, skip: walk.skip }, true);
        parts.push(block ? ` ${text} ` : text);
      }
    }
  };
  pieces(flatChildren(element));
  return normalize(parts.join(""));
}

function hiddenForName(element: Element): boolean {
  return attr(element, "aria-hidden") === "true" || hasAttribute(element, "hidden") || isRenderedNone(element);
}

function computeName(element: Element, walk: Walk, embedded: boolean): string {
  if (walk.visited.has(element)) return "";
  walk.visited.add(element);
  try {
    const labelledby = embedded ? [] : referenced(element, "aria-labelledby");
    if (labelledby.length > 0) {
      const text = labelledby.map((target) => (target === element ? computeName(target, { visited: new Set(), skip: null }, true) : computeName(target, walk, true))).filter(Boolean).join(" ");
      if (text) return normalize(text);
    }
    const label = normalize(attr(element, "aria-label") ?? "");
    if (label) return label;
    const native = nativeName(element, walk);
    if (native !== null && normalize(native) !== "") return normalize(native);
    const role = roleOf(element);
    if (embedded || (role !== null && NAME_FROM_CONTENT_ROLES.has(role))) {
      const text = contentText(element, walk);
      if (text) return text;
    }
    const title = normalize(attr(element, "title") ?? "");
    if (title) return title;
    const tag = localName(element);
    if (tag === "input" || tag === "textarea") return normalize(attr(element, "placeholder") ?? "");
    return "";
  } finally {
    walk.visited.delete(element);
  }
}

/** The accessible name: aria-labelledby, aria-label, native label / alt / legend / caption, content for the roles that take it, title, placeholder. */
export function accessibleName(element: Element): string {
  return computeName(element, { visited: new Set(), skip: null }, false);
}

/** The description: aria-describedby targets' text, else a `title` that is not already the name. */
export function accessibleDescription(element: Element): string {
  const described = referenced(element, "aria-describedby").map((target) => computeName(target, { visited: new Set(), skip: null }, true)).filter(Boolean).join(" ");
  if (described) return normalize(described);
  const title = normalize(attr(element, "title") ?? "");
  return title !== "" && title !== accessibleName(element) ? title : "";
}

