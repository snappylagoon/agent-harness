import { Axis, PaneKind } from "./Constants";
import type { DockGroup, DockTree, LayoutDoc } from "./Layout";
import { defaultLayout, normalize } from "./Layout";
import { reconcileProjectTasks } from "./ProjectTasks";


export const DockOrientation = { Horizontal: "HORIZONTAL", Vertical: "VERTICAL" } as const;
export type DockOrientation = (typeof DockOrientation)[keyof typeof DockOrientation];

export const DockNode = { Leaf: "leaf", Branch: "branch" } as const;

export type DockviewPanel = { id: string; contentComponent: string; title: string; renderer: "always" | "onlyWhenVisible"; params: { paneId: string; kind: string } };
export type DockviewLeaf = { id: string; views: string[]; activeView?: string };
export type DockviewNode = { type: typeof DockNode.Leaf; data: DockviewLeaf; size: number } | { type: typeof DockNode.Branch; data: DockviewNode[]; size: number };
export type DockviewJson = {
  grid: { root: DockviewNode; width: number; height: number; orientation: DockOrientation };
  panels: Record<string, DockviewPanel>;
  activeGroup?: string;
};

export const DOCKVIEW_OPTIONS = { defaultRenderer: "always", disableFloatingGroups: true, disableAutoResizing: true, dndStrategy: "pointer" } as const;

export const DOCK_THEME = { name: "shadcn", className: "dock-theme", tabGroupIndicator: "none", dndTabIndicator: "line" } as const;

export const rendererOf = (kind: string): "always" | "onlyWhenVisible" => (kind === PaneKind.Tasks ? "onlyWhenVisible" : "always");

const GRID_SIZE = 1000;
const MAX_DEPTH = 16;

const orientationOf = (axis: Axis): DockOrientation => (axis === Axis.Row ? DockOrientation.Horizontal : DockOrientation.Vertical);

function nodeOf(tree: DockTree, size: number): DockviewNode {
  if (tree.type === "group") {
    return { type: DockNode.Leaf, data: { id: tree.id, views: [...tree.tabs], ...(tree.active === null ? {} : { activeView: tree.active }) }, size };
  }
  return { type: DockNode.Branch, data: tree.children.map((child, at) => nodeOf(child, (tree.sizes[at] ?? 1 / tree.children.length) * GRID_SIZE)), size };
}

export function sharedEdgesOf(tree: DockTree): ReadonlyMap<string, string> {
  const edges = new Map<string, string>();
  const visit = (node: DockTree, shared: string): void => {
    if (node.type === "group") {
      const sides = shared.trim();
      for (const pane of node.tabs) edges.set(pane, sides);
      return;
    }
    const [before, after] = node.direction === Axis.Row ? ["left", "right"] : ["top", "bottom"];
    node.children.forEach((child, index) => {
      const leading = index > 0 ? " " + before : "";
      const trailing = index < node.children.length - 1 ? " " + after : "";
      visit(child, shared + leading + trailing);
    });
  };
  visit(tree, "");
  return edges;
}

export function toDockview(doc: LayoutDoc): DockviewJson {
  const root = doc.dock.type === "split" ? doc.dock : { type: "split" as const, direction: Axis.Row, sizes: [1], children: [doc.dock] };
  const group = doc.active === null ? undefined : findGroup(doc.dock, doc.active);
  return {
    grid: { root: nodeOf(root, GRID_SIZE), width: GRID_SIZE, height: GRID_SIZE, orientation: orientationOf(root.direction) },
    panels: Object.fromEntries(
      Object.entries(doc.panes).map(([id, ref]) => [id, { id, contentComponent: ref.kind, title: ref.title ?? "", renderer: rendererOf(ref.kind), params: { paneId: id, kind: ref.kind } }]),
    ),
    ...(group === undefined ? {} : { activeGroup: group.id }),
  };
}

function findGroup(tree: DockTree, pane: string): DockGroup | undefined {
  if (tree.type === "group") {
    return tree.tabs.includes(pane) ? tree : undefined;
  }
  return tree.children.map((child) => findGroup(child, pane)).find((group) => group !== undefined);
}


const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const goodSize = (size: unknown): size is number => typeof size === "number" && Number.isFinite(size) && size > 0;

class Invalid extends Error {}
const fail = (): never => {
  throw new Invalid();
};

function treeOf(node: unknown, axis: Axis, doc: LayoutDoc, depth: number): { tree: DockTree; size: number | undefined } {
  if (!isRecord(node) || depth > MAX_DEPTH) {
    return fail();
  }
  const size = node.size === undefined ? undefined : goodSize(node.size) ? node.size : fail();
  if (node.type === DockNode.Leaf) {
    const data = node.data;
    if (!isRecord(data) || typeof data.id !== "string" || !Array.isArray(data.views) || !data.views.every((view) => typeof view === "string" && doc.panes[view] !== undefined)) {
      return fail();
    }
    const tabs = data.views as string[];
    const active = typeof data.activeView === "string" && tabs.includes(data.activeView) ? data.activeView : (tabs[0] ?? null);
    return { tree: { type: "group", id: data.id, tabs, active }, size };
  }
  if (node.type !== DockNode.Branch || !Array.isArray(node.data) || node.data.length === 0) {
    return fail();
  }
  const child = axis === Axis.Row ? Axis.Column : Axis.Row;
  const parts = node.data.map((one) => treeOf(one, child, doc, depth + 1));
  const sized = parts.every((part) => part.size !== undefined);
  const sizes = sized ? parts.map((part) => part.size as number) : parts.map(() => 1);
  return { tree: { type: "split", direction: axis, sizes, children: parts.map((part) => part.tree) }, size };
}

export function fromDockview(json: unknown, doc: LayoutDoc): LayoutDoc {
  try {
    if (!isRecord(json) || !isRecord(json.grid) || !isRecord(json.panels)) {
      return doc;
    }
    const { grid, panels } = json;
    const axis = grid.orientation === DockOrientation.Horizontal ? Axis.Row : grid.orientation === DockOrientation.Vertical ? Axis.Column : fail();
    const root = grid.root;
    const emptyRoot = isRecord(root) && ((root.type === DockNode.Branch && Array.isArray(root.data) && root.data.length === 0) || (root.type === DockNode.Leaf && isRecord(root.data) && Array.isArray(root.data.views) && root.data.views.length === 0));
    if (Object.keys(panels).length === 0 && emptyRoot) return reconcileProjectTasks({ ...doc, ...defaultLayout(doc.scope) });
    if (!Object.entries(panels).every(([id, panel]) => isRecord(panel) && panel.id === id && doc.panes[id] !== undefined)) {
      return doc;
    }
    const dock = treeOf(grid.root, axis, doc, 0).tree;
    const group = typeof json.activeGroup === "string" ? findGroupById(dock, json.activeGroup) : undefined;
    return reconcileProjectTasks(normalize({ ...doc, dock, active: group?.active ?? doc.active }));
  } catch {
    return doc;
  }
}

function findGroupById(tree: DockTree, id: string): DockGroup | undefined {
  if (tree.type === "group") {
    return tree.id === id ? tree : undefined;
  }
  return tree.children.map((child) => findGroupById(child, id)).find((group) => group !== undefined);
}


export const SHARE_TOLERANCE = 0.03;

type Arrangement = { readonly tabs: string } | { readonly axis: Axis; readonly kids: readonly Arrangement[]; readonly shares: readonly number[] | null };

const sharesOf = (sizes: readonly number[]): readonly number[] | null => {
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return sizes.every((size) => Number.isFinite(size) && size > 0) && total > 0 ? sizes.map((size) => size / total) : null;
};

const arrangementOfTree = (tree: DockTree): Arrangement =>
  tree.type === "group" ? { tabs: [...tree.tabs].sort().join("|") } : { axis: tree.direction, kids: tree.children.map(arrangementOfTree), shares: sharesOf(tree.sizes) };

function arrangementOfNode(node: unknown, axis: Axis, depth: number): Arrangement {
  if (!isRecord(node) || depth > MAX_DEPTH) {
    return fail();
  }
  if (node.type === DockNode.Leaf) {
    const data = node.data;
    return isRecord(data) && Array.isArray(data.views) ? { tabs: (data.views as string[]).slice().sort().join("|") } : fail();
  }
  if (node.type !== DockNode.Branch || !Array.isArray(node.data) || node.data.length === 0) {
    return fail();
  }
  const child = axis === Axis.Row ? Axis.Column : Axis.Row;
  const kids = node.data.map((one) => arrangementOfNode(one, child, depth + 1));
  const first = kids[0];
  if (kids.length === 1 && first !== undefined) {
    return first;
  }
  return { axis, kids, shares: sharesOf(node.data.map((one) => (isRecord(one) && typeof one.size === "number" ? one.size : Number.NaN))) };
}

function same(a: Arrangement, b: Arrangement, sizes: boolean): boolean {
  if ("tabs" in a || "tabs" in b) {
    return "tabs" in a && "tabs" in b && a.tabs === b.tabs;
  }
  if (a.axis !== b.axis || a.kids.length !== b.kids.length) {
    return false;
  }
  if (sizes && a.shares !== null && b.shares !== null && a.shares.some((share, at) => Math.abs(share - (b.shares?.[at] ?? 0)) > SHARE_TOLERANCE)) {
    return false;
  }
  return a.kids.every((kid, at) => same(kid, b.kids[at] as Arrangement, sizes));
}

export function sameArrangement(json: unknown, doc: LayoutDoc, sizes: boolean): boolean {
  try {
    if (!isRecord(json) || !isRecord(json.grid)) {
      return false;
    }
    const axis = json.grid.orientation === DockOrientation.Horizontal ? Axis.Row : json.grid.orientation === DockOrientation.Vertical ? Axis.Column : fail();
    return same(arrangementOfNode(json.grid.root, axis, 0), arrangementOfTree(doc.dock), sizes);
  } catch {
    return false;
  }
}

export const sizesKey = (tree: DockTree): string => (tree.type === "group" ? "" : `[${tree.sizes.map((size) => size.toFixed(3)).join(",")}${tree.children.map(sizesKey).join("")}]`);
