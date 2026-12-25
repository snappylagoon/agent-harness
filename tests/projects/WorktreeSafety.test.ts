import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { atRiskFiles, preserveDetachedHead, protectedPathReason, ProtectedPathReason, runGit } from "@agent-harness/plugin-projects";

const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "wts-"));
  temp.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("protectedPathReason", () => {
  const posix = { repoPaths: ["/work/repo"], home: "/home/ann", otherWorktrees: ["/work/tasks/a/repo", "/work/tasks/b/repo"], platform: "linux" } as const;
  const win = { repoPaths: ["C:\\Work\\Repo"], home: "C:\\Users\\Ann", otherWorktrees: ["C:\\Tasks\\A\\repo"], platform: "win32" } as const;
  const cases: ReadonlyArray<[string, string, typeof posix | typeof win, ProtectedPathReason | null]> = [
    ["the repo itself", "/work/repo", posix, ProtectedPathReason.RepoPath],
    ["the repo with a trailing slash", "/work/repo/", posix, ProtectedPathReason.RepoPath],
    ["the filesystem root", "/", posix, ProtectedPathReason.DriveRoot],
    ["a parent of the repo", "/work", posix, ProtectedPathReason.ParentOfRepo],
    ["the home folder", "/home/ann", posix, ProtectedPathReason.Home],
    ["a folder that holds another worktree", "/work/tasks", posix, ProtectedPathReason.ContainsWorktree],
    ["a normal worktree", "/work/tasks/a/repo", posix, null],
    ["a normal child", "/work/tasks/c/repo", posix, null],
    ["a drive root", "C:\\", win, ProtectedPathReason.DriveRoot],
    ["the repo, other case", "c:/work/REPO/", win, ProtectedPathReason.RepoPath],
    ["the home, other case", "c:\\users\\ANN", win, ProtectedPathReason.Home],
    ["a normal win32 worktree", "C:\\Tasks\\B\\repo", win, null],
  ];
  test.each(cases)("%s", (_name, target, context, expected) => {
    expect(protectedPathReason(target, context)).toBe(expected);
  });
});

function repo(): { main: string; tree: string } {
  const main = join(scratch(), "main");
  mkdirSync(main);
  runGit(["init", "-q", "-b", "main"], main);
  runGit(["config", "user.name", "t"], main);
  runGit(["config", "user.email", "t@t"], main);
  writeFileSync(join(main, ".gitignore"), "*.env\n*.log\nnode_modules/\nout/\n");
  runGit(["add", "."], main);
  runGit(["commit", "-q", "-m", "first"], main);
  const tree = join(scratch(), "tree");
  runGit(["worktree", "add", "-q", "-b", "feat", tree], main);
  return { main, tree };
}

describe("atRiskFiles", () => {
  test("lists ignored files without an identical copy, skips symlinks and skip dirs", async () => {
    const { main, tree } = repo();
    writeFileSync(join(tree, "only.env"), "secret");
    writeFileSync(join(tree, "same.env"), "same");
    writeFileSync(join(main, "same.env"), "same");
    writeFileSync(join(tree, "diff.env"), "one");
    writeFileSync(join(main, "diff.env"), "two");
    mkdirSync(join(tree, "node_modules", "x"), { recursive: true });
    writeFileSync(join(tree, "node_modules", "x", "a.log"), "x");
    mkdirSync(join(tree, "out", "dist"), { recursive: true });
    writeFileSync(join(tree, "out", "dist", "b.log"), "x");
    try {
      symlinkSync(join(tree, "only.env"), join(tree, "link.env"));
    } catch {
    }
    expect(await atRiskFiles(tree, main)).toEqual({ files: ["diff.env", "only.env"], complete: true });
  });

  test("asks git for collapsed folders and never reads inside a skipped folder", async () => {
    const { main, tree } = repo();
    mkdirSync(join(tree, "node_modules", "x"), { recursive: true });
    writeFileSync(join(tree, "node_modules", "x", "a.log"), "x");
    const calls: string[][] = [];
    const git = async (args: readonly string[], cwd?: string): Promise<string> => {
      calls.push([...args]);
      return runGit(args, cwd);
    };
    await atRiskFiles(tree, main, { git });
    expect(calls[0]).toContain("--directory");
    expect(calls.some((args) => args.some((arg) => arg.includes("node_modules")))).toBe(false);
  });

  test("lists a file inside a nested ignored folder", async () => {
    const { main, tree } = repo();
    writeFileSync(join(tree, ".gitignore"), "*.env\n*.log\nnode_modules/\nout/\nbuild-cache/\n");
    mkdirSync(join(tree, "build-cache", "a"), { recursive: true });
    writeFileSync(join(tree, "build-cache", "a", "b.log"), "x");
    expect(await atRiskFiles(tree, main)).toEqual({ files: ["build-cache/a/b.log"], complete: true });
  });

  test("stops at the deadline of the injected clock", async () => {
    const { main, tree } = repo();
    writeFileSync(join(tree, "a.env"), "a");
    writeFileSync(join(tree, "b.env"), "b");
    let tick = 0;
    const now = (): number => (tick += 5000);
    const result = await atRiskFiles(tree, main, { now, deadlineMs: 8000 });
    expect(result.complete).toBe(false);
    expect(result.files.length).toBeLessThan(2);
  });

  test("caps the list at 200", async () => {
    const { main, tree } = repo();
    for (let n = 0; n < 205; n += 1) writeFileSync(join(tree, `f${String(n).padStart(3, "0")}.log`), "x");
    expect((await atRiskFiles(tree, main)).files).toHaveLength(200);
  });
});

describe("preserveDetachedHead", () => {
  test("keeps a detached commit on preserved/<name>, with a suffix on a clash", async () => {
    const { main, tree } = repo();
    runGit(["checkout", "-q", "--detach"], tree);
    const commit = runGit(["rev-parse", "HEAD"], tree);
    expect(await preserveDetachedHead(main, tree, "my task")).toBe("preserved/my-task");
    expect(await preserveDetachedHead(main, tree, "my task")).toBe("preserved/my-task-2");
    expect(await preserveDetachedHead(main, tree, "my task")).toBe("preserved/my-task-3");
    expect(runGit(["rev-parse", "preserved/my-task-2"], main)).toBe(commit);
  });

  test("returns null when HEAD is on a branch", async () => {
    const { main, tree } = repo();
    expect(await preserveDetachedHead(main, tree, "t")).toBeNull();
  });
});
