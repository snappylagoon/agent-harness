import { Axis, SAVED_LAYOUTS_MAX, SAVED_LAYOUT_NAME_MAX_CHARS } from "./Constants";
import { groupsOf, normalize } from "./Layout";
import type { DockGroup, DockTree, LayoutDoc } from "./Layout";

// Named saved layouts (D13.4), pure. A saved layout is a SHAPE: the tree of splits (direction and sizes) with a bare leaf for each group, and no pane, tab or session in it. Applying one maps the
// groups of the current doc onto the leaves in reading order, so "review: 2 chats + terminal" recalls the arrangement, not the contents. Reading is defensive like `parseLayout`: whatever is
// stored that is not a valid list gives the valid part of it, never an error.

export type ShapeLeaf = { readonly type: "group" };
export type ShapeSplit = { readonly type: "split"; readonly direction: Axis; readonly sizes: readonly number[]; readonly children: readonly Shape[] };
export type Shape = ShapeLeaf | ShapeSplit;
export type SavedLayout = { readonly name: string; readonly shape: Shape };

const LEAF: ShapeLeaf = { type: "group" };
const MAX_SHAPE_DEPTH = 8;
/** A shape with more leaves than this is not a layout anyone made (the dock holds at most 8 chat panes, plus terminals and the like). */
const MAX_SHAPE_LEAVES = 32;

// ---- the shape of a doc, and applying one

/** The shape of a doc: its tree without the groups' contents. */
export const shapeOf = (doc: LayoutDoc): Shape => shapeOfTree(doc.dock);

const shapeOfTree = (tree: DockTree): Shape => (tree.type === "group" ? LEAF : { type: "split", direction: tree.direction, sizes: [...tree.sizes], children: tree.children.map(shapeOfTree) });

export const leavesOf = (shape: Shape): number => (shape.type === "group" ? 1 : shape.children.reduce((sum, child) => sum + leavesOf(child), 0));

/** The shape with only its first `count` leaves: the others are dropped, a split left with nothing goes, and the sizes of the rest are scaled to sum to 1. */
function pruned(shape: Shape, count: { left: number }): Shape | null {
  if (shape.type === "group") {
    if (count.left <= 0) {
      return null;
    }
    count.left -= 1;
    return shape;
  }
  const kept: { child: Shape; size: number }[] = [];
  shape.children.forEach((child, at) => {
    const next = pruned(child, count);
    if (next !== null) {
      kept.push({ child: next, size: shape.sizes[at] ?? 1 / shape.children.length });
    }
  });
  if (kept.length === 0) {
    return null;
  }
  if (kept.length === 1) {
    return kept[0]!.child;
  }
  const total = kept.reduce((sum, one) => sum + one.size, 0);
  return { type: "split", direction: shape.direction, sizes: kept.map((one) => one.size / total), children: kept.map((one) => one.child) };
}

/** Fill the leaves with `groups`, in order. */
const filled = (shape: Shape, groups: readonly DockGroup[], next: { at: number }): DockTree => {
  if (shape.type === "group") {
    const group = groups[next.at] as DockGroup;
    next.at += 1;
    return group;
  }
  return { type: "split", direction: shape.direction, sizes: [...shape.sizes], children: shape.children.map((child) => filled(child, groups, next)) };
};

/**
 * The doc with its groups laid out as `shape`, in reading order. With fewer groups than leaves the extra leaves are not created (no empty group); with more groups than leaves the
 * extra groups' tabs join the last group as tabs. Panes, ids, tabs and the focus are kept. The same doc comes back when the tree is already that shape.
 */
export function applyShape(doc: LayoutDoc, shape: Shape): LayoutDoc {
  const clean = normalize(doc);
  const groups = groupsOf(clean.dock);
  const slots = Math.min(groups.length, leavesOf(shape));
  const fitted = pruned(shape, { left: slots });
  if (fitted === null || groups.length === 0) {
    return doc;
  }
  const last = groups[slots - 1] as DockGroup;
  const rest = groups.slice(slots);
  const merged: DockGroup = rest.length === 0 ? last : { ...last, tabs: [...last.tabs, ...rest.flatMap((group) => group.tabs)], active: rest.some((group) => group.tabs.includes(clean.active ?? "")) ? clean.active : last.active };
  const placed = [...groups.slice(0, slots - 1), merged];
  const next = normalize({ ...clean, dock: filled(fitted, placed, { at: 0 }) });
  return JSON.stringify(next.dock) === JSON.stringify(clean.dock) && next.active === clean.active ? doc : next;
}

// ---- names and the list

/** Why `name` cannot be a layout name, or null: trimmed it must have 1 to `SAVED_LAYOUT_NAME_MAX_CHARS` characters and no control character. */
export function nameProblem(name: string): string | null {
  const text = name.trim();
  if (text.length === 0) {
    return "Give the layout a name";
  }
  if (text.length > SAVED_LAYOUT_NAME_MAX_CHARS) {
    return `A name has at most ${SAVED_LAYOUT_NAME_MAX_CHARS} characters`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    return "A name cannot hold control characters";
  }
  return null;
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export type SaveResult = { readonly ok: true; readonly list: readonly SavedLayout[] } | { readonly ok: false; readonly reason: string };

/** The list with `shape` saved as `name` (a name already there, in any case, is replaced and keeps its place); refused when the name is not valid or the list is full. */
export function withSaved(list: readonly SavedLayout[], name: string, shape: Shape): SaveResult {
  const problem = nameProblem(name);
  if (problem !== null) {
    return { ok: false, reason: problem };
  }
  const entry: SavedLayout = { name: name.trim(), shape };
  if (list.some((one) => sameName(one.name, entry.name))) {
    return { ok: true, list: list.map((one) => (sameName(one.name, entry.name) ? entry : one)) };
  }
  if (list.length >= SAVED_LAYOUTS_MAX) {
    return { ok: false, reason: `At most ${SAVED_LAYOUTS_MAX} layouts can be saved: delete one first` };
  }
  return { ok: true, list: [...list, entry] };
}

export const withoutSaved = (list: readonly SavedLayout[], name: string): readonly SavedLayout[] => list.filter((one) => !sameName(one.name, name));

export const savedNamed = (list: readonly SavedLayout[], name: string): SavedLayout | undefined => list.find((one) => sameName(one.name, name));

// ---- reading what was stored

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored shape as a valid `Shape` (leaf budget `left`), or null. */
function readShape(raw: unknown, depth: number, left: { count: number }): Shape | null {
  if (!isRecord(raw) || depth > MAX_SHAPE_DEPTH) {
    return null;
  }
  if (raw["type"] === "group") {
    left.count -= 1;
    return left.count < 0 ? null : LEAF;
  }
  const { direction, sizes, children } = raw;
  if (raw["type"] !== "split" || (direction !== Axis.Row && direction !== Axis.Column) || !Array.isArray(sizes) || !Array.isArray(children) || children.length < 2 || sizes.length !== children.length) {
    return null;
  }
  if (!sizes.every((size) => typeof size === "number" && Number.isFinite(size) && size > 0)) {
    return null;
  }
  const read = children.map((child) => readShape(child, depth + 1, left));
  if (read.some((child) => child === null)) {
    return null;
  }
  const total = (sizes as number[]).reduce((sum, size) => sum + size, 0);
  return { type: "split", direction, sizes: (sizes as number[]).map((size) => size / total), children: read as Shape[] };
}

/** The saved layouts of a stored value: the entries that are valid (a string name that passes `nameProblem`, a valid shape), without a repeated name, at most `SAVED_LAYOUTS_MAX`. Never throws. */
export function parseSaved(raw: unknown): readonly SavedLayout[] {
  try {
    const entries = isRecord(raw) && Array.isArray(raw["layouts"]) ? (raw["layouts"] as unknown[]) : [];
    let list: readonly SavedLayout[] = [];
    for (const entry of entries) {
      if (list.length >= SAVED_LAYOUTS_MAX || !isRecord(entry) || typeof entry["name"] !== "string") {
        continue;
      }
      const shape = readShape(entry["shape"], 0, { count: MAX_SHAPE_LEAVES });
      const saved = shape === null ? null : withSaved(list, entry["name"], shape);
      if (saved?.ok === true && saved.list.length > list.length) {
        list = saved.list;
      }
    }
    return list;
  } catch {
    return [];
  }
}

/** The value kept in the state store for a list. */
export const storedSaved = (list: readonly SavedLayout[]): { readonly v: 1; readonly layouts: readonly SavedLayout[] } => ({ v: 1, layouts: list });
