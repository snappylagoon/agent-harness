import { Axis, Direction, EqualizeScope, LayoutPreset, MAIN_SHARE, MIN_SHARE, PRESET_ORDER, RESIZE_STEP } from "./Constants";
import { groupOfPane, groupsOf, normalize } from "./Layout";
import type { DockGroup, DockSplit, DockTree, LayoutDoc } from "./Layout";


const EPSILON = 1e-9;

export const PRESET_LABELS: Readonly<Record<LayoutPreset, string>> = {
  [LayoutPreset.EvenHorizontal]: "Layout: even horizontal",
  [LayoutPreset.EvenVertical]: "Layout: even vertical",
  [LayoutPreset.MainVertical]: "Layout: main vertical",
  [LayoutPreset.MainHorizontal]: "Layout: main horizontal",
  [LayoutPreset.Tiled]: "Layout: tiled",
};

export const describePreset = (preset: LayoutPreset): string => PRESET_LABELS[preset];

export function nextPreset(current: LayoutPreset | null | undefined): LayoutPreset {
  const at = current === null || current === undefined ? -1 : PRESET_ORDER.indexOf(current);
  return PRESET_ORDER[(at + 1) % PRESET_ORDER.length] ?? LayoutPreset.EvenHorizontal;
}


const equalSizes = (count: number): number[] => Array.from({ length: count }, () => 1 / count);

function splitOf(direction: Axis, children: readonly DockTree[], sizes: readonly number[] = equalSizes(children.length)): DockTree {
  return children.length === 1 ? (children[0] as DockTree) : { type: "split", direction, sizes, children };
}

const mainFirst = (groups: readonly DockGroup[], main: DockGroup): DockGroup[] => [main, ...groups.filter((group) => group !== main)];

function mainLayout(groups: readonly DockGroup[], main: DockGroup, axis: Axis): DockTree {
  const [first, ...rest] = mainFirst(groups, main);
  const across = axis === Axis.Row ? Axis.Column : Axis.Row;
  return splitOf(axis, [first as DockGroup, splitOf(across, rest)], [MAIN_SHARE, 1 - MAIN_SHARE]);
}

function tiledLayout(groups: readonly DockGroup[]): DockTree {
  const columns = Math.ceil(Math.sqrt(groups.length));
  const rows: DockTree[] = [];
  for (let at = 0; at < groups.length; at += columns) {
    rows.push(splitOf(Axis.Row, groups.slice(at, at + columns)));
  }
  return splitOf(Axis.Column, rows);
}

function build(preset: LayoutPreset, groups: readonly DockGroup[], main: DockGroup): DockTree {
  switch (preset) {
    case LayoutPreset.EvenHorizontal:
      return splitOf(Axis.Row, groups);
    case LayoutPreset.EvenVertical:
      return splitOf(Axis.Column, groups);
    case LayoutPreset.MainVertical:
      return mainLayout(groups, main, Axis.Row);
    case LayoutPreset.MainHorizontal:
      return mainLayout(groups, main, Axis.Column);
    case LayoutPreset.Tiled:
      return tiledLayout(groups);
  }
}


function sameTree(a: DockTree, b: DockTree): boolean {
  if (a.type === "group" || b.type === "group") {
    return a.type === "group" && b.type === "group" && a.id === b.id && a.active === b.active && a.tabs.length === b.tabs.length && a.tabs.every((tab, at) => tab === b.tabs[at]);
  }
  return (
    a.direction === b.direction &&
    a.children.length === b.children.length &&
    a.sizes.every((size, at) => Math.abs(size - (b.sizes[at] ?? Number.NaN)) < EPSILON) &&
    a.children.every((child, at) => sameTree(child, b.children[at] as DockTree))
  );
}

const settle = (doc: LayoutDoc, next: LayoutDoc): LayoutDoc => (sameTree(next.dock, doc.dock) && next.active === doc.active && Object.keys(next.panes).length === Object.keys(doc.panes).length ? doc : next);

const focusedGroup = (doc: LayoutDoc, groups: readonly DockGroup[]): DockGroup => (doc.active === null ? undefined : groupOfPane(doc, doc.active)) ?? (groups[0] as DockGroup);


export function applyPreset(doc: LayoutDoc, preset: LayoutPreset): LayoutDoc {
  const clean = normalize(doc);
  const groups = groupsOf(clean.dock);
  if (groups.length < 2) {
    return settle(doc, clean);
  }
  return settle(doc, normalize({ ...clean, dock: build(preset, groups, focusedGroup(clean, groups)) }));
}


const evened = (tree: DockTree, all: boolean, focused: DockGroup): DockTree => {
  if (tree.type === "group") {
    return tree;
  }
  const holdsFocused = tree.children.some((child) => child === focused);
  const children = tree.children.map((child) => evened(child, all, focused));
  return { ...tree, children, sizes: all || holdsFocused ? equalSizes(children.length) : tree.sizes };
};

export function equalize(doc: LayoutDoc, scope: EqualizeScope): LayoutDoc {
  const clean = normalize(doc);
  const groups = groupsOf(clean.dock);
  return settle(doc, normalize({ ...clean, dock: evened(clean.dock, scope === EqualizeScope.All, focusedGroup(clean, groups)) }));
}


type Edge = { readonly split: DockSplit; readonly at: number };

function pathTo(tree: DockTree, group: DockGroup): Edge[] | null {
  if (tree.type === "group") {
    return tree === group ? [] : null;
  }
  for (const [at, child] of tree.children.entries()) {
    const inside = pathTo(child, group);
    if (inside !== null) {
      return [{ split: tree, at }, ...inside];
    }
  }
  return null;
}

const withSizes = (tree: DockTree, target: DockSplit, sizes: readonly number[]): DockTree =>
  tree.type === "group" ? tree : { ...tree, sizes: tree === target ? sizes : tree.sizes, children: tree.children.map((child) => withSizes(child, target, sizes)) };

export function resizeFocused(doc: LayoutDoc, direction: Direction, step: number = RESIZE_STEP): LayoutDoc {
  const clean = normalize(doc);
  const groups = groupsOf(clean.dock);
  const path = pathTo(clean.dock, focusedGroup(clean, groups));
  const axis = direction === Direction.Left || direction === Direction.Right ? Axis.Row : Axis.Column;
  const forward = direction === Direction.Right || direction === Direction.Down;
  const edge = [...(path ?? [])].reverse().find((one) => one.split.direction === axis && one.split.children[one.at + (forward ? 1 : -1)] !== undefined);
  if (edge === undefined) {
    return settle(doc, clean);
  }
  const other = edge.at + (forward ? 1 : -1);
  const give = step >= 0 ? Math.min(step, (edge.split.sizes[other] ?? 0) - MIN_SHARE) : Math.max(step, MIN_SHARE - (edge.split.sizes[edge.at] ?? 0));
  if (Math.abs(give) < EPSILON) {
    return settle(doc, clean);
  }
  const sizes = edge.split.sizes.map((size, at) => (at === edge.at ? size + give : at === other ? size - give : size));
  return settle(doc, normalize({ ...clean, dock: withSizes(clean.dock, edge.split, sizes) }));
}
