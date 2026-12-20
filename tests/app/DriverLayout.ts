import "./DomRegister";

export type Box = { x: number; y: number; width: number; height: number };
export const boxes = new WeakMap<object, Box>();
export const layout: { covers: Element[] } = { covers: [] };

Element.prototype.getBoundingClientRect = function (this: Element) {
  const { x, y, width, height } = boxes.get(this) ?? { x: 0, y: 0, width: 0, height: 0 };
  return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height } as DOMRect;
};
const placedElements = (root: ParentNode): Element[] => [...layout.covers, ...Array.from(root.querySelectorAll("*")).filter((element) => boxes.has(element)).reverse()];
const elementsFromPoint = function (this: Document, ...args: [number, number]): Element[] {
  const own = Object.getOwnPropertyDescriptor(this, "elementsFromPoint")?.value as ((...a: [number, number]) => Element[]) | undefined;
  return own === undefined || own === elementsFromPoint ? placedElements(this) : own.apply(this, args);
};
Document.prototype.elementsFromPoint = elementsFromPoint;
Object.defineProperty(window, "innerWidth", { value: 1000, writable: true, configurable: true });
Object.defineProperty(window, "innerHeight", { value: 800, writable: true, configurable: true });
