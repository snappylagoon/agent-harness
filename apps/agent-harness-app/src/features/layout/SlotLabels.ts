import { Axis, SLOT_GRID } from "./Constants";
import type { SlotLabel } from "./Constants";
import type { DockTree } from "./Layout";

// Derived slot labels (D13.5): where each group sits in a 3 x 3 grid laid over the layout (`tl tc tr / ml c mr / bl bc br`). Pure, computed from the group
// rectangles each time, never saved. For plugins and keyboard neighbour choice ("the group at `mr`").

export type GroupRect = { readonly id: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number };

/** The rectangle of every group of a tree in the unit square, in the order of `groupsOf` (a split gives its children their `sizes` along its axis). */
export function groupRects(tree: DockTree): GroupRect[] {
  const walk = (node: DockTree, x: number, y: number, w: number, h: number): GroupRect[] => {
    if (node.type === "group") {
      return [{ id: node.id, x, y, w, h }];
    }
    const total = node.sizes.length === node.children.length ? node.sizes.reduce((sum, size) => sum + size, 0) : 0;
    let at = 0;
    return node.children.flatMap((child, index) => {
      const share = total > 0 ? (node.sizes[index] ?? 0) / total : 1 / node.children.length;
      const start = at;
      at += share;
      return node.direction === Axis.Row ? walk(child, x + start * w, y, share * w, h) : walk(child, x, y + start * h, w, share * h);
    });
  };
  return walk(tree, 0, 0, 1, 1);
}

const usable = (rect: GroupRect): boolean => [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite);

/** The third (0, 1 or 2) a position falls in along a span; a span with no length puts everything in the middle, and a value on a border goes to the later third. */
function third(value: number, start: number, length: number): number {
  return length <= 0 ? 1 : Math.min(2, Math.max(0, Math.floor(((value - start) / length) * 3 + 1e-9)));
}

/**
 * The slot of each group: the 3 x 3 grid is laid over the bounding box of all the rectangles and a group takes the cell its centre is in. One group is `c`,
 * two side by side are `ml` and `mr`, a 2 x 2 grid is `tl tr bl br`. Rectangles with a non-finite number are left out; a negative size counts as none.
 * Two groups can share a slot (overlapping or nested rectangles): both get its label.
 */
export function slotsOf(rects: readonly GroupRect[]): ReadonlyMap<string, SlotLabel> {
  const valid = rects.filter(usable).map((rect) => ({ ...rect, w: Math.max(0, rect.w), h: Math.max(0, rect.h) }));
  const left = Math.min(...valid.map((rect) => rect.x));
  const top = Math.min(...valid.map((rect) => rect.y));
  const width = Math.max(...valid.map((rect) => rect.x + rect.w)) - left;
  const height = Math.max(...valid.map((rect) => rect.y + rect.h)) - top;
  const slots = new Map<string, SlotLabel>();
  for (const rect of valid) {
    const row = SLOT_GRID[third(rect.y + rect.h / 2, top, height)] ?? [];
    const label = row[third(rect.x + rect.w / 2, left, width)];
    if (label !== undefined) {
      slots.set(rect.id, label);
    }
  }
  return slots;
}

/** The ids of the groups in a slot, the one whose centre is nearest the slot's centre first (a tie keeps the order of `rects`). */
export function groupsAtSlot(rects: readonly GroupRect[], slot: SlotLabel): string[] {
  const slots = slotsOf(rects);
  const valid = rects.filter((rect) => slots.get(rect.id) === slot);
  const row = SLOT_GRID.findIndex((labels) => labels.includes(slot));
  const column = (SLOT_GRID[row] ?? []).indexOf(slot);
  const all = rects.filter(usable);
  const left = Math.min(...all.map((rect) => rect.x));
  const top = Math.min(...all.map((rect) => rect.y));
  const width = Math.max(...all.map((rect) => rect.x + rect.w)) - left;
  const height = Math.max(...all.map((rect) => rect.y + rect.h)) - top;
  const gap = (rect: GroupRect): number => Math.hypot(rect.x + rect.w / 2 - (left + ((column + 0.5) * width) / 3), rect.y + rect.h / 2 - (top + ((row + 0.5) * height) / 3));
  return valid
    .map((rect, order) => ({ id: rect.id, order, gap: gap(rect) }))
    .sort((a, b) => a.gap - b.gap || a.order - b.order)
    .map((one) => one.id);
}
