import { Axis, Direction, LAYOUT_VERSION, LayoutScopeKind, MAX_CHAT_PANES, MAX_CLOSED_TABS, PaneKind, isPaneKind } from "./Constants";
import { isProjectTasksPane } from "./ProjectTasksIdentity";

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
  /** Historical file diff: snapshot turn, alongside sessionId and path. */
  readonly turnId?: string;
  readonly cwd?: string;
  /** A file pane: the project the file belongs to and its absolute path (the content is read again on restore, never saved); its `sessionId` (optional) is the session whose bound task folder holds the file. */
  readonly projectId?: string;
  readonly path?: string;
  readonly url?: string;
  readonly profile?: string;
  /** A plugin pane: the id (`<owner>/<id>`) of its `app.pane` entry. */
  readonly pluginEntry?: string;
  /** A pinned tab is kept by Close Others and has no close mark (the context menu pins and unpins it). */
  readonly pinned?: boolean;
  /** The tab colour: a `TabColor` of `TabMenu.ts` (absent: none). */
  readonly color?: string;
};

export type DockGroup = { readonly type: "group"; readonly id: string; readonly tabs: readonly PaneId[]; readonly active: PaneId | null };
export type DockSplit = { readonly type: "split"; readonly direction: Axis; readonly sizes: readonly number[]; readonly children: readonly DockTree[] };
export type DockTree = DockSplit | DockGroup;

export type ClosedTab = { readonly id: PaneId; readonly ref: PaneRef; readonly groupId: string; readonly index: number };

export type LayoutDoc = {
  readonly v: typeof LAYOUT_VERSION;
  readonly scope: LayoutScope;
  readonly dock: DockTree;
  readonly panes: Readonly<Record<PaneId, PaneRef>>;
  readonly active: PaneId | null;
  /** Manual close actions, oldest first. */
  readonly closedTabs?: readonly ClosedTab[];
  /** Completed once per project workspace; closing the session tab retains this marker. */
  readonly projectSetup?: { readonly sessionId: string };
};

const emptyGroup = (id: string): DockGroup => ({ type: "group", id, tabs: [], active: null });

export const defaultLayout = (scope: LayoutScope): LayoutDoc => ({ v: LAYOUT_VERSION, scope, dock: emptyGroup("g1"), panes: {}, active: null });

// ---- reading the tree

/** The groups of a tree, left to right and top to bottom. */
export const groupsOf = (tree: DockTree): DockGroup[] => (tree.type === "group" ? [tree] : tree.children.flatMap(groupsOf));

/** The group whose tab band reaches the dock's top-right corner: the last child of a row (side by side), the first of a column (stacked). */
export function topRightGroup(tree: DockTree): DockGroup | undefined {
  if (tree.type === "group") {
    return tree;
  }
  const next = tree.direction === Axis.Row ? tree.children[tree.children.length - 1] : tree.children[0];
  return next === undefined ? undefined : topRightGroup(next);
}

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

const textFields = ["title", "sessionId", "turnId", "terminalId", "cwd", "projectId", "path", "url", "profile", "pluginEntry"] as const;
function validPane(pane: unknown): pane is PaneRef {
  return isRecord(pane) && isPaneKind(pane.kind) && textFields.every((field) => pane[field] === undefined || typeof pane[field] === "string") && (pane.color === undefined || typeof pane.color === "string") && (pane.pinned === undefined || typeof pane.pinned === "boolean");
}

function validClosedTab(value: unknown): value is ClosedTab {
  return isRecord(value) && typeof value.id === "string" && typeof value.groupId === "string" && Number.isSafeInteger(value.index) && (value.index as number) >= 0 && validPane(value.ref);
}

/** A saved doc, read defensively: anything that is not a valid doc of this version (corrupt, unknown `v`, wrong shape) gives `defaultLayout(scope)`. Never throws. */
export function parseLayout(raw: unknown, scope: LayoutScope, sessionExists?: (sessionId: string) => boolean): LayoutDoc {
  try {
    if (!isRecord(raw) || raw.v !== LAYOUT_VERSION || !validTree(raw.dock) || !isRecord(raw.panes) || !Object.values(raw.panes).every(validPane)) {
      return defaultLayout(scope);
    }
    const active = typeof raw.active === "string" ? raw.active : null;
    const projectSetup = scope.kind === LayoutScopeKind.Project && isRecord(raw.projectSetup) && typeof raw.projectSetup.sessionId === "string" && raw.projectSetup.sessionId.length > 0 ? { sessionId: raw.projectSetup.sessionId } : undefined;
    const closedTabs = Array.isArray(raw.closedTabs) ? raw.closedTabs.filter(validClosedTab).filter(({ ref }) => ref.sessionId === undefined || sessionExists?.(ref.sessionId) !== false).slice(-MAX_CLOSED_TABS) : undefined;
    return normalize({ v: LAYOUT_VERSION, scope, dock: raw.dock as DockTree, panes: raw.panes as Record<PaneId, PaneRef>, active, ...(closedTabs === undefined ? {} : { closedTabs }), ...(projectSetup === undefined ? {} : { projectSetup }) }, sessionExists);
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
  if (doc.active === id && group?.active === id) return doc;
  return group === undefined ? doc : { ...doc, dock: mapGroup(doc.dock, group.id, (one) => ({ ...one, active: id })), active: id };
}

const mapGroups = (tree: DockTree, change: (group: DockGroup) => DockGroup): DockTree => (tree.type === "group" ? change(tree) : { ...tree, children: tree.children.map((child) => mapGroups(child, change)) });

/**
 * The doc after the library reported its layout. `snapshot` was made from `rendered` (the doc the library last showed). When the store has not moved since, the snapshot is the answer.
 * When it has, the library report is stale about what the store decided: the store wins on the panes and on the focus (the shown tab of each group and the focused pane); only the
 * arrangement (splits, sizes, where a tab sits) comes from the library. If the set of panes differs, the store wins whole: the next sync will show it.
 */
export function mergeLibraryLayout(current: LayoutDoc, rendered: LayoutDoc, snapshot: LayoutDoc): LayoutDoc {
  if (current === rendered) return snapshot;
  const same = Object.keys(current.panes).length === Object.keys(snapshot.panes).length && Object.keys(current.panes).every((id) => snapshot.panes[id] !== undefined);
  if (!same) return current;
  const shown = new Map(groupsOf(current.dock).map((group) => [group.id, group.active]));
  const dock = mapGroups(snapshot.dock, (group) => { const wanted = shown.get(group.id); return wanted !== undefined && wanted !== null && group.tabs.includes(wanted) ? { ...group, active: wanted } : group; });
  const active = current.active !== null && groupOfPane({ ...snapshot, dock }, current.active) !== undefined ? current.active : snapshot.active;
  return normalize({ ...snapshot, panes: current.panes, closedTabs: current.closedTabs, dock, active });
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
  if (isProjectTasksPane(doc, id)) return doc;
  const closed = removePane(doc, id);
  return doc.panes[id]?.kind === PaneKind.Chat ? dropOrphanTasks(closed) : closed;
}

/** Manual close -> push one history entry; protected/unknown tab -> unchanged. Automatic removals use closePane. */
export function closeTab(doc: LayoutDoc, id: PaneId): LayoutDoc {
  const ref = doc.panes[id];
  const group = groupOfPane(doc, id);
  if (ref === undefined || group === undefined || ref.pinned === true) return doc;
  const next = closePane(doc, id);
  if (next === doc) return doc;
  return { ...next, closedTabs: [...(doc.closedTabs ?? []), { id, ref, groupId: group.id, index: group.tabs.indexOf(id) }].slice(-MAX_CLOSED_TABS) };
}

/** Reopen -> pop and focus; a missing group uses the active group, and reused ids never overwrite live panes. */
export function reopenClosedTab(doc: LayoutDoc): LayoutDoc {
  const entry = doc.closedTabs?.at(-1);
  if (entry === undefined) return doc;
  let id = entry.id;
  let suffix = 1;
  while (doc.panes[id] !== undefined) id = `${entry.id}:reopened:${suffix++}`;
  const target = groupsOf(doc.dock).find((group) => group.id === entry.groupId) ?? activeGroup(doc);
  const index = Math.min(entry.index, target.tabs.length);
  return normalize({ ...doc, closedTabs: doc.closedTabs!.slice(0, -1), panes: { ...doc.panes, [id]: entry.ref }, dock: mapGroup(doc.dock, target.id, (group) => ({ ...group, tabs: [...group.tabs.slice(0, index), id, ...group.tabs.slice(index)], active: id })), active: id });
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

/**
 * The chat pane that shows a session. With one pane it is that one. With several views of the same session the most recently used wins: the focused one, else one that is the
 * shown tab of its group, else the first in reading order. (The doc keeps no clock: focus and the shown tab are the record of use.)
 */
export function sessionPaneOf(doc: LayoutDoc, sessionId: string): PaneId | undefined {
  const matches = chatPanesInOrder(doc).filter((id) => doc.panes[id]?.sessionId === sessionId);
  return matches.find((id) => id === doc.active) ?? matches.find((id) => groupOfPane(doc, id)?.active === id) ?? matches[0];
}

export const SessionActivation = { Focused: "focused", Opened: "opened", AlreadyActive: "already-active" } as const;
export type SessionActivation = (typeof SessionActivation)[keyof typeof SessionActivation];

/**
 * The one command for "go to this session" (a sidebar row, a link, a key): its open tab is focused in whatever group holds it (also a hidden tab of a group), else a tab is opened.
 * The outcome says which; "already-active" returns the same doc, so the caller that must make the library agree re-syncs it itself.
 */
export function activateSession(doc: LayoutDoc, sessionId: string, title?: string): { readonly doc: LayoutDoc; readonly outcome: SessionActivation } {
  const existing = sessionPaneOf(doc, sessionId);
  const next = openSessionPane(doc, sessionId, { mode: "open-or-activate", ...(title === undefined ? {} : { title }) });
  const outcome = existing === undefined ? SessionActivation.Opened : doc.active === existing && groupOfPane(doc, existing)?.active === existing ? SessionActivation.AlreadyActive : SessionActivation.Focused;
  return { doc: next, outcome };
}

/** The id of a new chat pane of a session: `chat:<session>`, then `chat:<session>:2`, and so on. */
export function newChatPaneId(doc: LayoutDoc, sessionId: string): PaneId {
  let id = `chat:${sessionId}`;
  for (let n = 2; doc.panes[id] !== undefined; n += 1) {
    id = `chat:${sessionId}:${n}`;
  }
  return id;
}

/**
 * Normal navigation uses `open-or-activate`: focus the exact chat or append it. Explicit `focus-or-replace` replaces the focused chat;
 * `beside` opens a separate view in a split. The live render budget never removes or refuses tab identities.
 */
export function openSessionPane(doc: LayoutDoc, sessionId: string, options: { readonly mode: "open-or-activate" | "focus-or-replace" | "beside"; readonly title?: string }): LayoutDoc {
  const existing = sessionPaneOf(doc, sessionId);
  if (existing !== undefined && options.mode !== "beside") {
    return focusPane(options.title === undefined || doc.panes[existing]?.title === options.title ? doc : updatePaneRef(doc, existing, { title: options.title }), existing);
  }
  const ref: PaneRef = { kind: PaneKind.Chat, sessionId, ...(options.title === undefined ? {} : { title: options.title }) };
  const id = newChatPaneId(doc, sessionId);
  if (options.mode === "open-or-activate") return openPane(doc, id, ref);
  if (options.mode === "beside") {
    return splitActive(doc, Axis.Row, id, ref);
  }
  const current = doc.active !== null && doc.panes[doc.active]?.kind === PaneKind.Chat ? doc.active : null;
  if (current === null) {
    return openPane(doc, id, ref);
  }
  return dropOrphanTasks({ ...doc, panes: { ...doc.panes, [current]: { ...doc.panes[current], ...ref } } });
}

// ---- legacy Tasks cleanup and session panes

/** Remove legacy session Tasks on replacement; project Tasks has no session reference. */
export function dropOrphanTasks(doc: LayoutDoc): LayoutDoc {
  return Object.entries(doc.panes).filter(([, ref]) => ref.kind === PaneKind.Tasks && ref.sessionId !== undefined).reduce((next, [id]) => removePane(next, id), doc);
}
/** First chat pane matching the session, never a Tasks or Changes association. */
const chatPaneOf = sessionPaneOf;

/** A new session as the last tab of the focused group. */
export const openNewChatPane = (doc: LayoutDoc, sessionId: string): LayoutDoc => openSessionPane(doc, sessionId, { mode: "open-or-activate" });

// ---- the draft chat pane: the new-session landing as a tab

/** The title of a draft chat pane (a chat pane with no session yet: it shows the new-session landing). */
export const DRAFT_PANE_TITLE = "New session";

/** A draft chat pane is a chat pane that has no session: its body is the new-session landing, and sending the first message binds it to the session it creates. */
export const isDraftPane = (ref: PaneRef | undefined): boolean => ref?.kind === PaneKind.Chat && ref.sessionId === undefined;

/** The draft chat pane of a layout: the focused one, else the first in reading order. */
export function draftPaneOf(doc: LayoutDoc): PaneId | undefined {
  const drafts = chatPanesInOrder(doc).filter((id) => isDraftPane(doc.panes[id]));
  return drafts.find((id) => id === doc.active) ?? drafts[0];
}

/** The id of a new draft pane: `chat:new`, then `chat:new:2`, and so on. */
function newDraftPaneId(doc: LayoutDoc): PaneId {
  let id = "chat:new";
  for (let n = 2; doc.panes[id] !== undefined; n += 1) {
    id = `chat:new:${n}`;
  }
  return id;
}

/** "New session": the draft pane is focused when the layout has one, else it opens as the last tab of the focused group. The other tabs stay as they are. */
export function openDraftPane(doc: LayoutDoc): LayoutDoc {
  const existing = draftPaneOf(doc);
  return existing !== undefined ? focusPane(doc, existing) : openPane(doc, newDraftPaneId(doc), { kind: PaneKind.Chat, title: DRAFT_PANE_TITLE });
}

/**
 * The first message of a draft pane made `sessionId`: the pane keeps its place and becomes that session's chat. When the layout already has a tab for the session, that tab is
 * focused and the draft closes. A pane that is not a draft is not changed.
 */
export function bindDraftPane(doc: LayoutDoc, paneId: PaneId, sessionId: string, title?: string): LayoutDoc {
  if (!isDraftPane(doc.panes[paneId])) return doc;
  const existing = sessionPaneOf(doc, sessionId);
  if (existing !== undefined) return focusPane(closePane(doc, paneId), existing);
  return { ...doc, panes: { ...doc.panes, [paneId]: { ...doc.panes[paneId], kind: PaneKind.Chat, sessionId, ...(title === undefined ? {} : { title }) } } };
}

/** Open an agent in its root's group, or the focused group when the root has no pane. */
export function openAgentPane(doc: LayoutDoc, rootId: string, sessionId: string, title: string): LayoutDoc {
  const existing = chatPaneOf(doc, sessionId);
  if (existing !== undefined) {
    return focusPane(doc, existing);
  }
  const root = chatPaneOf(doc, rootId);
  const group = root === undefined ? undefined : groupOfPane(doc, root);
  if (root === undefined || group === undefined) {
    return root === undefined ? openSessionPane(doc, sessionId, { mode: "open-or-activate", title }) : focusPane(doc, root);
  }
  const id = newChatPaneId(doc, sessionId);
  return normalize({ ...doc, panes: { ...doc.panes, [id]: { kind: PaneKind.Chat, sessionId, title } }, dock: mapGroup(doc.dock, group.id, (one) => ({ ...one, tabs: [...one.tabs, id], active: id })), active: id });
}

/** Suspend old background views first, then other unfocused views until the live budget fits; feeds and drafts remain owned by the session. */
export function chatPanesToSuspend(doc: LayoutDoc, hiddenIds: ReadonlySet<PaneId> | readonly PaneId[]): PaneId[] {
  const hidden = new Set(hiddenIds);
  const chats = chatPanesInOrder(doc);
  const over = chats.length - MAX_CHAT_PANES;
  const candidates = chats.filter((id) => id !== doc.active);
  return over <= 0 ? [] : [...candidates.filter((id) => hidden.has(id)), ...candidates.filter((id) => !hidden.has(id))].slice(0, over);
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

// ---- file panes

/** The id of the pane of a file: one pane per project and path, so opening the same file again finds it. */
export const filePaneId = (projectId: string, path: string): PaneId => `file:${projectId}:${path}`;

/** The name a file pane's tab shows: the last segment of the path. */
export const fileTabTitle = (path: string): string => path.split(/[\\/]/).filter((part) => part !== "").pop() ?? path;

/** Open the file as a tab of the focused group and focus it; when its pane exists it is only focused (never a second tab). */
export function openFilePane(doc: LayoutDoc, projectId: string, path: string, sessionId?: string): LayoutDoc {
  return openPane(doc, filePaneId(projectId, path), { kind: PaneKind.File, projectId, path, ...(sessionId === undefined ? {} : { sessionId }), title: fileTabTitle(path) });
}

/** One historical diff tab per session, turn and path. Repeated review focuses the existing tab. */
export function openTurnDiffPane(doc: LayoutDoc, sessionId: string, turnId: string, path: string): LayoutDoc {
  return openPane(doc, `diff:${sessionId}:${turnId}:${path}`, { kind: PaneKind.File, sessionId, turnId, path, title: `${fileTabTitle(path)} (diff)` });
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
