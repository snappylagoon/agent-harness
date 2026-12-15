import { describe, expect, test } from "bun:test";

import { FileTreeEventKind as E, FolderStatus, RowKind, fileTreeReducer, folderOf, initialFileTree, keyAction, pendingFolders, visibleRows } from "@agent-harness/app/features/files/FileTreeState";
import type { FileEntry, FileTreeEvent, FileTreeState } from "@agent-harness/app/features/files/FileTreeState";

const dir = (path: string): FileEntry => ({ name: path.split("/").pop()!, path, kind: "dir" });
const file = (path: string): FileEntry => ({ name: path.split("/").pop()!, path, kind: "file" });
const loaded = (entries: FileEntry[], truncated = false) => ({ status: FolderStatus.Loaded, entries, truncated }) as const;
const stamp = (state: FileTreeState, path: string) => ({ root: state.root!, generation: state.generation, path });
const run = (events: FileTreeEvent[], from: FileTreeState = initialFileTree): FileTreeState => events.reduce(fileTreeReducer, from);

const ROOT = "/a";
const base = run([{ type: E.SelectRoot, root: ROOT }]);
const withRoot = run([{ type: E.ChildrenLoaded, ...stamp(base, ROOT), entries: [dir("/a/src"), dir("/a/.tmp"), file("/a/.env"), file("/a/b.md")], truncated: false }], base);
const open = run([{ type: E.Expand, path: "/a/src" }, { type: E.ChildrenLoaded, ...stamp(withRoot, "/a/src"), entries: [file("/a/src/x.ts")], truncated: false }], withRoot);

describe("the file tree reducer", () => {
  test.each<[string, FileTreeState, FileTreeEvent, (next: FileTreeState) => unknown, unknown]>([
    ["SelectRoot starts the root loading", initialFileTree, { type: E.SelectRoot, root: ROOT }, (s) => [s.root, folderOf(s, ROOT).status, s.generation], [ROOT, "loading", 1]],
    ["SelectRoot to the same root changes nothing", base, { type: E.SelectRoot, root: ROOT }, (s) => s === base, true],
    ["SelectRoot to another root resets the open folders", open, { type: E.SelectRoot, root: "/b" }, (s) => [s.root, s.expanded, Object.keys(s.folders)], ["/b", [], ["/b"]]],
    ["Expand opens an idle folder and starts loading it", withRoot, { type: E.Expand, path: "/a/src" }, (s) => [s.expanded, folderOf(s, "/a/src").status], [["/a/src"], "loading"]],
    ["Expand of a loaded folder keeps its entries", open, { type: E.Expand, path: "/a/src" }, (s) => folderOf(s, "/a/src").status, "loaded"],
    ["Expand of a failed folder is the retry", run([{ type: E.Expand, path: "/a/src" }, { type: E.ChildrenFailed, ...stamp(withRoot, "/a/src"), message: "no" }], withRoot), { type: E.Expand, path: "/a/src" }, (s) => folderOf(s, "/a/src").status, "loading"],
    ["Collapse closes and keeps the children", open, { type: E.Collapse, path: "/a/src" }, (s) => [s.expanded, folderOf(s, "/a/src").status], [[], "loaded"]],
    ["CollapseAll closes every folder", open, { type: E.CollapseAll }, (s) => s.expanded, []],
    ["ChildrenFailed stores the message", base, { type: E.ChildrenFailed, ...stamp(base, ROOT), message: "denied" }, (s) => folderOf(s, ROOT), { status: "failed", message: "denied" }],
    ["ChildrenLoaded for an old root is ignored", base, { type: E.ChildrenLoaded, root: "/old", generation: base.generation, path: ROOT, entries: [], truncated: false }, (s) => s === base, true],
    ["ChildrenLoaded from before a refresh is ignored", run([{ type: E.Refresh }], withRoot), { type: E.ChildrenLoaded, ...stamp(withRoot, ROOT), entries: [], truncated: false }, (s) => folderOf(s, ROOT).status, "loading"],
    ["Refresh loads the root and the open folders again, keeping what was shown", open, { type: E.Refresh }, (s) => [s.generation, pendingFolders(s).sort(), (folderOf(s, "/a/src") as { stale?: unknown[] }).stale?.length], [open.generation + 1, ["/a", "/a/src"], 1]],
    ["Filter sets the text", base, { type: E.Filter, text: "x" }, (s) => s.filter, "x"],
    ["Select sets the path", base, { type: E.Select, path: "/a/b.md" }, (s) => s.selected, "/a/b.md"],
    ["ToggleHidden flips", base, { type: E.ToggleHidden }, (s) => s.showHidden, true],
  ])("%s", (_name, from, event, read, expected) => {
    expect(read(fileTreeReducer(from, event))).toEqual(expected);
  });

  test("Refresh with no root does nothing", () => {
    expect(fileTreeReducer(initialFileTree, { type: E.Refresh })).toBe(initialFileTree);
  });
});

describe("the rows of the tree", () => {
  const names = (state: FileTreeState): string[] => visibleRows(state).map((row) => (row.kind === RowKind.Status ? `(${row.status})` : row.name));

  test.each<[string, FileTreeState, string[]]>([
    ["a loading root", base, ["(loading)"]],
    ["dot entries are hidden by default, folders first", withRoot, ["src", "b.md"]],
    ["dot entries show when asked", run([{ type: E.ToggleHidden }], withRoot), ["src", ".tmp", ".env", "b.md"]],
    ["an open folder lists its children under it", open, ["src", "x.ts", "b.md"]],
    ["a filter keeps the matches and the folders above them", run([{ type: E.Filter, text: "x.t" }], open), ["src", "x.ts"]],
    ["a failed folder is one retry row", run([{ type: E.ChildrenFailed, ...stamp(base, ROOT), message: "no" }], base), ["(failed)"]],
    ["an empty folder says so", run([{ type: E.ChildrenLoaded, ...stamp(base, ROOT), entries: [], truncated: false }], base), ["(empty)"]],
    ["a truncated folder says so", run([{ type: E.ChildrenLoaded, ...stamp(base, ROOT), entries: [file("/a/q")], truncated: true }], base), ["q", "(truncated)"]],
  ])("%s", (_name, state, expected) => {
    expect(names(state)).toEqual(expected);
  });

  test("the rows carry depth and parent", () => {
    const rows = visibleRows(open);
    expect(rows.map((row) => [row.depth, row.parent])).toEqual([[0, null], [1, "/a/src"], [0, null]]);
  });
});

describe("the keys of the tree", () => {
  const rows = visibleRows(open); // src (open), x.ts, b.md
  test.each<[string, string | null, string, FileTreeEvent | null]>([
    ["Down with nothing selected picks the first", null, "ArrowDown", { type: E.Select, path: "/a/src" }],
    ["Down moves", "/a/src", "ArrowDown", { type: E.Select, path: "/a/src/x.ts" }],
    ["Down stops at the last", "/a/b.md", "ArrowDown", { type: E.Select, path: "/a/b.md" }],
    ["Up moves", "/a/b.md", "ArrowUp", { type: E.Select, path: "/a/src/x.ts" }],
    ["Home", "/a/b.md", "Home", { type: E.Select, path: "/a/src" }],
    ["End", "/a/src", "End", { type: E.Select, path: "/a/b.md" }],
    ["Right on an open folder enters it", "/a/src", "ArrowRight", { type: E.Select, path: "/a/src/x.ts" }],
    ["Right on a file does nothing", "/a/b.md", "ArrowRight", null],
    ["Left on an open folder collapses it", "/a/src", "ArrowLeft", { type: E.Collapse, path: "/a/src" }],
    ["Left on a child goes to the parent", "/a/src/x.ts", "ArrowLeft", { type: E.Select, path: "/a/src" }],
    ["Enter toggles a folder", "/a/src", "Enter", { type: E.Collapse, path: "/a/src" }],
    ["Enter on a file does nothing", "/a/b.md", "Enter", null],
    ["another key does nothing", "/a/src", "a", null],
  ])("%s", (_name, selected, key, expected) => {
    expect(keyAction(rows, selected, key)).toEqual(expected);
  });

  test("Right on a closed folder expands it", () => {
    expect(keyAction(visibleRows(withRoot), "/a/src", "ArrowRight")).toEqual({ type: E.Expand, path: "/a/src" });
  });
});
