/**
 * Primordials: DOM getters and methods captured once, when the script is evaluated, and invoked with `Reflect.apply`, so a page that later
 * replaces `Element.prototype.getAttribute` (or defines an own `isConnected`) cannot change what the driver reads. Mirrors `automation_dom.js`.
 * A member the engine lacks (a DOM without that API) falls back to a plain read or call and answers `undefined` when absent.
 *
 * Exports: `nodeType`, `ownerDocument`, `isConnected`, `getRootNode`, `parentNode`, `childNodes`, `nodeValue`, `textData`, `localName`, `namespaceURI`,
 * `getAttribute`, `hasAttribute`, `shadowRoot`, `children`, `parentElement`, `matches`, `getBoundingClientRect`, `assignedNodes`, `defaultView`,
 * `rootCall(key)` (Document / ShadowRoot methods), `control(el, key)` (form-control properties), `computedValue(el, property)`,
 * `now()`, `randomHex(bytes)`, `NodeKind`.
 */

type Proto = object | undefined;
const apply = Reflect.apply;
const descriptor = Object.getOwnPropertyDescriptor;

const proto = (name: string): Proto => (globalThis as unknown as Record<string, { prototype?: object } | undefined>)[name]?.prototype;

function read<T>(owner: Proto, key: string): (target: object) => T {
  const getter = owner === undefined ? undefined : descriptor(owner, key)?.get;
  return getter === undefined ? (target) => (target as Record<string, T>)[key] as T : (target) => apply(getter, target, []) as T;
}

function call<R>(owner: Proto, key: string): (target: object, ...args: unknown[]) => R | undefined {
  const method = owner === undefined ? undefined : descriptor(owner, key)?.value;
  if (typeof method === "function") return (target, ...args) => apply(method, target, args) as R;
  return (target, ...args) => {
    const fallback = (target as Record<string, unknown>)[key];
    return typeof fallback === "function" ? (apply(fallback, target, args) as R) : undefined;
  };
}

/** `Node.nodeType` values the driver tests. */
export const NodeKind = { Element: 1, Text: 3, Document: 9, Fragment: 11 } as const;

const NODE = proto("Node");
const ELEMENT = proto("Element");
export const nodeType = read<number>(NODE, "nodeType");
export const ownerDocument = read<Document | null>(NODE, "ownerDocument");
export const isConnected = read<boolean>(NODE, "isConnected");
export const parentNode = read<Node | null>(NODE, "parentNode");
export const childNodes = read<ArrayLike<Node>>(NODE, "childNodes");
export const nodeValue = read<string | null>(NODE, "nodeValue");
/** The characters of a Text node (`CharacterData.data`). */
export const textData = read<string>(proto("CharacterData"), "data");
export const getRootNode = call<Node>(NODE, "getRootNode") as (target: object, ...args: unknown[]) => Node;

export const localName = read<string>(ELEMENT, "localName");
export const namespaceURI = read<string | null>(ELEMENT, "namespaceURI");
export const shadowRoot = read<ShadowRoot | null>(ELEMENT, "shadowRoot");
export const children = read<ArrayLike<Element>>(proto("ParentNode") ?? ELEMENT, "children");
export const parentElement = read<Element | null>(NODE, "parentElement");
export const getAttribute = call<string | null>(ELEMENT, "getAttribute") as (target: object, name: string) => string | null;
export const hasAttribute = call<boolean>(ELEMENT, "hasAttribute") as (target: object, name: string) => boolean;
export const matches = call<boolean>(ELEMENT, "matches") as (target: object, selector: string) => boolean;
export const getBoundingClientRect = call<DOMRect>(ELEMENT, "getBoundingClientRect") as (target: object) => DOMRect;
export const assignedNodes = call<Node[]>(proto("HTMLSlotElement"), "assignedNodes") as (target: object, options?: { flatten: boolean }) => Node[] | undefined;
export const defaultView = read<Window | null>(proto("Document"), "defaultView");

/** A Document (nodeType 9) or ShadowRoot (11) method such as `elementsFromPoint`, `elementFromPoint`, `getElementById`, `querySelectorAll`. */
export function rootCall<R>(key: string): (root: object, ...args: unknown[]) => R | undefined {
  const documentFn = call<R>(proto("Document"), key);
  const fragmentOwner = descriptor(proto("ShadowRoot") ?? {}, key) === undefined ? proto("DocumentFragment") : proto("ShadowRoot");
  const fragmentFn = call<R>(fragmentOwner, key);
  return (root, ...args) => (nodeType(root) === NodeKind.Document ? documentFn : fragmentFn)(root, ...args);
}

const CONTROL_PROTOS: Readonly<Record<string, string>> = { input: "HTMLInputElement", textarea: "HTMLTextAreaElement", select: "HTMLSelectElement", option: "HTMLOptionElement", details: "HTMLDetailsElement", fieldset: "HTMLFieldSetElement", button: "HTMLButtonElement" };
const controlReaders = new Map<string, (target: object) => unknown>();
/** A property of a form control (`value`, `checked`, `type`, `disabled`, `readOnly`, `required`, `validity`, `indeterminate`, `open`, `selected`, `multiple`, `size`) read through its captured prototype getter. */
export function control<T>(element: object, key: string): T | undefined {
  const tag = localName(element);
  const protoName = CONTROL_PROTOS[tag];
  if (protoName === undefined) return undefined;
  const id = `${protoName}.${key}`;
  let reader = controlReaders.get(id);
  if (reader === undefined) {
    reader = read<unknown>(proto(protoName), key);
    controlReaders.set(id, reader);
  }
  return reader(element) as T;
}

const computedStyle = (globalThis as unknown as { getComputedStyle?: (element: Element) => CSSStyleDeclaration }).getComputedStyle;
const getPropertyValue = call<string>(proto("CSSStyleDeclaration"), "getPropertyValue");
/** One computed style property of an element, read in the element's own window; "" when the engine cannot compute it. */
export function computedValue(element: Element, property: string): string {
  const view = defaultView(ownerDocument(element) ?? document);
  if (view === null || view === undefined) return "";
  const declaration = typeof computedStyle === "function" ? (apply(computedStyle, view, [element]) as CSSStyleDeclaration) : view.getComputedStyle(element);
  return getPropertyValue(declaration, property) ?? "";
}

const dateNow = Date.now;
export const now = (): number => apply(dateNow, Date, []) as number;

/** `bytes` random bytes as lowercase hex, from `crypto.getRandomValues`. */
export function randomHex(bytes: number): string {
  const values = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(values);
  let text = "";
  for (const value of values) text += value.toString(16).padStart(2, "0");
  return text;
}
