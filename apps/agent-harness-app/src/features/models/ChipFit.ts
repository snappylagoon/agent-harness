
export type Span = { readonly left: number; readonly right: number };
export type ChipBox = Span & { readonly id: string };
export type HiddenChips = { readonly count: number; readonly ids: readonly string[] };

export const NONE_HIDDEN: HiddenChips = { count: 0, ids: [] };

const SLACK = 1;

export function hiddenChips(chips: readonly ChipBox[], row: Span): HiddenChips {
  const ids = chips.filter((chip) => chip.left < row.left - SLACK || chip.right > row.right + SLACK).map((chip) => chip.id);
  return ids.length === 0 ? NONE_HIDDEN : { count: ids.length, ids };
}

export const sameHidden = (a: HiddenChips, b: HiddenChips): boolean => a.count === b.count && a.ids.every((id, at) => id === b.ids[at]);

export { sidewaysDelta } from "../../lib/HorizontalScroll";
