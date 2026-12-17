// Which chips of a single-row chip strip are cut off, and how the mouse wheel moves the strip. Pure, so a table can cover it without a layout engine.
// The count of the overflow button is derived from this one measurement, never kept as a flag of its own.

export type Span = { readonly left: number; readonly right: number };
export type ChipBox = Span & { readonly id: string };
export type HiddenChips = { readonly count: number; readonly ids: readonly string[] };

export const NONE_HIDDEN: HiddenChips = { count: 0, ids: [] };

/** Sub-pixel slack: a chip that overshoots the row by a fraction of a pixel still counts as visible. */
const SLACK = 1;

/** The chips that are not FULLY inside the row (cut off on the left or on the right; a chip that is only partly visible counts as hidden), in the row's order. */
export function hiddenChips(chips: readonly ChipBox[], row: Span): HiddenChips {
  const ids = chips.filter((chip) => chip.left < row.left - SLACK || chip.right > row.right + SLACK).map((chip) => chip.id);
  return ids.length === 0 ? NONE_HIDDEN : { count: ids.length, ids };
}

export const sameHidden = (a: HiddenChips, b: HiddenChips): boolean => a.count === b.count && a.ids.every((id, at) => id === b.ids[at]);

/** What a wheel turn adds to `scrollLeft`: a vertical turn moves the row sideways, but only while the row overflows and can still move that way; a sideways turn is native. `null` = leave it alone. */
export function sidewaysDelta(wheel: { readonly deltaX: number; readonly deltaY: number }, box: { readonly scrollLeft: number; readonly clientWidth: number; readonly scrollWidth: number }): number | null {
  const range = box.scrollWidth - box.clientWidth;
  if (range <= SLACK || Math.abs(wheel.deltaY) <= Math.abs(wheel.deltaX) || wheel.deltaY === 0) {
    return null;
  }
  const canMove = wheel.deltaY > 0 ? box.scrollLeft < range - SLACK : box.scrollLeft > SLACK;
  return canMove ? wheel.deltaY : null;
}
