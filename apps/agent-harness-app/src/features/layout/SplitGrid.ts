import { Axis, PaneKind } from "./Constants";
import type { DockGroup, LayoutDoc, PaneId } from "./Layout";
import { activeGroup, groupOfPane, groupsOf, nextGroupId, newChatPaneId, normalize, splitAt } from "./Layout";

// "Open the sub-agents in a split" (the button of the sub-agent summary line), pure. The chat the person is in stays where it is; ONE region is split
// off to its right and the region is subdivided into a grid of sub-agent chats, one chat per cell.
//
//   count   1    2    3    4    5    6    7    8      (columns x rows; the left column is filled first, no empty cell)
//   grid    1x1  1x2  1x3  2x2  2x3  2x3  2x4  2x4
//
// The shape in dock terms, which is what "one horizontal split, then vertical splits" comes to: the window is split into the chat (left) and the region
// (right); the region is a stack of rows (vertical splits) and a row holding two chats is split side by side (the second column). The plan below is a
// list of "add this pane next to that one" operations, so the executor only runs them; the library keeps every split of one direction in one branch,
// so a column of three cells is one branch of three equal shares.

/** The most sub-agent chats one press opens: the dock draws at most this many chat panes (`MAX_CHAT_PANES`). */
export const MAX_GRID_CELLS = 8;
/** Up to this many chats the region is one column; beyond it, two. */
const SINGLE_COLUMN_MAX = 3;

export const GridDirection = { Right: "right", Below: "below" } as const;
export type GridDirection = (typeof GridDirection)[keyof typeof GridDirection];

export type Grid = {
  readonly columns: number;
  readonly rows: number;
  /** `cells[column]` holds the indices (into the wanted list) of that column, top to bottom: column-major, the left column first. */
  readonly cells: readonly (readonly number[])[];
};

/** The grid of `count` chats (clamped to 0..`MAX_GRID_CELLS`). */
export function gridFor(count: number): Grid {
  const n = Math.max(0, Math.min(MAX_GRID_CELLS, Math.trunc(count) || 0));
  const columns = n === 0 ? 0 : n <= SINGLE_COLUMN_MAX ? 1 : 2;
  const rows = columns === 0 ? 0 : Math.ceil(n / columns);
  const left = columns === 2 ? Math.ceil(n / 2) : n;
  const indices = Array.from({ length: n }, (_, at) => at);
  return { columns, rows, cells: columns === 0 ? [] : columns === 1 ? [indices] : [indices.slice(0, left), indices.slice(left)] };
}

/** Where a pane goes: next to the pane of `referenceSession` (null: the focused group). `right` splits side by side, `below` stacks. */
export type GridOp = { readonly sessionId: string; readonly position: { readonly referenceSession: string | null; readonly direction: GridDirection } };

export type GridPlan = {
  /** What to add, in the order to add it. */
  readonly ops: readonly GridOp[];
  /** The session to focus after the plan: the first wanted one. Null when nothing is wanted. */
  readonly focus: string | null;
  /** How many of the wanted sessions were left out because of the cap. */
  readonly skipped: number;
};

/**
 * The operations that put `wanted` (sessions, in the order of the sub-agent rows) on screen. `placed` is the subset already open in the dock: those are
 * not moved or opened again. The grid rule is computed over the missing ones only; the first missing chat goes right of the last placed one (the region
 * that exists), or right of the focused group when none is placed. Then the rest of the left column goes below its predecessor, and each chat of the
 * right column goes right of the left-column chat of its row.
 */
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

/** The chat pane of a session in the doc, if one is open (the first in reading order). */
function chatPaneOf(doc: LayoutDoc, sessionId: string): PaneId | undefined {
  return groupsOf(doc.dock).flatMap((group) => group.tabs).find((id) => doc.panes[id]?.kind === PaneKind.Chat && doc.panes[id]?.sessionId === sessionId);
}

/** The titles to give new panes, by session id. */
export type GridSession = { readonly sessionId: string; readonly title?: string };

/**
 * The doc after the button: sessions that are open are focused (never opened twice, never moved), the missing ones are added by `plan` into one region,
 * and the first wanted session is focused. Pressing it again changes nothing but the focus. Also returns the plan, for the caller's message.
 */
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

/** The one-line message when the cap left sessions out, or null. */
export const skippedMessage = (skipped: number): string | null => (skipped > 0 ? `Opened the first ${MAX_GRID_CELLS} of ${MAX_GRID_CELLS + skipped}` : null);
