import "./DomRegister";

// The in-page driver captures prototype members once, when its modules first load, and bun runs every test file in one process with one module cache:
// the first file to load the driver decides what the driver sees for the rest of the run. So the layout stubs (happy-dom has no layout) live here, shared
// by every driver test file, instead of one set per file that the others would silently lose.
export type Box = { x: number; y: number; width: number; height: number };
export const boxes = new WeakMap<object, Box>();
/** Elements that sit on top of everything else at any point (an overlay), first hit first. */
export const layout: { covers: Element[] } = { covers: [] };

Element.prototype.getBoundingClientRect = function (this: Element) {
  const { x, y, width, height } = boxes.get(this) ?? { x: 0, y: 0, width: 0, height: 0 };
  return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height } as DOMRect;
};
const placedElements = (root: ParentNode): Element[] => [...layout.covers, ...Array.from(root.querySelectorAll("*")).filter((element) => boxes.has(element)).reverse()];
// A test may answer for one document or root itself (an own `elementsFromPoint`): the driver calls the prototype function, so it defers to that answer.
const elementsFromPoint = function (this: Document, ...args: [number, number]): Element[] {
  const own = Object.getOwnPropertyDescriptor(this, "elementsFromPoint")?.value as ((...a: [number, number]) => Element[]) | undefined;
  return own === undefined || own === elementsFromPoint ? placedElements(this) : own.apply(this, args);
};
Document.prototype.elementsFromPoint = elementsFromPoint;
// writable: the component tests narrow the window (`window.innerWidth = 600`) and restore it; a read-only property would throw in whichever file runs after this one.
Object.defineProperty(window, "innerWidth", { value: 1000, writable: true, configurable: true });
Object.defineProperty(window, "innerHeight", { value: 800, writable: true, configurable: true });
