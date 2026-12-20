import { Axis, PaneKind } from "./Constants";
import type { DockGroup, LayoutDoc, PaneId } from "./Layout";
import { activeGroup, groupOfPane, groupsOf, nextGroupId, newChatPaneId, normalize, splitAt } from "./Layout";


export const MAX_GRID_CELLS = 8;
const SINGLE_COLUMN_MAX = 3;

export const GridDirection = { Right: "right", Below: "below" } as const;
export type GridDirection = (typeof GridDirection)[keyof typeof GridDirection];

export type Grid = {
  readonly columns: number;
  readonly rows: number;
  readonly cells: readonly (readonly number[])[];
};

export function gridFor(count: number): Grid {
  const n = Math.max(0, Math.min(MAX_GRID_CELLS, Math.trunc(count) || 0));
  const columns = n === 0 ? 0 : n <= SINGLE_COLUMN_MAX ? 1 : 2;
  const rows = columns === 0 ? 0 : Math.ceil(n / columns);
  const left = columns === 2 ? Math.ceil(n / 2) : n;
  const indices = Array.from({ length: n }, (_, at) => at);
  return { columns, rows, cells: columns === 0 ? [] : columns === 1 ? [indices] : [indices.slice(0, left), indices.slice(left)] };
}

export type GridOp = { readonly sessionId: string; readonly position: { readonly referenceSession: string | null; readonly direction: GridDirection } };

export type GridPlan = {
  readonly ops: readonly GridOp[];
  readonly focus: string | null;
  readonly skipped: number;
};

export function plan(placed: readonly string[], wanted: readonly string[]): GridPlan {
  const capped = [...new Set(wanted)].slice(0, MAX_GRID_CELLS);
  const skipped = new Set(wanted).size - capped.length;
  const open = new Set(placed);
  const missing = capped.filter((id) => !open.has(id));
  const grid = gridFor(missing.length);
  const [left = [], right = []] = grid.cells;
  const anchor = capped.filter((id) => open.has(id)).at(-1) ?? null;
  const at = (index: number | undefined): string => missing[index ?? 0] as string;
  const ops: GridOp[] = [
    ...left.map((index, row): GridOp => ({ sessionId: at(index), position: { referenceSession: row === 0 ? anchor : at(left[row - 1]), direction: row === 0 ? GridDirection.Right : GridDirection.Below } })),
    ...right.map((index, row): GridOp => ({ sessionId: at(index), position: { referenceSession: at(left[row]), direction: GridDirection.Right } })),
  ];
  return { ops, focus: capped[0] ?? null, skipped };
}

const axisOf = (direction: GridDirection): Axis => (direction === GridDirection.Right ? Axis.Row : Axis.Column);

function chatPaneOf(doc: LayoutDoc, sessionId: string): PaneId | undefined {
  return groupsOf(doc.dock).flatMap((group) => group.tabs).find((id) => doc.panes[id]?.kind === PaneKind.Chat && doc.panes[id]?.sessionId === sessionId);
}

export type GridSession = { readonly sessionId: string; readonly title?: string };

export function openGrid(doc: LayoutDoc, sessions: readonly GridSession[]): { readonly doc: LayoutDoc; readonly plan: GridPlan } {
  const wanted = sessions.map((one) => one.sessionId);
  const placed = wanted.filter((id) => chatPaneOf(doc, id) !== undefined);
  const made = plan(placed, wanted);
  const titles = new Map(sessions.map((one) => [one.sessionId, one.title]));
  const start = activeGroup(doc);
  let next = doc;
  const paneOf = new Map<string, PaneId>(placed.map((id) => [id, chatPaneOf(doc, id) as PaneId]));
  for (const op of made.ops) {
    const reference = op.position.referenceSession === null ? undefined : paneOf.get(op.position.referenceSession);
    const target: DockGroup | undefined = reference === undefined ? groupsOf(next.dock).find((group) => group.id === start.id) : groupOfPane(next, reference);
    if (target === undefined) {
      continue;
    }
    const id = newChatPaneId(next, op.sessionId);
    const title = titles.get(op.sessionId);
    const added: DockGroup = { type: "group", id: nextGroupId(next.dock), tabs: [id], active: id };
    next = { ...next, panes: { ...next.panes, [id]: { kind: PaneKind.Chat, sessionId: op.sessionId, ...(title === undefined ? {} : { title }) } }, dock: splitAt(next.dock, target.id, axisOf(op.position.direction), added) };
    paneOf.set(op.sessionId, id);
  }
  const focus = made.focus === null ? undefined : paneOf.get(made.focus);
  const normalized = normalize(focus === undefined ? next : { ...next, active: focus });
  const group = focus === undefined ? undefined : groupOfPane(normalized, focus);
  return { doc: group === undefined || focus === undefined ? normalized : { ...normalized, dock: setActive(normalized, group.id, focus) }, plan: made };
}

const setActive = (doc: LayoutDoc, groupId: string, pane: PaneId): LayoutDoc["dock"] => {
  const walk = (tree: LayoutDoc["dock"]): LayoutDoc["dock"] => (tree.type === "group" ? (tree.id === groupId ? { ...tree, active: pane } : tree) : { ...tree, children: tree.children.map(walk) });
  return walk(doc.dock);
};

export const skippedMessage = (skipped: number): string | null => (skipped > 0 ? `Opened the first ${MAX_GRID_CELLS} of ${MAX_GRID_CELLS + skipped}` : null);
