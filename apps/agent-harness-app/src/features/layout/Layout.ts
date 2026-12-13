import { Axis, Direction, LAYOUT_VERSION, LayoutScopeKind, MAX_CHAT_PANES, PaneKind, isPaneKind } from "./Constants";

// The dock layout as plain data, and the named actions that change it. Pure: no React, no storage. Every action returns a normalized doc (a doc is
// never left with an empty group, a one-child split or a dangling active pane). Maximised is local UI state, not in the doc (`toggleMaximize`).

export type PaneId = string;
export type LayoutScope = { readonly kind: LayoutScopeKind; readonly id: string };

/** What a pane shows. Only the fields of its kind are set. */
export type PaneRef = {
  readonly kind: PaneKind;
  readonly title?: string;
  readonly sessionId?: string;
  readonly terminalId?: string;
  readonly cwd?: string;
  readonly url?: string;
  readonly profile?: string;
  /** A plugin pane: the id (`<owner>/<id>`) of its `app.pane` entry. */
  readonly pluginEntry?: string;
};

export type DockGroup = { readonly type: "group"; readonly id: string; readonly tabs: readonly PaneId[]; readonly active: PaneId | null };
export type DockSplit = { readonly type: "split"; readonly direction: Axis; readonly sizes: readonly number[]; readonly children: readonly DockTree[] };
export type DockTree = DockSplit | DockGroup;

export type LayoutDoc = {
  readonly v: typeof LAYOUT_VERSION;
  readonly scope: LayoutScope;
  readonly dock: DockTree;
  readonly panes: Readonly<Record<PaneId, PaneRef>>;
  readonly active: PaneId | null;
};

const emptyGroup = (id: string): DockGroup => ({ type: "group", id, tabs: [], active: null });

export const defaultLayout = (scope: LayoutScope): LayoutDoc => ({ v: LAYOUT_VERSION, scope, dock: emptyGroup("g1"), panes: {}, active: null });

// ---- reading the tree

/** The groups of a tree, left to right and top to bottom. */
export const groupsOf = (tree: DockTree): DockGroup[] => (tree.type === "group" ? [tree] : tree.children.flatMap(groupsOf));

export const groupOfPane = (doc: LayoutDoc, id: PaneId): DockGroup | undefined => groupsOf(doc.dock).find((group) => group.tabs.includes(id));

/** The group of the active pane, else the first group. */
export const activeGroup = (doc: LayoutDoc): DockGroup => (doc.active === null ? undefined : groupOfPane(doc, doc.active)) ?? groupsOf(doc.dock)[0] ?? emptyGroup("g1");

export function nextGroupId(tree: DockTree): string {
  const used = new Set(groupsOf(tree).map((group) => group.id));
  let n = 1;
  while (used.has(`g${n}`)) {
    n += 1;
  }
  return `g${n}`;
}

const equalSizes = (count: number): number[] => Array.from({ length: count }, () => 1 / count);

// ---- normalize

const validSizes = (sizes: readonly number[], count: number): boolean => sizes.length === count && sizes.every((size) => Number.isFinite(size) && size > 0);
const scaled = (sizes: readonly number[]): number[] => {
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return sizes.map((size) => size / total);
};

function pruneTree(tree: DockTree, keep: ReadonlySet<PaneId>, seen: Set<PaneId>): DockTree | null {
  if (tree.type === "group") {
    const tabs = tree.tabs.filter((id) => keep.has(id) && !seen.has(id) && seen.add(id));
    return tabs.length === 0 ? null : { ...tree, tabs, active: tree.active !== null && tabs.includes(tree.active) ? tree.active : (tabs[0] ?? null) };
  }
  const hadSizes = validSizes(tree.sizes, tree.children.length);
  const children: DockTree[] = [];
  const sizes: number[] = [];
  tree.children.forEach((child, at) => {
    const kept = pruneTree(child, keep, seen);
    if (kept !== null) {
      children.push(kept);
      sizes.push(hadSizes ? (tree.sizes[at] ?? 1) : 1);
    }
  });
  if (children.length === 0) {
    return null;
  }
  if (children.length === 1) {
    return children[0] ?? null;
  }
  return { ...tree, children, sizes: hadSizes && children.length === tree.children.length ? scaled(sizes) : equalSizes(children.length) };
}

/** The doc with the rules applied: panes whose session is gone (by `sessionExists`) dropped, panes in no group dropped, empty groups dropped, a split with one child collapsed, bad sizes reset to equal, the active pane valid. */
export function normalize(doc: LayoutDoc, sessionExists: (sessionId: string) => boolean = () => true): LayoutDoc {
  const keep = new Set(Object.keys(doc.panes).filter((id) => {
    const sessionId = doc.panes[id]?.sessionId;
    return sessionId === undefined || sessionExists(sessionId);
  }));
  const seen = new Set<PaneId>();
  const dock = pruneTree(doc.dock, keep, seen) ?? emptyGroup(doc.dock.type === "group" ? doc.dock.id : "g1");
  const panes = Object.fromEntries(Object.entries(doc.panes).filter(([id]) => seen.has(id)));
  const active = doc.active !== null && seen.has(doc.active) ? doc.active : (groupsOf(dock).find((group) => group.active !== null)?.active ?? null);
  return { ...doc, dock, panes, active };
}

// ---- parse

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === "string");

function validTree(tree: unknown, depth = 0): boolean {
  if (!isRecord(tree) || depth > 16) {
    return false;
  }
  if (tree.type === "group") {
    return typeof tree.id === "string" && isStringList(tree.tabs) && (tree.active === null || typeof tree.active === "string");
  }
  return (
    tree.type === "split" &&
    (tree.direction === Axis.Row || tree.direction === Axis.Column) &&
    Array.isArray(tree.sizes) &&
    tree.sizes.every((size) => typeof size === "number") &&
    Array.isArray(tree.children) &&
    tree.children.every((child) => validTree(child, depth + 1))
  );
}

const textFields = ["title", "sessionId", "terminalId", "cwd", "url", "profile", "pluginEntry"] as const;
function validPane(pane: unknown): pane is PaneRef {
  return isRecord(pane) && isPaneKind(pane.kind) && textFields.every((field) => pane[field] === undefined || typeof pane[field] === "string");
}

/** A saved doc, read defensively: anything that is not a valid doc of this version (corrupt, unknown `v`, wrong shape) gives `defaultLayout(scope)`. Never throws. */
export function parseLayout(raw: unknown, scope: LayoutScope, sessionExists?: (sessionId: string) => boolean): LayoutDoc {
  try {
    if (!isRecord(raw) || raw.v !== LAYOUT_VERSION || !validTree(raw.dock) || !isRecord(raw.panes) || !Object.values(raw.panes).every(validPane)) {
      return defaultLayout(scope);
    }
    const active = typeof raw.active === "string" ? raw.active : null;
    return normalize({ v: LAYOUT_VERSION, scope, dock: raw.dock as DockTree, panes: raw.panes as Record<PaneId, PaneRef>, active }, sessionExists);
  } catch {
    return defaultLayout(scope);
  }
}

// ---- actions

export const mapGroup = (tree: DockTree, id: string, change: (group: DockGroup) => DockTree): DockTree =>
  tree.type === "group" ? (tree.id === id ? change(tree) : tree) : { ...tree, children: tree.children.map((child) => mapGroup(child, id, change)) };

/** Show and focus `id` (no change when there is no such pane). */
export function focusPane(doc: LayoutDoc, id: PaneId): LayoutDoc {
  const group = groupOfPane(doc, id);
  return group === undefined ? doc : { ...doc, dock: mapGroup(doc.dock, group.id, (one) => ({ ...one, active: id })), active: id };
}

/** Add a pane at the end of the active group and focus it; a pane that exists is only focused. */
export function openPane(doc: LayoutDoc, id: PaneId, ref: PaneRef): LayoutDoc {
  if (doc.panes[id] !== undefined) {
    return focusPane(doc, id);
  }
  const target = activeGroup(doc);
  return normalize({ ...doc, panes: { ...doc.panes, [id]: ref }, dock: mapGroup(doc.dock, target.id, (group) => ({ ...group, tabs: [...group.tabs, id], active: id })), active: id });
}

/** Remove a pane. When it was the focused one, the one before it in its group is focused (or the one after it, or another group's). A chat pane takes the Tasks tab of its chat with it unless another pane still shows that chat. */
export function closePane(doc: LayoutDoc, id: PaneId): LayoutDoc {
  const closed = removePane(doc, id);
  return doc.panes[id]?.kind === PaneKind.Chat ? dropOrphanTasks(closed) : closed;
}

function removePane(doc: LayoutDoc, id: PaneId): LayoutDoc {
  const group = groupOfPane(doc, id);
  if (group === undefined) {
    return doc;
  }
  const rest = group.tabs.filter((one) => one !== id);
  const next = rest[Math.max(0, group.tabs.indexOf(id) - 1)] ?? null;
  const dock = mapGroup(doc.dock, group.id, (one) => ({ ...one, tabs: rest, active: one.active === id ? next : one.active }));
  const { [id]: _gone, ...panes } = doc.panes;
  return normalize({ ...doc, dock, panes, active: doc.active === id ? next : doc.active });
}

/** Move a pane to the end of another group and focus it. */
export function moveToGroup(doc: LayoutDoc, id: PaneId, groupId: string): LayoutDoc {
  const from = groupOfPane(doc, id);
  if (from === undefined || from.id === groupId || !groupsOf(doc.dock).some((group) => group.id === groupId)) {
    return doc;
  }
  const dock = mapGroup(
    mapGroup(doc.dock, from.id, (group) => ({ ...group, tabs: group.tabs.filter((one) => one !== id) })),
    groupId,
    (group) => ({ ...group, tabs: [...group.tabs, id], active: id }),
  );
  return normalize({ ...doc, dock, active: id });
}

export function splitAt(tree: DockTree, groupId: string, direction: Axis, added: DockGroup): DockTree {
  if (tree.type === "group") {
    return tree.id === groupId ? { type: "split", direction, sizes: equalSizes(2), children: [tree, added] } : tree;
  }
  const at = tree.children.findIndex((child) => child.type === "group" && child.id === groupId);
  if (at >= 0 && tree.direction === direction) {
    const children = [...tree.children.slice(0, at + 1), added, ...tree.children.slice(at + 1)];
    return { ...tree, children, sizes: equalSizes(children.length) };
  }
  return { ...tree, children: tree.children.map((child) => splitAt(child, groupId, direction, added)) };
}

/** Put a new pane in a new group next to the active group (to its right for `row`, below for `column`) and focus it. A pane that exists is only focused. */
export function splitActive(doc: LayoutDoc, direction: Axis, id: PaneId, ref: PaneRef): LayoutDoc {
  if (doc.panes[id] !== undefined) {
    return focusPane(doc, id);
  }
  const target = activeGroup(doc);
  const added: DockGroup = { type: "group", id: nextGroupId(doc.dock), tabs: [id], active: id };
  return normalize({ ...doc, panes: { ...doc.panes, [id]: ref }, dock: splitAt(doc.dock, target.id, direction, added), active: id });
}

const edgeGroup = (tree: DockTree, axis: Axis, forward: boolean): DockGroup => {
  if (tree.type === "group") {
    return tree;
  }
  const child = tree.direction === axis && !forward ? tree.children[tree.children.length - 1] : tree.children[0];
  return edgeGroup(child ?? emptyGroup("g1"), axis, forward);
};

function neighbour(tree: DockTree, groupId: string, axis: Axis, forward: boolean): { found: boolean; target: DockGroup | null } {
  if (tree.type === "group") {
    return { found: tree.id === groupId, target: null };
  }
  for (const [at, child] of tree.children.entries()) {
    const inside = neighbour(child, groupId, axis, forward);
    if (!inside.found) {
      continue;
    }
    const sibling = inside.target === null && tree.direction === axis ? tree.children[at + (forward ? 1 : -1)] : undefined;
    return sibling === undefined ? inside : { found: true, target: edgeGroup(sibling, axis, forward) };
  }
  return { found: false, target: null };
}

/** Focus the pane of the group next to the active group in `direction` (no change at an edge). */
export function focusDirection(doc: LayoutDoc, direction: Direction): LayoutDoc {
  const axis = direction === Direction.Left || direction === Direction.Right ? Axis.Row : Axis.Column;
  const found = neighbour(doc.dock, activeGroup(doc).id, axis, direction === Direction.Right || direction === Direction.Down);
  return found.target?.active == null ? doc : focusPane(doc, found.target.active);
}

/** The maximised pane after a toggle on `id`: none when it already was the maximised one. Local UI state, not in the doc. */
export const toggleMaximize = (maximized: PaneId | null, id: PaneId | null): PaneId | null => (id === null || maximized === id ? null : id);

// ---- chat panes and sessions

const chatPanesInOrder = (doc: LayoutDoc): PaneId[] => groupsOf(doc.dock).flatMap((group) => group.tabs).filter((id) => doc.panes[id]?.kind === PaneKind.Chat);

/** The session of the focused pane when it is a chat pane. */
export const sessionOfFocusedPane = (doc: LayoutDoc): string | null => (doc.active === null ? null : (doc.panes[doc.active]?.sessionId ?? null));

/** The id of a new chat pane of a session: `chat:<session>`, then `chat:<session>:2`, and so on. */
export function newChatPaneId(doc: LayoutDoc, sessionId: string): PaneId {
  let id = `chat:${sessionId}`;
  for (let n = 2; doc.panes[id] !== undefined; n += 1) {
    id = `chat:${sessionId}:${n}`;
  }
  return id;
}

/**
 * Open a session in the dock. `focus-or-replace`: focus a chat pane that already shows it, else show it in the focused group in place of the
 * focused chat pane (a new pane when there is none). `beside`: split to the right of the focused group and open it there. At the cap of chat
 * panes a replace still works, a beside or a new pane focuses the focused pane's group instead (no change).
 */
export function openSessionPane(doc: LayoutDoc, sessionId: string, options: { readonly mode: "focus-or-replace" | "beside" }): LayoutDoc {
  const existing = chatPanesInOrder(doc).find((id) => doc.panes[id]?.sessionId === sessionId);
  if (existing !== undefined && options.mode === "focus-or-replace") {
    return focusPane(doc, existing);
  }
  const ref: PaneRef = { kind: PaneKind.Chat, sessionId };
  const id = newChatPaneId(doc, sessionId);
  const full = chatPanesInOrder(doc).length >= MAX_CHAT_PANES;
  if (options.mode === "beside") {
    return full ? doc : splitActive(doc, Axis.Row, id, ref);
  }
  const current = doc.active !== null && doc.panes[doc.active]?.kind === PaneKind.Chat ? doc.active : null;
  if (current === null) {
    return full ? doc : openPane(doc, id, ref);
  }
  return dropOrphanTasks({ ...doc, panes: { ...doc.panes, [current]: { ...doc.panes[current], ...ref } } });
}

// ---- an orchestrator chat as panes

/** The id of the Tasks pane of an orchestrator chat: `tasks:<session>`. */
export const tasksPaneId = (sessionId: string): PaneId => `tasks:${sessionId}`;

/** The doc without the Tasks panes whose chat is no longer open (the chat pane closed, or shows another session now). */
export function dropOrphanTasks(doc: LayoutDoc): LayoutDoc {
  const orphans = Object.entries(doc.panes).filter(([, ref]) => ref.kind === PaneKind.Tasks && ref.sessionId !== undefined && chatPaneOf(doc, ref.sessionId) === undefined);
  return orphans.reduce((current, [id]) => removePane(current, id), doc);
}

/** The first chat pane that shows `sessionId`. */
const chatPaneOf = (doc: LayoutDoc, sessionId: string): PaneId | undefined => chatPanesInOrder(doc).find((id) => doc.panes[id]?.sessionId === sessionId);

/** Give the chat of `sessionId` a Tasks tab right before it in its group (the orchestrator's chat is Tasks, then Orchestrator). Focus does not move; a Tasks pane that exists, or a chat that is not open, changes nothing. */
export function ensureTasksPane(doc: LayoutDoc, sessionId: string): LayoutDoc {
  const chat = chatPaneOf(doc, sessionId);
  const id = tasksPaneId(sessionId);
  const group = chat === undefined ? undefined : groupOfPane(doc, chat);
  if (chat === undefined || group === undefined || doc.panes[id] !== undefined) {
    return doc;
  }
  const tabs = [...group.tabs];
  tabs.splice(tabs.indexOf(chat), 0, id);
  return normalize({ ...doc, panes: { ...doc.panes, [id]: { kind: PaneKind.Tasks, title: "Tasks", sessionId } }, dock: mapGroup(doc.dock, group.id, (one) => ({ ...one, tabs })) });
}

/** Show the Tasks tab of the chat `sessionId` (made when it has none) and focus it; a chat that is not open changes nothing. */
export const showTasksPane = (doc: LayoutDoc, sessionId: string): LayoutDoc => focusPane(ensureTasksPane(doc, sessionId), tasksPaneId(sessionId));

/** Whether the layout holds as many chat panes as it may (`MAX_CHAT_PANES`). */
export const chatPanesFull = (doc: LayoutDoc): boolean => chatPanesInOrder(doc).length >= MAX_CHAT_PANES;

/** A chat pane of a new session as the last tab of the focused group, focused; no change at the cap of chat panes. */
export const openNewChatPane = (doc: LayoutDoc, sessionId: string): LayoutDoc => (chatPanesFull(doc) ? doc : openPane(doc, newChatPaneId(doc, sessionId), { kind: PaneKind.Chat, sessionId }));

/** Whether a delegate (a sub-agent session) opened on its own route gets a Tasks tab: only when its root chat is not open as a pane (beside its root it is a tab of the root's group, which has the Tasks). */
export const delegateTasksWanted = (doc: LayoutDoc, sessionId: string, rootId: string | null): boolean => rootId !== null && rootId !== sessionId && chatPaneOf(doc, rootId) === undefined;

/** Open an agent's session as a tab of the group of its root chat and focus it; a pane that already shows it is only focused. At the cap of chat panes the root chat is focused instead. */
export function openAgentPane(doc: LayoutDoc, rootId: string, sessionId: string, title: string): LayoutDoc {
  const existing = chatPaneOf(doc, sessionId);
  if (existing !== undefined) {
    return focusPane(doc, existing);
  }
  const root = chatPaneOf(doc, rootId);
  const group = root === undefined ? undefined : groupOfPane(doc, root);
  if (root === undefined || group === undefined || chatPanesInOrder(doc).length >= MAX_CHAT_PANES) {
    return root === undefined ? openSessionPane(doc, sessionId, { mode: "focus-or-replace" }) : focusPane(doc, root);
  }
  const id = newChatPaneId(doc, sessionId);
  return normalize({ ...doc, panes: { ...doc.panes, [id]: { kind: PaneKind.Chat, sessionId, title } }, dock: mapGroup(doc.dock, group.id, (one) => ({ ...one, tabs: [...one.tabs, id], active: id })), active: id });
}

/** The chat panes to stop rendering: of the hidden ones (`hiddenIds`: a background tab), the oldest (first in the document) beyond `MAX_CHAT_PANES` in all. Their feeds stay open. */
export function chatPanesToSuspend(doc: LayoutDoc, hiddenIds: ReadonlySet<PaneId> | readonly PaneId[]): PaneId[] {
  const hidden = new Set(hiddenIds);
  const chats = chatPanesInOrder(doc);
  const over = chats.length - MAX_CHAT_PANES;
  return over <= 0 ? [] : chats.filter((id) => hidden.has(id)).slice(0, over);
}

// ---- browser panes

/** The id of a new browser pane: `browser:1`, then `browser:2`, and so on. */
export function newBrowserPaneId(doc: LayoutDoc): PaneId {
  let n = 1;
  while (doc.panes[`browser:${n}`] !== undefined) {
    n += 1;
  }
  return `browser:${n}`;
}

// ---- changes panes

/** The id of a new Changes pane: `changes:1`, then `changes:2`, and so on. */
export function newChangesPaneId(doc: LayoutDoc): PaneId {
  let n = 1;
  while (doc.panes[`changes:${n}`] !== undefined) {
    n += 1;
  }
  return `changes:${n}`;
}

/**
 * Show the changes of `sessionId` (when given): the first Changes pane is pointed at the session and focused, else one is opened beside the focused pane. One pane serves the
 * dock; the session it follows is the one of the chat it was opened from.
 */
export function openChangesPane(doc: LayoutDoc, sessionId?: string): LayoutDoc {
  const existing = Object.keys(doc.panes).find((id) => doc.panes[id]?.kind === PaneKind.Changes);
  const session = sessionId === undefined ? {} : { sessionId };
  if (existing !== undefined) {
    return focusPane(updatePaneRef(doc, existing, session), existing);
  }
  return splitActive(doc, Axis.Row, newChangesPaneId(doc), { kind: PaneKind.Changes, title: "Changes", ...session });
}

/** The url a browser pane shows (JSON text only); no change for a pane that is not there or already shows it. */
export function setPaneUrl(doc: LayoutDoc, id: PaneId, url: string): LayoutDoc {
  const ref = doc.panes[id];
  return ref === undefined || ref.url === url ? doc : { ...doc, panes: { ...doc.panes, [id]: { ...ref, url } } };
}

// ---- plugin panes

/** The id of the pane of a plugin entry (one pane per entry). */
export const pluginPaneId = (entryId: string): PaneId => `plugin:${entryId}`;

/** Open the pane of an `app.pane` entry beside the focused one; when it is already open, focus it instead of a second. */
export function openPluginPane(doc: LayoutDoc, entryId: string, title?: string): LayoutDoc {
  return splitActive(doc, Axis.Row, pluginPaneId(entryId), { kind: PaneKind.Plugin, pluginEntry: entryId, ...(title === undefined ? {} : { title }) });
}

// ---- terminal panes

/** The id of the pane of a terminal. */
export const terminalPaneId = (terminalId: string): PaneId => `terminal:${terminalId}`;

/** Change fields of a pane (a respawned terminal gets its new id; the pane keeps its place). An unknown pane is left alone. */
export function updatePaneRef(doc: LayoutDoc, id: PaneId, patch: Partial<PaneRef>): LayoutDoc {
  const ref = doc.panes[id];
  return ref === undefined ? doc : { ...doc, panes: { ...doc.panes, [id]: { ...ref, ...patch } } };
}

/** A terminal pane to the right of the focused group, focused. The ref holds only the id, the folder and the title: never the screen. */
export function openTerminalPane(doc: LayoutDoc, terminalId: string, fields: { readonly cwd: string; readonly title: string }): LayoutDoc {
  return splitActive(doc, Axis.Row, terminalPaneId(terminalId), { kind: PaneKind.Terminal, terminalId, cwd: fields.cwd, title: fields.title });
}
