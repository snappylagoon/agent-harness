/**
 * Visibility: what is on screen and what a pointer would hit. No layout is assumed beyond `getBoundingClientRect`, computed style and
 * `elementsFromPoint`; open shadow roots and slots are walked, closed ones are not.
 *
 * Exports: `Rect`, `flatChildren(node)`, `flatParent(node)`, `isInFlatSubtree(ancestor, node)`, `elementRect(el)`, `viewportSize(el)`,
 * `isRenderedNone(el)` (display none or visibility hidden), `isVisible(el)`, `hitTarget(el, x, y)`, `receivesPointerAt(el, x, y)`, `looksClickable(el)`.
 */
import { assignedNodes, childNodes, computedValue, defaultView, getAttribute, getBoundingClientRect, getRootNode, hasAttribute, isConnected, localName, NodeKind, nodeType, ownerDocument, parentNode, rootCall, shadowRoot } from "./Primordials";

export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** Children in the flat tree: the open shadow root's children for a host, the assigned nodes (else the fallback content) for a slot, the child nodes otherwise. */
export function flatChildren(node: Node): Node[] {
  if (nodeType(node) === NodeKind.Element) {
    const root = shadowRoot(node as Element);
    if (root) return Array.from(childNodes(root));
    if (localName(node) === "slot") {
      const assigned = assignedNodes(node, { flatten: true });
      if (assigned && assigned.length > 0) return assigned;
    }
  }
  return Array.from(childNodes(node));
}

/** The parent in the flat tree: a shadow root answers its host. */
export function flatParent(node: Node): Node | null {
  const parent = parentNode(node);
  if (parent !== null && nodeType(parent) === NodeKind.Fragment) return (parent as ShadowRoot).host ?? null;
  return parent;
}

/** True when `node` is `ancestor` or sits below it in the flat tree. */
export function isInFlatSubtree(ancestor: Node, node: Node): boolean {
  for (let current: Node | null = node; current !== null; current = flatParent(current)) {
    if (current === ancestor) return true;
  }
  return false;
}

export function elementRect(element: Element): Rect {
  const rect = getBoundingClientRect(element);
  return { x: rect.x ?? rect.left, y: rect.y ?? rect.top, width: rect.width, height: rect.height };
}

export function viewportSize(element: Element): { width: number; height: number } {
  const view = defaultView(ownerDocument(element) ?? document);
  return { width: view?.innerWidth ?? 0, height: view?.innerHeight ?? 0 };
}

export function isRenderedNone(element: Element): boolean {
  return computedValue(element, "display") === "none" || ["hidden", "collapse"].includes(computedValue(element, "visibility"));
}

/** Rendered, not transparent, with a box. `checkVisibility` (when the engine has it) also covers an ancestor that hides the element. */
export function isVisible(element: Element): boolean {
  if (!isConnected(element)) return false;
  if (isRenderedNone(element) || computedValue(element, "opacity") === "0") return false;
  const check = (element as { checkVisibility?: (options?: object) => boolean }).checkVisibility;
  if (typeof check === "function" && !Reflect.apply(check, element, [{ checkVisibilityCSS: true }])) return false;
  if (computedValue(element, "display") === "contents") return true;
  const rect = elementRect(element);
  return rect.width > 0 && rect.height > 0;
}

/** The deepest element at a viewport point, entering open shadow roots; null when nothing is there. */
export function hitTarget(element: Element, x: number, y: number): Element | null {
  const root = getRootNode(element);
  const owner = nodeType(root) === NodeKind.Document || nodeType(root) === NodeKind.Fragment ? root : (ownerDocument(element) as Node);
  const stack = rootCall<Element[]>("elementsFromPoint")(owner, x, y);
  let top: Element | null | undefined = stack?.[0] ?? rootCall<Element | null>("elementFromPoint")(owner, x, y);
  // elementsFromPoint on a document retargets to the shadow host: descend while the host's own root answers with something deeper.
  while (top) {
    const inner = shadowRoot(top);
    const deeper = inner ? (rootCall<Element[]>("elementsFromPoint")(inner, x, y)?.[0] ?? rootCall<Element | null>("elementFromPoint")(inner, x, y)) : null;
    if (!deeper || deeper === top) break;
    top = deeper;
  }
  return top ?? null;
}

/** True when the element, or something inside it, is what a pointer at the point reaches. */
export function receivesPointerAt(element: Element, x: number, y: number): boolean {
  const hit = hitTarget(element, x, y);
  return hit !== null && isInFlatSubtree(element, hit);
}

const NATIVE_CLICKABLE = new Set(["button", "select", "textarea", "summary", "input"]);
const CLICKABLE_ROLES = new Set(["button", "link", "checkbox", "radio", "tab", "menuitem", "switch", "option"]);
/** Heuristic for elements that are not natively interactive: an `onclick`, a role, a non-negative `tabindex` or the outermost box with a pointer cursor. */
export function looksClickable(element: Element): boolean {
  const tag = localName(element);
  if (NATIVE_CLICKABLE.has(tag) || (tag === "a" && hasAttribute(element, "href"))) return true;
  if (hasAttribute(element, "onclick") || typeof (element as { onclick?: unknown }).onclick === "function") return true;
  if (CLICKABLE_ROLES.has((getAttribute(element, "role") ?? "").trim().split(/\s+/)[0] ?? "")) return true;
  const tabindex = getAttribute(element, "tabindex");
  if (tabindex !== null && Number.parseInt(tabindex, 10) >= 0) return true;
  if (computedValue(element, "cursor") !== "pointer") return false;
  const parent = flatParent(element);
  return parent === null || nodeType(parent) !== NodeKind.Element || computedValue(parent as Element, "cursor") !== "pointer";
}
