import { Axis, Direction, PaneKind } from "./Constants";
import { focusDirection, focusPane, groupOfPane, groupsOf, normalize } from "./Layout";
import type { DockGroup, DockTree, LayoutDoc, PaneId } from "./Layout";


const axisOf = (direction: Direction): Axis => (direction === Direction.Left || direction === Direction.Right ? Axis.Row : Axis.Column);
const isBefore = (direction: Direction): boolean => direction === Direction.Left || direction === Direction.Up;

const fillSlots = (tree: DockTree, slots: ReadonlyMap<string, DockGroup>): DockTree =>
  tree.type === "group" ? (slots.get(tree.id) ?? tree) : { ...tree, children: tree.children.map((child) => fillSlots(child, slots)) };

const focusedGroup = (doc: LayoutDoc): DockGroup | undefined => (doc.active === null ? undefined : groupOfPane(doc, doc.active));

function neighbourOf(doc: LayoutDoc, id: PaneId, direction: Direction): DockGroup | undefined {
  const from = groupOfPane(doc, id);
  const moved = from === undefined ? doc : focusDirection(focusPane(doc, id), direction);
  const target = moved.active === null ? undefined : groupOfPane(moved, moved.active);
  return target === undefined || target.id === from?.id ? undefined : target;
}

export function swapPanes(doc: LayoutDoc, direction: Direction): LayoutDoc {
  const from = focusedGroup(doc);
  const to = doc.active === null ? undefined : neighbourOf(doc, doc.active, direction);
  if (from === undefined || to === undefined) {
    return doc;
  }
  return normalize({ ...doc, dock: fillSlots(doc.dock, new Map([[from.id, to], [to.id, from]])) });
}

export function rotateGroups(doc: LayoutDoc, step: number): LayoutDoc {
  const groups = groupsOf(doc.dock);
  const count = groups.length;
  const shift = (((Math.trunc(step) || 0) % count) + count) % count;
  if (count < 2 || shift === 0) {
    return doc;
  }
  const slots = new Map(groups.map((slot, at) => [slot.id, groups[(at - shift + count) % count] as DockGroup]));
  return normalize({ ...doc, dock: fillSlots(doc.dock, slots) });
}

const usedIds = (tree: DockTree): Set<string> => new Set(groupsOf(tree).map((group) => group.id));
function freshGroupId(tree: DockTree): string {
  const used = usedIds(tree);
  let n = 1;
  while (used.has(`g${n}`)) {
    n += 1;
  }
  return `g${n}`;
}

function insertBeside(tree: DockTree, groupId: string, axis: Axis, before: boolean, added: DockGroup): DockTree {
  const wrap = (group: DockGroup): DockTree => ({ type: "split", direction: axis, sizes: [0.5, 0.5], children: before ? [added, group] : [group, added] });
  if (tree.type === "group") {
    return tree.id === groupId ? wrap(tree) : tree;
  }
  const at = tree.children.findIndex((child) => child.type === "group" && child.id === groupId);
  if (at >= 0 && tree.direction === axis) {
    const share = (tree.sizes[at] ?? 1 / tree.children.length) / 2;
    const place = before ? [added, tree.children[at] as DockTree] : [tree.children[at] as DockTree, added];
    return { ...tree, children: tree.children.flatMap((child, index) => (index === at ? place : [child])), sizes: tree.sizes.flatMap((size, index) => (index === at ? [share, share] : [size])) };
  }
  return { ...tree, children: tree.children.map((child, index) => (index === at ? wrap(child as DockGroup) : insertBeside(child, groupId, axis, before, added))) };
}

function movingWith(doc: LayoutDoc, from: DockGroup, id: PaneId): PaneId[] {
  const ref = doc.panes[id];
  const own = ref?.kind === PaneKind.Chat ? ref.sessionId : undefined;
  return from.tabs.filter((tab) => tab === id || (own !== undefined && doc.panes[tab]?.kind === PaneKind.Tasks && doc.panes[tab]?.sessionId === own));
}

const without = (group: DockGroup, ids: readonly PaneId[]): DockGroup => {
  const tabs = group.tabs.filter((one) => !ids.includes(one));
  const first = Math.min(...ids.map((id) => group.tabs.indexOf(id)));
  const next = tabs[Math.max(0, first - 1)] ?? null;
  return { ...group, tabs, active: group.active !== null && ids.includes(group.active) ? next : group.active };
};
const replaceGroup = (tree: DockTree, group: DockGroup): DockTree =>
  tree.type === "group" ? (tree.id === group.id ? group : tree) : { ...tree, children: tree.children.map((child) => replaceGroup(child, group)) };

export function movePaneToNewGroup(doc: LayoutDoc, id: PaneId, direction: Direction): LayoutDoc {
  const from = groupOfPane(doc, id);
  const moving = from === undefined ? [] : movingWith(doc, from, id);
  if (from === undefined || from.tabs.length <= moving.length) {
    return doc;
  }
  const added: DockGroup = { type: "group", id: freshGroupId(doc.dock), tabs: moving, active: id };
  const dock = insertBeside(replaceGroup(doc.dock, without(from, moving)), from.id, axisOf(direction), isBefore(direction), added);
  return normalize({ ...doc, dock });
}

export function joinPane(doc: LayoutDoc, id: PaneId, direction: Direction): LayoutDoc {
  const from = groupOfPane(doc, id);
  const to = neighbourOf(doc, id, direction);
  if (from === undefined || to === undefined) {
    return doc;
  }
  const moving = movingWith(doc, from, id);
  const joined: DockGroup = { ...to, tabs: [...to.tabs, ...moving], active: doc.active === id ? id : to.active };
  return normalize({ ...doc, dock: replaceGroup(replaceGroup(doc.dock, without(from, moving)), joined) });
}

function flatten(tree: DockTree): DockTree {
  if (tree.type === "group") {
    return tree;
  }
  const children: DockTree[] = [];
  const sizes: number[] = [];
  tree.children.map(flatten).forEach((child, at) => {
    const size = tree.sizes[at] ?? 1 / tree.children.length;
    if (child.type === "split" && child.direction === tree.direction) {
      children.push(...child.children);
      sizes.push(...child.sizes.map((inner) => inner * size));
    } else {
      children.push(child);
      sizes.push(size);
    }
  });
  return { ...tree, children, sizes };
}

const parentOf = (tree: DockTree, groupId: string): DockTree | undefined => {
  if (tree.type === "group") {
    return undefined;
  }
  return tree.children.some((child) => child.type === "group" && child.id === groupId) ? tree : tree.children.map((child) => parentOf(child, groupId)).find((found) => found !== undefined);
};
const flipIn = (tree: DockTree, target: DockTree): DockTree =>
  tree.type === "group" ? tree : { ...tree, direction: tree === target ? (tree.direction === Axis.Row ? Axis.Column : Axis.Row) : tree.direction, children: tree.children.map((child) => flipIn(child, target)) };

export function flipSplit(doc: LayoutDoc): LayoutDoc {
  const group = focusedGroup(doc);
  const parent = group === undefined ? undefined : parentOf(doc.dock, group.id);
  return parent === undefined ? doc : normalize({ ...doc, dock: flatten(flipIn(doc.dock, parent)) });
}
