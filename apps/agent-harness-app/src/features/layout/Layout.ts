import { Axis, Direction, LAYOUT_VERSION, LayoutScopeKind, MAX_CHAT_PANES, MAX_CLOSED_TABS, PaneKind, isPaneKind } from "./Constants";
import { isProjectTasksPane } from "./ProjectTasksIdentity";
import { isFilePosition, type FilePosition } from "../files/FilePosition";


export type PaneId = string;
export const GitDiffScopes = ["staged", "unstaged", "all"] as const;
export type GitDiffScope = (typeof GitDiffScopes)[number];
const isGitDiffScope = (value: unknown): value is GitDiffScope => GitDiffScopes.some((one) => one === value);
export type LayoutScope = { readonly kind: LayoutScopeKind; readonly id: string; readonly sessionId?: string };

export type PaneRef = {
  readonly kind: PaneKind;
  readonly title?: string;
  readonly sessionId?: string;
  readonly draftSessionType?: string | undefined;
  readonly terminalId?: string;
  readonly turnId?: string;
  readonly cwd?: string;
  readonly projectId?: string;
  readonly path?: string;
  readonly fileTurnId?: string;
  readonly filePosition?: FilePosition | undefined;
  readonly url?: string;
  readonly profile?: string;
  readonly pluginEntry?: string;
  readonly pinned?: boolean;
  readonly color?: string;
  /** A working-tree diff pane (`PaneKind.File` with a `gitDiffScope`): the repo folder, the scope and the task folder of a project target. */
  readonly gitRepo?: string;
  readonly gitDiffScope?: GitDiffScope;
  readonly workspace?: string;
};

export type DockGroup = { readonly type: "group"; readonly id: string; readonly tabs: readonly PaneId[]; readonly active: PaneId | null };
export type DockSplit = { readonly type: "split"; readonly direction: Axis; readonly sizes: readonly number[]; readonly children: readonly DockTree[] };
export type DockTree = DockSplit | DockGroup;

export type ClosedTab = { readonly id: PaneId; readonly ref: PaneRef; readonly groupId: string; readonly index: number };

export const ProjectSetupPhase = { Prepared: "prepared", Installed: "installed" } as const;
export type ProjectSetup =
  | { readonly phase: typeof ProjectSetupPhase.Prepared; readonly sessionId: string; readonly title: string }
  | { readonly phase?: typeof ProjectSetupPhase.Installed; readonly sessionId: string };

export type LayoutDoc = {
  readonly v: typeof LAYOUT_VERSION;
  readonly scope: LayoutScope;
  readonly dock: DockTree;
  readonly panes: Readonly<Record<PaneId, PaneRef>>;
  readonly active: PaneId | null;
  readonly closedTabs?: readonly ClosedTab[];
  readonly projectSetup?: ProjectSetup;
};

const emptyGroup = (id: string): DockGroup => ({ type: "group", id, tabs: [], active: null });

export const defaultLayout = (scope: LayoutScope): LayoutDoc => ({ v: LAYOUT_VERSION, scope, dock: emptyGroup("g1"), panes: {}, active: null });


export const groupsOf = (tree: DockTree): DockGroup[] => (tree.type === "group" ? [tree] : tree.children.flatMap(groupsOf));

export function topRightGroup(tree: DockTree): DockGroup | undefined {
  if (tree.type === "group") {
    return tree;
  }
  const next = tree.direction === Axis.Row ? tree.children[tree.children.length - 1] : tree.children[0];
  return next === undefined ? undefined : topRightGroup(next);
}

export const groupOfPane = (doc: LayoutDoc, id: PaneId): DockGroup | undefined => groupsOf(doc.dock).find((group) => group.tabs.includes(id));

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

const textFields = ["title", "sessionId", "draftSessionType", "turnId", "terminalId", "cwd", "projectId", "path", "url", "profile", "pluginEntry", "gitRepo", "workspace", "fileTurnId"] as const;
function validPane(pane: unknown): pane is PaneRef {
  return isRecord(pane) && isPaneKind(pane.kind) && textFields.every((field) => pane[field] === undefined || typeof pane[field] === "string") && (pane.color === undefined || typeof pane.color === "string") && (pane.pinned === undefined || typeof pane.pinned === "boolean") && (pane.filePosition === undefined || isFilePosition(pane.filePosition)) && (pane.gitDiffScope === undefined || isGitDiffScope(pane.gitDiffScope));
}

function validClosedTab(value: unknown): value is ClosedTab {
  return isRecord(value) && typeof value.id === "string" && typeof value.groupId === "string" && Number.isSafeInteger(value.index) && (value.index as number) >= 0 && validPane(value.ref);
}

export function parseLayout(raw: unknown, scope: LayoutScope, sessionExists?: (sessionId: string) => boolean): LayoutDoc {
  try {
    if (!isRecord(raw) || raw.v !== LAYOUT_VERSION || !validTree(raw.dock) || !isRecord(raw.panes) || !Object.values(raw.panes).every(validPane)) {
      return defaultLayout(scope);
    }
    const active = typeof raw.active === "string" ? raw.active : null;
    let projectSetup: ProjectSetup | undefined;
    if (scope.kind === LayoutScopeKind.Project && scope.sessionId === undefined && isRecord(raw.projectSetup) && typeof raw.projectSetup.sessionId === "string" && raw.projectSetup.sessionId.length > 0) {
      const { phase, sessionId, title } = raw.projectSetup;
      projectSetup = phase === ProjectSetupPhase.Prepared && typeof title === "string" ? { phase, sessionId, title } : { sessionId };
    }
    const closedTabs = Array.isArray(raw.closedTabs) ? raw.closedTabs.filter(validClosedTab).filter(({ ref }) => ref.sessionId === undefined || sessionExists?.(ref.sessionId) !== false).slice(-MAX_CLOSED_TABS) : undefined;
    return normalize({ v: LAYOUT_VERSION, scope, dock: raw.dock as DockTree, panes: raw.panes as Record<PaneId, PaneRef>, active, ...(closedTabs === undefined ? {} : { closedTabs }), ...(projectSetup === undefined ? {} : { projectSetup }) }, sessionExists);
  } catch {
    return defaultLayout(scope);
  }
}


export const mapGroup = (tree: DockTree, id: string, change: (group: DockGroup) => DockTree): DockTree =>
  tree.type === "group" ? (tree.id === id ? change(tree) : tree) : { ...tree, children: tree.children.map((child) => mapGroup(child, id, change)) };

export function focusPane(doc: LayoutDoc, id: PaneId): LayoutDoc {
  const group = groupOfPane(doc, id);
  if (doc.active === id && group?.active === id) return doc;
  return group === undefined ? doc : { ...doc, dock: mapGroup(doc.dock, group.id, (one) => ({ ...one, active: id })), active: id };
}

const mapGroups = (tree: DockTree, change: (group: DockGroup) => DockGroup): DockTree => (tree.type === "group" ? change(tree) : { ...tree, children: tree.children.map((child) => mapGroups(child, change)) });

export function mergeLibraryLayout(current: LayoutDoc, rendered: LayoutDoc, snapshot: LayoutDoc): LayoutDoc {
  if (current === rendered) return snapshot;
  const same = Object.keys(current.panes).length === Object.keys(snapshot.panes).length && Object.keys(current.panes).every((id) => snapshot.panes[id] !== undefined);
  if (!same) return current;
  const shown = new Map(groupsOf(current.dock).map((group) => [group.id, group.active]));
  const dock = mapGroups(snapshot.dock, (group) => { const wanted = shown.get(group.id); return wanted !== undefined && wanted !== null && group.tabs.includes(wanted) ? { ...group, active: wanted } : group; });
  const active = current.active !== null && groupOfPane({ ...snapshot, dock }, current.active) !== undefined ? current.active : snapshot.active;
  return normalize({ ...snapshot, panes: current.panes, closedTabs: current.closedTabs, dock, active });
}

export function openPane(doc: LayoutDoc, id: PaneId, ref: PaneRef): LayoutDoc {
  if (doc.panes[id] !== undefined) {
    return focusPane(doc, id);
  }
  const target = activeGroup(doc);
  return normalize({ ...doc, panes: { ...doc.panes, [id]: ref }, dock: mapGroup(doc.dock, target.id, (group) => ({ ...group, tabs: [...group.tabs, id], active: id })), active: id });
}

export function closePane(doc: LayoutDoc, id: PaneId): LayoutDoc {
  if (isProjectTasksPane(doc, id)) return doc;
  const closed = removePane(doc, id);
  return doc.panes[id]?.kind === PaneKind.Chat ? dropOrphanTasks(closed) : closed;
}

export function closeTab(doc: LayoutDoc, id: PaneId): LayoutDoc {
  const ref = doc.panes[id];
  const group = groupOfPane(doc, id);
  if (ref === undefined || group === undefined || ref.pinned === true) return doc;
  const next = closePane(doc, id);
  if (next === doc) return doc;
  return { ...next, closedTabs: [...(doc.closedTabs ?? []), { id, ref, groupId: group.id, index: group.tabs.indexOf(id) }].slice(-MAX_CLOSED_TABS) };
}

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

export function focusDirection(doc: LayoutDoc, direction: Direction): LayoutDoc {
  const axis = direction === Direction.Left || direction === Direction.Right ? Axis.Row : Axis.Column;
  const found = neighbour(doc.dock, activeGroup(doc).id, axis, direction === Direction.Right || direction === Direction.Down);
  return found.target?.active == null ? doc : focusPane(doc, found.target.active);
}

export const toggleMaximize = (maximized: PaneId | null, id: PaneId | null): PaneId | null => (id === null || maximized === id ? null : id);


const chatPanesInOrder = (doc: LayoutDoc): PaneId[] => groupsOf(doc.dock).flatMap((group) => group.tabs).filter((id) => doc.panes[id]?.kind === PaneKind.Chat);

export const sessionOfFocusedPane = (doc: LayoutDoc): string | null => (doc.active === null ? null : (doc.panes[doc.active]?.sessionId ?? null));

export function sessionPaneOf(doc: LayoutDoc, sessionId: string): PaneId | undefined {
  const matches = chatPanesInOrder(doc).filter((id) => doc.panes[id]?.sessionId === sessionId);
  return matches.find((id) => id === doc.active) ?? matches.find((id) => groupOfPane(doc, id)?.active === id) ?? matches[0];
}

export const SessionActivation = { Focused: "focused", Opened: "opened", AlreadyActive: "already-active" } as const;
export type SessionActivation = (typeof SessionActivation)[keyof typeof SessionActivation];

export function activateSession(doc: LayoutDoc, sessionId: string, title?: string): { readonly doc: LayoutDoc; readonly outcome: SessionActivation } {
  const existing = sessionPaneOf(doc, sessionId);
  const next = openSessionPane(doc, sessionId, { mode: "open-or-activate", ...(title === undefined ? {} : { title }) });
  const outcome = existing === undefined ? SessionActivation.Opened : doc.active === existing && groupOfPane(doc, existing)?.active === existing ? SessionActivation.AlreadyActive : SessionActivation.Focused;
  return { doc: next, outcome };
}

export function newChatPaneId(doc: LayoutDoc, sessionId: string): PaneId {
  let id = `chat:${sessionId}`;
  for (let n = 2; doc.panes[id] !== undefined; n += 1) {
    id = `chat:${sessionId}:${n}`;
  }
  return id;
}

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


export function dropOrphanTasks(doc: LayoutDoc): LayoutDoc {
  return Object.entries(doc.panes).filter(([, ref]) => ref.kind === PaneKind.Tasks && ref.sessionId !== undefined).reduce((next, [id]) => removePane(next, id), doc);
}
const chatPaneOf = sessionPaneOf;

export const openNewChatPane = (doc: LayoutDoc, sessionId: string): LayoutDoc => openSessionPane(doc, sessionId, { mode: "open-or-activate" });


export const DRAFT_PANE_TITLE = "New session";

export const isDraftPane = (ref: PaneRef | undefined): boolean => ref?.kind === PaneKind.Chat && ref.sessionId === undefined;

export function draftPaneOf(doc: LayoutDoc): PaneId | undefined {
  const drafts = chatPanesInOrder(doc).filter((id) => isDraftPane(doc.panes[id]));
  return drafts.find((id) => id === doc.active) ?? drafts[0];
}

function newDraftPaneId(doc: LayoutDoc): PaneId {
  let id = "chat:new";
  for (let n = 2; doc.panes[id] !== undefined; n += 1) {
    id = `chat:new:${n}`;
  }
  return id;
}

export function openDraftPane(doc: LayoutDoc, sessionType?: string): LayoutDoc {
  const existing = draftPaneOf(doc);
  if (existing !== undefined) {
    const updated = doc.panes[existing]?.draftSessionType === sessionType ? doc : updatePaneRef(doc, existing, { draftSessionType: sessionType });
    return focusPane(updated, existing);
  }
  return openPane(doc, newDraftPaneId(doc), {
    kind: PaneKind.Chat, title: DRAFT_PANE_TITLE, ...(sessionType === undefined ? {} : { draftSessionType: sessionType }),
  });
}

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

export function chatPanesToSuspend(doc: LayoutDoc, hiddenIds: ReadonlySet<PaneId> | readonly PaneId[]): PaneId[] {
  const hidden = new Set(hiddenIds);
  const chats = chatPanesInOrder(doc);
  const over = chats.length - MAX_CHAT_PANES;
  const candidates = chats.filter((id) => id !== doc.active);
  return over <= 0 ? [] : [...candidates.filter((id) => hidden.has(id)), ...candidates.filter((id) => !hidden.has(id))].slice(0, over);
}


export function newBrowserPaneId(doc: LayoutDoc): PaneId {
  let n = 1;
  while (doc.panes[`browser:${n}`] !== undefined) {
    n += 1;
  }
  return `browser:${n}`;
}


export function newChangesPaneId(doc: LayoutDoc): PaneId {
  let n = 1;
  while (doc.panes[`changes:${n}`] !== undefined) {
    n += 1;
  }
  return `changes:${n}`;
}

export function openChangesPane(doc: LayoutDoc, sessionId?: string): LayoutDoc {
  const existing = Object.keys(doc.panes).find((id) => doc.panes[id]?.kind === PaneKind.Changes);
  const session = sessionId === undefined ? {} : { sessionId };
  if (existing !== undefined) {
    return focusPane(updatePaneRef(doc, existing, session), existing);
  }
  return splitActive(doc, Axis.Row, newChangesPaneId(doc), { kind: PaneKind.Changes, title: "Changes", ...session });
}

export function setPaneUrl(doc: LayoutDoc, id: PaneId, url: string): LayoutDoc {
  const ref = doc.panes[id];
  return ref === undefined || ref.url === url ? doc : { ...doc, panes: { ...doc.panes, [id]: { ...ref, url } } };
}


export const filePaneId = (projectId: string, path: string): PaneId => `file:${projectId}:${path}`;

export const fileTabTitle = (path: string): string => path.split(/[\\/]/).filter((part) => part !== "").pop() ?? path;

export function openFilePane(doc: LayoutDoc, projectId: string, path: string, sessionId?: string): LayoutDoc {
  return openPane(doc, filePaneId(projectId, path), { kind: PaneKind.File, projectId, path, ...(sessionId === undefined ? {} : { sessionId }), title: fileTabTitle(path) });
}

export function openTranscriptFilePane(doc: LayoutDoc, sessionId: string, turnId: string, path: string, position?: FilePosition): LayoutDoc {
  const id = `transcript-file:${JSON.stringify([sessionId, turnId, path])}`;
  const ref = { kind: PaneKind.File, sessionId, fileTurnId: turnId, path, title: fileTabTitle(path), filePosition: position === undefined ? undefined : { ...position } };
  return doc.panes[id] === undefined ? openPane(doc, id, ref) : focusPane(updatePaneRef(doc, id, ref), id);
}

export function openTurnDiffPane(doc: LayoutDoc, sessionId: string, turnId: string, path: string): LayoutDoc {
  return openPane(doc, `diff:${sessionId}:${turnId}:${path}`, { kind: PaneKind.File, sessionId, turnId, path, title: `${fileTabTitle(path)} (diff)` });
}

export type GitDiffTarget = { readonly sessionId: string } | { readonly projectId: string; readonly workspace?: string | undefined };
export const gitDiffTargetKey = (target: GitDiffTarget): string => ("sessionId" in target ? `s:${target.sessionId}` : `p:${target.projectId}:${target.workspace ?? ""}`);
export const gitDiffPaneId = (target: GitDiffTarget, repo: string, diffScope: GitDiffScope, path?: string): PaneId => `git-diff:${gitDiffTargetKey(target)}:${repo}:${diffScope}:${path ?? "all"}`;

/** Open (or focus) the read-only working-tree diff of one file, or of all changes when `path` is omitted. */
export function openGitDiff(doc: LayoutDoc, scope: GitDiffScope, options: { readonly target: GitDiffTarget; readonly repo: string; readonly path?: string | undefined }): LayoutDoc {
  const { target, repo, path } = options;
  const title = path === undefined ? `All changes (${scope})` : `${fileTabTitle(path)} (${scope})`;
  const ref: PaneRef = {
    kind: PaneKind.File, gitRepo: repo, gitDiffScope: scope, title,
    ...("sessionId" in target ? { sessionId: target.sessionId } : { projectId: target.projectId, ...(target.workspace === undefined ? {} : { workspace: target.workspace }) }),
    ...(path === undefined ? {} : { path }),
  };
  return openPane(doc, gitDiffPaneId(target, repo, scope, path), ref);
}

export const pluginPaneId = (entryId: string): PaneId => `plugin:${entryId}`;

export function openPluginPane(doc: LayoutDoc, entryId: string, title?: string): LayoutDoc {
  return splitActive(doc, Axis.Row, pluginPaneId(entryId), { kind: PaneKind.Plugin, pluginEntry: entryId, ...(title === undefined ? {} : { title }) });
}


export const terminalPaneId = (terminalId: string): PaneId => `terminal:${terminalId}`;

export function updatePaneRef(doc: LayoutDoc, id: PaneId, patch: Partial<PaneRef>): LayoutDoc {
  const ref = doc.panes[id];
  return ref === undefined ? doc : { ...doc, panes: { ...doc.panes, [id]: { ...ref, ...patch } } };
}

export function openTerminalPane(doc: LayoutDoc, terminalId: string, fields: { readonly cwd: string; readonly title: string }): LayoutDoc {
  return splitActive(doc, Axis.Row, terminalPaneId(terminalId), { kind: PaneKind.Terminal, terminalId, cwd: fields.cwd, title: fields.title });
}
