// The state machine of the project file explorer (right sidebar, Files tab): one pure reducer, no I/O. The component dispatches events and runs the
// reads the state asks for (every folder in `Loading` is read once); a result comes back as an event stamped with the root and the generation it was
// asked under, so an answer for an old root or from before a refresh is dropped.
//
// Folder load status (per path):   Idle --Expand--> Loading --ChildrenLoaded--> Loaded
//                                                    Loading --ChildrenFailed--> Failed --Expand (retry)--> Loading
//                                  Loaded --Refresh--> Loading (the old entries stay shown) ; SelectRoot / Refresh drop what is not open.
//
// | Event          | Effect                                                                                                   |
// | SelectRoot     | another root: everything resets and the root folder starts loading; the same root: no change             |
// | Expand         | the path opens; an Idle or Failed folder starts loading (so a retry is an Expand)                         |
// | Collapse       | the path closes; its loaded children are kept                                                            |
// | CollapseAll    | every path closes (the root stays)                                                                       |
// | ChildrenLoaded | the entries are stored, unless the root or the generation is stale                                       |
// | ChildrenFailed | the folder is Failed with the message, unless stale                                                      |
// | Refresh        | a new generation: the root and the open folders load again, the others are forgotten                     |
// | Filter / Select / ToggleHidden | the text, the selected row, and whether dot entries show                                         |

export type FileEntryKind = "dir" | "file" | "link";
export type FileEntry = { readonly name: string; readonly path: string; readonly kind: FileEntryKind };

export const FolderStatus = { Idle: "idle", Loading: "loading", Loaded: "loaded", Failed: "failed" } as const;

export type FolderState =
  | { readonly status: typeof FolderStatus.Idle }
  /** `stale`: the entries of the generation before a refresh, shown until the new answer comes. */
  | { readonly status: typeof FolderStatus.Loading; readonly stale?: readonly FileEntry[] }
  | { readonly status: typeof FolderStatus.Loaded; readonly entries: readonly FileEntry[]; readonly truncated: boolean }
  | { readonly status: typeof FolderStatus.Failed; readonly message: string };

export type FileTreeState = {
  readonly root: string | null;
  readonly generation: number;
  readonly expanded: readonly string[];
  readonly folders: Readonly<Record<string, FolderState>>;
  readonly filter: string;
  readonly selected: string | null;
  readonly showHidden: boolean;
};

export const FileTreeEventKind = {
  SelectRoot: "select_root",
  Expand: "expand",
  Collapse: "collapse",
  CollapseAll: "collapse_all",
  ChildrenLoaded: "children_loaded",
  ChildrenFailed: "children_failed",
  Refresh: "refresh",
  Filter: "filter",
  Select: "select",
  ToggleHidden: "toggle_hidden",
} as const;

type Stamp = { readonly root: string; readonly generation: number; readonly path: string };

export type FileTreeEvent =
  | { readonly type: typeof FileTreeEventKind.SelectRoot; readonly root: string }
  | { readonly type: typeof FileTreeEventKind.Expand; readonly path: string }
  | { readonly type: typeof FileTreeEventKind.Collapse; readonly path: string }
  | { readonly type: typeof FileTreeEventKind.CollapseAll }
  | ({ readonly type: typeof FileTreeEventKind.ChildrenLoaded; readonly entries: readonly FileEntry[]; readonly truncated: boolean } & Stamp)
  | ({ readonly type: typeof FileTreeEventKind.ChildrenFailed; readonly message: string } & Stamp)
  | { readonly type: typeof FileTreeEventKind.Refresh }
  | { readonly type: typeof FileTreeEventKind.Filter; readonly text: string }
  | { readonly type: typeof FileTreeEventKind.Select; readonly path: string | null }
  | { readonly type: typeof FileTreeEventKind.ToggleHidden };

export const initialFileTree: FileTreeState = { root: null, generation: 0, expanded: [], folders: {}, filter: "", selected: null, showHidden: false };

const LOADING: FolderState = { status: FolderStatus.Loading };

export function folderOf(state: FileTreeState, path: string): FolderState {
  return state.folders[path] ?? { status: FolderStatus.Idle };
}

const startLoad = (state: FileTreeState, path: string): FileTreeState => {
  const current = folderOf(state, path);
  return current.status === FolderStatus.Idle || current.status === FolderStatus.Failed ? { ...state, folders: { ...state.folders, [path]: LOADING } } : state;
};

export function fileTreeReducer(state: FileTreeState, event: FileTreeEvent): FileTreeState {
  switch (event.type) {
    case FileTreeEventKind.SelectRoot:
      return event.root === state.root ? state : { ...initialFileTree, root: event.root, generation: state.generation + 1, showHidden: state.showHidden, folders: { [event.root]: LOADING } };
    case FileTreeEventKind.Expand: {
      const opened = state.expanded.includes(event.path) ? state : { ...state, expanded: [...state.expanded, event.path] };
      return startLoad(opened, event.path);
    }
    case FileTreeEventKind.Collapse:
      return { ...state, expanded: state.expanded.filter((path) => path !== event.path) };
    case FileTreeEventKind.CollapseAll:
      return state.expanded.length === 0 ? state : { ...state, expanded: [] };
    case FileTreeEventKind.ChildrenLoaded:
    case FileTreeEventKind.ChildrenFailed: {
      if (event.root !== state.root || event.generation !== state.generation) {
        return state;
      }
      const next: FolderState =
        event.type === FileTreeEventKind.ChildrenLoaded ? { status: FolderStatus.Loaded, entries: event.entries, truncated: event.truncated } : { status: FolderStatus.Failed, message: event.message };
      return { ...state, folders: { ...state.folders, [event.path]: next } };
    }
    case FileTreeEventKind.Refresh: {
      if (state.root === null) {
        return state;
      }
      const open = new Set([state.root, ...state.expanded]);
      const folders: Record<string, FolderState> = {};
      for (const path of open) {
        const current = folderOf(state, path);
        folders[path] = current.status === FolderStatus.Loaded ? { status: FolderStatus.Loading, stale: current.entries } : LOADING;
      }
      return { ...state, generation: state.generation + 1, folders };
    }
    case FileTreeEventKind.Filter:
      return event.text === state.filter ? state : { ...state, filter: event.text };
    case FileTreeEventKind.Select:
      return event.path === state.selected ? state : { ...state, selected: event.path };
    case FileTreeEventKind.ToggleHidden:
      return { ...state, showHidden: !state.showHidden };
  }
}

/** The folders that must be read now: every one in `Loading`. */
export const pendingFolders = (state: FileTreeState): string[] => Object.entries(state.folders).filter(([, folder]) => folder.status === FolderStatus.Loading).map(([path]) => path);

// ---- rows -------------------------------------------------------------------------------------------------------------------------------------

export const RowKind = { Folder: "folder", File: "file", Status: "status" } as const;

export type TreeRow =
  | { readonly kind: typeof RowKind.Folder; readonly path: string; readonly name: string; readonly depth: number; readonly parent: string | null; readonly open: boolean; readonly hidden: boolean }
  | { readonly kind: typeof RowKind.File; readonly path: string; readonly name: string; readonly depth: number; readonly parent: string | null; readonly hidden: boolean; readonly link: boolean }
  | { readonly kind: typeof RowKind.Status; readonly path: string; readonly depth: number; readonly parent: string | null; readonly status: "loading" | "failed" | "empty" | "truncated"; readonly message?: string };

export const isHidden = (name: string): boolean => name.startsWith(".");

const matches = (name: string, filter: string): boolean => name.toLowerCase().includes(filter.toLowerCase());

/** The rows of the tree as shown: expanded folders open, dot entries only when asked, and with a filter every loaded name that matches plus the folders above it. */
export function visibleRows(state: FileTreeState): TreeRow[] {
  const rows: TreeRow[] = [];
  if (state.root === null) {
    return rows;
  }
  const filter = state.filter.trim();
  const expanded = new Set(state.expanded);

  // does a loaded folder hold a name that matches, at any depth
  const holdsMatch = (path: string): boolean => {
    const folder = folderOf(state, path);
    const entries = folder.status === FolderStatus.Loaded ? folder.entries : folder.status === FolderStatus.Loading ? (folder.stale ?? []) : [];
    return entries.some((entry) => (state.showHidden || !isHidden(entry.name)) && (matches(entry.name, filter) || (entry.kind === "dir" && holdsMatch(entry.path))));
  };

  const walk = (path: string, depth: number, parent: string | null): void => {
    const folder = folderOf(state, path);
    if (folder.status === FolderStatus.Failed) {
      rows.push({ kind: RowKind.Status, path, depth, parent, status: "failed", message: folder.message });
      return;
    }
    const entries = folder.status === FolderStatus.Loaded ? folder.entries : folder.status === FolderStatus.Loading ? folder.stale : undefined;
    if (entries === undefined) {
      rows.push({ kind: RowKind.Status, path, depth, parent, status: "loading" });
      return;
    }
    const shown = entries.filter((entry) => state.showHidden || !isHidden(entry.name));
    let count = 0;
    for (const entry of shown) {
      const isDir = entry.kind === "dir";
      if (filter !== "" && !matches(entry.name, filter) && !(isDir && holdsMatch(entry.path))) {
        continue;
      }
      count += 1;
      const hidden = isHidden(entry.name);
      if (isDir) {
        const open = filter !== "" ? holdsMatch(entry.path) || expanded.has(entry.path) : expanded.has(entry.path);
        rows.push({ kind: RowKind.Folder, path: entry.path, name: entry.name, depth, parent, open, hidden });
        if (open) {
          walk(entry.path, depth + 1, entry.path);
        }
      } else {
        rows.push({ kind: RowKind.File, path: entry.path, name: entry.name, depth, parent, hidden, link: entry.kind === "link" });
      }
    }
    if (folder.status === FolderStatus.Loaded && folder.truncated) {
      rows.push({ kind: RowKind.Status, path, depth, parent, status: "truncated" });
    } else if (count === 0 && folder.status === FolderStatus.Loaded && filter === "") {
      rows.push({ kind: RowKind.Status, path, depth, parent, status: "empty" });
    }
  };
  walk(state.root, 0, null);
  return rows;
}

// ---- keyboard ---------------------------------------------------------------------------------------------------------------------------------

export const TreeKey = { Up: "ArrowUp", Down: "ArrowDown", Left: "ArrowLeft", Right: "ArrowRight", Home: "Home", End: "End", Enter: "Enter" } as const;

/** What a key does at the selected row: move the selection, or emit a tree event. Only the rows that are items (folders and files) take part. */
export function keyAction(rows: readonly TreeRow[], selected: string | null, key: string): FileTreeEvent | null {
  const items = rows.filter((row): row is Exclude<TreeRow, { kind: typeof RowKind.Status }> => row.kind !== RowKind.Status);
  if (items.length === 0) {
    return null;
  }
  const at = items.findIndex((row) => row.path === selected);
  const current = at < 0 ? null : items[at]!;
  const select = (index: number): FileTreeEvent => ({ type: FileTreeEventKind.Select, path: items[Math.min(Math.max(index, 0), items.length - 1)]!.path });
  switch (key) {
    case TreeKey.Down:
      return select(at < 0 ? 0 : at + 1);
    case TreeKey.Up:
      return select(at < 0 ? 0 : at - 1);
    case TreeKey.Home:
      return select(0);
    case TreeKey.End:
      return select(items.length - 1);
    case TreeKey.Right:
      if (current?.kind !== RowKind.Folder) {
        return null;
      }
      return current.open ? (items[at + 1]?.parent === current.path ? select(at + 1) : null) : { type: FileTreeEventKind.Expand, path: current.path };
    case TreeKey.Left:
      if (current === null) {
        return null;
      }
      if (current.kind === RowKind.Folder && current.open) {
        return { type: FileTreeEventKind.Collapse, path: current.path };
      }
      return current.parent === null || !items.some((row) => row.path === current.parent) ? null : { type: FileTreeEventKind.Select, path: current.parent };
    case TreeKey.Enter:
      if (current?.kind !== RowKind.Folder) {
        return null;
      }
      return current.open ? { type: FileTreeEventKind.Collapse, path: current.path } : { type: FileTreeEventKind.Expand, path: current.path };
    default:
      return null;
  }
}
