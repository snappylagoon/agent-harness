import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DiffScope,
  FileChange,
  SyncAction,
  WorkingTreeErrorCode,
  WorkingTreeState,
  commitWorkingTree,
  createBranch,
  discardPaths,
  parseNumstatZ,
  parsePorcelainV2,
  readWorkingTreeDiff,
  readWorkingTreeStatus,
  runGit,
  runGitAsync,
  stagePaths,
  syncWorkingTree,
  unstagePaths,
} from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function init(commit: boolean): string {
  const root = mkdtempSync(join(tmpdir(), "wt-"));
  temp.push(root);
  const dir = join(root, "repo");
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  if (commit) {
    writeFileSync(join(dir, "a.txt"), "one\n");
    writeFileSync(join(dir, "old.txt"), "keep\nme\nplease\nnow\n");
    runGit(["add", "."], dir);
    runGit(["commit", "-q", "-m", "first"], dir);
  }
  return dir;
}

const code = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => "ok", (error: { code?: string }) => error.code);

describe("parsers", () => {
  test("porcelain v2: branch, rename, untracked, conflict", () => {
    const text = ["# branch.oid abc", "# branch.head main", "# branch.upstream origin/main", "# branch.ab +2 -1", "1 .M N... 100644 100644 100644 h h a b.txt", "2 R. N... 100644 100644 100644 h h R100 new name.txt", "old.txt", "u UU N... 1 2 3 4 h h h c.txt", "? u.txt", ""].join("\0");
    const parsed = parsePorcelainV2(text);
    expect(parsed.upstream).toEqual({ name: "origin/main", ahead: 2, behind: 1 });
    expect(parsed.entries).toEqual([
      { path: "a b.txt", staged: null, unstaged: FileChange.Modified },
      { path: "new name.txt", oldPath: "old.txt", staged: FileChange.Renamed, unstaged: null },
      { path: "c.txt", staged: FileChange.Conflicted, unstaged: FileChange.Conflicted },
      { path: "u.txt", staged: null, unstaged: FileChange.Untracked },
    ]);
  });

  test("numstat -z: plain, binary, rename", () => {
    const map = parseNumstatZ("3\t1\ta.txt\0-\t-\tb.bin\0" + "2\t0\t\0old\0new\0");
    expect(map.get("a.txt")).toEqual({ added: 3, removed: 1, binary: false });
    expect(map.get("b.bin")?.binary).toBe(true);
    expect(map.get("new")).toEqual({ added: 2, removed: 0, binary: false });
  });
});

describe("readWorkingTreeStatus", () => {
  test("clean repo uses one git call", async () => {
    const dir = init(true);
    const calls: string[][] = [];
    const run: GitRunnerLike = (args, cwd, options) => (calls.push([...args]), runGitAsync(args, cwd, options));
    const status = await readWorkingTreeStatus(dir, { run });
    expect([status.treeState, status.branch, status.files.length, calls.length]).toEqual([WorkingTreeState.Clean, "main", 0, 1]);
  });

  test("dirty repo: staged, unstaged, untracked, binary, rename in at most two git calls", async () => {
    const dir = init(true);
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    runGit(["mv", "old.txt", "moved.txt"], dir);
    writeFileSync(join(dir, "new.txt"), "x\ny\nz");
    writeFileSync(join(dir, "bin.dat"), Buffer.from([0, 1, 2]));
    runGit(["add", "bin.dat"], dir);
    const calls: string[][] = [];
    const run: GitRunnerLike = (args, cwd, options) => (calls.push([...args]), runGitAsync(args, cwd, options));
    const status = await readWorkingTreeStatus(dir, { run });
    const by = Object.fromEntries(status.files.map((file) => [file.path, file]));
    expect(calls.length).toBe(2);
    expect(status.treeState).toBe(WorkingTreeState.Dirty);
    expect(by["a.txt"]).toMatchObject({ stagedStatus: null, unstagedStatus: FileChange.Modified, added: 1, removed: 0 });
    expect(by["moved.txt"]).toMatchObject({ oldPath: "old.txt", stagedStatus: FileChange.Renamed });
    expect(by["new.txt"]).toMatchObject({ unstagedStatus: FileChange.Untracked, added: 3 });
    expect(by["bin.dat"]).toMatchObject({ stagedStatus: FileChange.Added, binary: true });
  });

  test("unborn HEAD counts staged lines", async () => {
    const dir = init(false);
    writeFileSync(join(dir, "f.txt"), "1\n2\n");
    runGit(["add", "f.txt"], dir);
    const status = await readWorkingTreeStatus(dir);
    expect(status.files[0]).toMatchObject({ stagedStatus: FileChange.Added, added: 2 });
  });

  test("merging state and file cap", async () => {
    const dir = init(true);
    writeFileSync(join(dir, ".git", "MERGE_HEAD"), runGit(["rev-parse", "HEAD"], dir));
    for (let i = 0; i < 503; i++) writeFileSync(join(dir, `f${i}.txt`), "x\n");
    const status = await readWorkingTreeStatus(dir);
    expect([status.treeState, status.files.length, status.truncated, status.omitted]).toEqual([WorkingTreeState.Merging, 500, true, 3]);
  });

  test("behind base is counted on a clean tree", async () => {
    const dir = init(true);
    runGit(["switch", "-q", "-c", "feat"], dir);
    runGit(["switch", "-q", "main"], dir);
    writeFileSync(join(dir, "m.txt"), "m\n");
    runGit(["add", "."], dir);
    runGit(["commit", "-q", "-m", "m"], dir);
    runGit(["switch", "-q", "feat"], dir);
    expect((await readWorkingTreeStatus(dir, { baseRef: "main" })).mergeBase).toEqual({ ref: "main", behindBase: 1 });
  });
});

describe("stage, unstage, discard", () => {
  test.each([[true], [false]])("stage then unstage (born HEAD: %p)", async (born) => {
    const dir = init(born);
    writeFileSync(join(dir, "n.txt"), "n\n");
    await stagePaths(dir, { paths: ["n.txt"] });
    expect((await readWorkingTreeStatus(dir)).files[0]?.stagedStatus).toBe(FileChange.Added);
    await unstagePaths(dir, { paths: ["n.txt"] });
    expect((await readWorkingTreeStatus(dir)).files[0]).toMatchObject({ stagedStatus: null, unstagedStatus: FileChange.Untracked });
  });

  test("stage all and unstage all", async () => {
    const dir = init(true);
    writeFileSync(join(dir, "n.txt"), "n\n");
    writeFileSync(join(dir, "a.txt"), "changed\n");
    await stagePaths(dir);
    expect((await readWorkingTreeStatus(dir)).files.every((file) => file.stagedStatus !== null)).toBe(true);
    await unstagePaths(dir);
    expect((await readWorkingTreeStatus(dir)).files.every((file) => file.stagedStatus === null)).toBe(true);
  });

  test("discard restores tracked files and deletes only named untracked files", async () => {
    const dir = init(true);
    writeFileSync(join(dir, "a.txt"), "changed\n");
    writeFileSync(join(dir, "u1.txt"), "u\n");
    writeFileSync(join(dir, "u2.txt"), "u\n");
    await discardPaths(dir, { paths: ["a.txt", "u1.txt"], includeUntracked: true });
    expect([existsSync(join(dir, "u1.txt")), existsSync(join(dir, "u2.txt"))]).toEqual([false, true]);
    expect((await readWorkingTreeStatus(dir)).files.map((file) => file.path)).toEqual(["u2.txt"]);
  });

  test("untracked files survive without includeUntracked", async () => {
    const dir = init(true);
    writeFileSync(join(dir, "u.txt"), "u\n");
    await discardPaths(dir, { paths: ["u.txt"] });
    expect(existsSync(join(dir, "u.txt"))).toBe(true);
  });

  test.each([["../outside.txt"], [".."], [""]])("refuses %p", async (path) => {
    const dir = init(true);
    writeFileSync(join(dir, "..", "outside.txt"), "keep\n");
    expect(await code(discardPaths(dir, { paths: [path], includeUntracked: true }))).toBe(WorkingTreeErrorCode.PathOutsideRepo);
    expect(existsSync(join(dir, "..", "outside.txt"))).toBe(true);
  });
});

describe("diff", () => {
  test("scopes and untracked as added", async () => {
    const dir = init(true);
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    runGit(["add", "a.txt"], dir);
    writeFileSync(join(dir, "old.txt"), "keep\n");
    writeFileSync(join(dir, "u.txt"), "x\ny\n");
    const summary = async (scope: DiffScope) => (await readWorkingTreeDiff(dir, { scope })).map((file) => `${file.path}:${file.status}:+${file.added}-${file.removed}`);
    expect(await summary(DiffScope.Staged)).toEqual(["a.txt:modified:+1-0"]);
    expect(await summary(DiffScope.Unstaged)).toEqual(["old.txt:modified:+0-3", "u.txt:untracked:+2-0"]);
    expect(await summary(DiffScope.All)).toEqual(["a.txt:modified:+1-0", "old.txt:modified:+0-3", "u.txt:untracked:+2-0"]);
    const [one] = await readWorkingTreeDiff(dir, { scope: DiffScope.All, path: "u.txt" });
    expect(one?.hunks[0]?.header).toBe("@@ -0,0 +1,2 @@");
  });

  test("unborn HEAD: all scope shows staged file", async () => {
    const dir = init(false);
    writeFileSync(join(dir, "f.txt"), "1\n");
    runGit(["add", "f.txt"], dir);
    expect((await readWorkingTreeDiff(dir, { scope: DiffScope.All })).map((file) => file.path)).toEqual(["f.txt"]);
  });
});

describe("commit", () => {
  test.each([
    ["empty message", { message: "  " }, WorkingTreeErrorCode.EmptyMessage],
    ["empty index", { message: "x" }, WorkingTreeErrorCode.NothingToCommit],
  ])("refuses %s", async (_name, input, expected) => {
    expect(await code(commitWorkingTree(init(true), input))).toBe(expected);
  });

  test("commits staged work; stageAll stages first; amend rewrites the message", async () => {
    const dir = init(true);
    writeFileSync(join(dir, "n.txt"), "n\n");
    const made = await commitWorkingTree(dir, { message: "add n\n\nbody", stageAll: true });
    expect(made.subject).toBe("add n");
    expect(made.sha).toBe(runGit(["rev-parse", "HEAD"], dir));
    const amended = await commitWorkingTree(dir, { message: "renamed", amend: true });
    expect([amended.subject, runGit(["rev-list", "--count", "HEAD"], dir)]).toEqual(["renamed", "2"]);
  });
});

describe("createBranch and sync", () => {
  test.each([["bad name"], ["a..b"]])("refuses invalid name %p", async (name) => {
    expect(await code(createBranch(init(true), { name }))).toBe(WorkingTreeErrorCode.InvalidBranchName);
  });

  test("creates and checks out; checkout false keeps HEAD", async () => {
    const dir = init(true);
    await createBranch(dir, { name: "feat/x" });
    expect(runGit(["branch", "--show-current"], dir)).toBe("feat/x");
    await createBranch(dir, { name: "other", base: "main", checkout: false });
    expect([runGit(["branch", "--show-current"], dir), runGit(["rev-parse", "--verify", "other"], dir) !== ""]).toEqual(["feat/x", true]);
  });

  test("push with upstream, fetch and pull against a local remote", async () => {
    const dir = init(true);
    const remote = join(dir, "..", "remote.git");
    runGit(["init", "-q", "--bare", remote], dir);
    runGit(["remote", "add", "origin", remote], dir);
    await syncWorkingTree(dir, { action: SyncAction.Push, setUpstream: true });
    await syncWorkingTree(dir, { action: SyncAction.Fetch });
    await syncWorkingTree(dir, { action: SyncAction.Pull });
    expect((await readWorkingTreeStatus(dir)).upstream).toEqual({ name: "origin/main", ahead: 0, behind: 0 });
  });
});
