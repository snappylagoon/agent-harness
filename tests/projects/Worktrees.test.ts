import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  addWorktree,
  linkFolder,
  linkTarget,
  externalWorktrees,
  listWorktrees,
  normalizePath,
  parseWorktreeList,
  removeWorktree,
  runGit,
  sanitizeBranchName,
  unlinkFolder,
  worktreeStatus,
  worktreesByBranch,
} from "@agent-harness/plugin-projects";

const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "wt-"));
  temp.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function gitRepo(): string {
  const dir = join(scratch(), "repo");
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], dir);
  return dir;
}

describe("sanitizeBranchName", () => {
  const cases: readonly [string, string][] = [
    ["fix login bug", "fix-login-bug"],
    ["a..b", "a-b"],
    ["-lead", "lead"],
    ["name.lock", "name"],
    ["dir/", "dir"],
    ["feat/new thing", "feat/new-thing"],
    ["a~b^c:d?e*f[g\\h", "a-b-c-d-e-f-g-h"],
    ["tab\there", "tab-here"],
    ["a@{b", "a-b"],
    ["   ", "task"],
    ["...", "task"],
  ];
  test.each(cases)("%j gives %j", (input, expected) => {
    expect(sanitizeBranchName(input)).toBe(expected);
  });
});

describe("parseWorktreeList", () => {
  const cases: readonly [string, string, [string, string | null][]][] = [
    ["one branch", "worktree /r\nHEAD abc\nbranch refs/heads/main\n", [["/r", "main"]]],
    ["detached", "worktree /r\nHEAD abc\ndetached\n", [["/r", null]]],
    ["bare", "worktree /r.git\nbare\n", [["/r.git", null]]],
    ["prunable", "worktree /w\nHEAD abc\nbranch refs/heads/x\nprunable gitdir file points to non-existent location\n", [["/w", "x"]]],
    ["two, Windows paths", "worktree C:/a/r\nHEAD 1\nbranch refs/heads/main\n\nworktree C:/a/w\nHEAD 2\nbranch refs/heads/feat/x\n", [["C:/a/r", "main"], ["C:/a/w", "feat/x"]]],
    ["CRLF", "worktree C:/a\r\nHEAD 1\r\nbranch refs/heads/m\r\n\r\nworktree C:/b\r\nHEAD 2\r\ndetached\r\n", [["C:/a", "m"], ["C:/b", null]]],
  ];
  test.each(cases)("%s", (_name, text, expected) => {
    expect(parseWorktreeList(text).map((entry) => [entry.path, entry.branch])).toEqual(expected);
  });

  const flags: readonly [string, string, [string, string | null, boolean, boolean, boolean, boolean]][]= [
    ["main, linked branch", "worktree /r\nHEAD a\nbranch refs/heads/main\n\nworktree /w\nHEAD b\nbranch refs/heads/x\n", ["/w", "x", false, false, false, false]],
    ["locked, no reason", "worktree /w\nHEAD b\nbranch refs/heads/x\nlocked\n", ["/w", "x", true, false, false, false]],
    ["locked with a reason", "worktree /w\nHEAD b\nbranch refs/heads/x\nlocked in use\n", ["/w", "x", true, false, false, false]],
    ["detached", "worktree /w\nHEAD b\ndetached\n", ["/w", null, false, true, false, false]],
    ["path with spaces", "worktree /a b/w c\nHEAD b\nbranch refs/heads/x\n", ["/a b/w c", "x", false, false, false, false]],
    ["Windows path with spaces", "worktree C:/x y/z\nHEAD b\nprunable gone\n", ["C:/x y/z", null, false, false, true, false]],
    ["bare", "worktree /r.git\nbare\n", ["/r.git", null, false, false, false, true]],
  ];
  test.each(flags)("flags: %s", (_name, text, [path, branch, locked, detached, prunable, bare]) => {
    const last = parseWorktreeList(text).at(-1);
    expect([last?.path, last?.branch, last?.locked, last?.detached, last?.prunable, last?.bare]).toEqual([path, branch, locked, detached, prunable, bare]);
  });

  test("the branch map leaves out entries with no branch", () => {
    const entries = parseWorktreeList("worktree /a\nbranch refs/heads/m\n\nworktree /b\ndetached\n");
    expect(worktreesByBranch(entries)).toEqual({ m: "/a" });
    expect(entries[1]?.detached).toBe(true);
  });
});

describe("externalWorktrees", () => {
  const list = (...paths: string[]) => paths.map((path, index) => ({ path, branch: "b" + index, head: "h", bare: false, detached: false, prunable: false, locked: false }));
  const cases: readonly [string, string[], string, string, string[]][] = [
    ["the main checkout is dropped", ["/r", "/o"], "/r", "/p/workspaces", ["/o"]],
    ["a managed worktree is dropped", ["/r", "/p/workspaces/t/a", "/o"], "/r", "/p/workspaces", ["/o"]],
    ["a drive-letter path is compared in lower case", ["C:/R", "c:/Proj/Workspaces/T/a", "D:/o"], "c:/r", "C:/proj/workspaces", ["D:/o"]],
    ["a sibling with the same prefix is kept", ["/r", "/p/workspaces-x/a"], "/r", "/p/workspaces", ["/p/workspaces-x/a"]],
  ];
  test.each(cases)("%s", (_name, paths, mainPath, managedRoot, kept) => {
    expect(externalWorktrees(list(...paths), { mainPath, managedRoot }).map((entry) => entry.path)).toEqual(kept);
  });

  test("a bare entry is dropped", () => {
    const entries = [...list("/r", "/b"), { ...list("/c")[0]!, bare: true }];
    expect(externalWorktrees(entries, { mainPath: "/r", managedRoot: "/p/workspaces" }).map((entry) => entry.path)).toEqual(["/b"]);
  });
});

describe("worktrees on a real repository", () => {
  test("addWorktree creates once and a second call changes nothing", () => {
    const repo = gitRepo();
    const dest = join(scratch(), "w1");
    expect(addWorktree(repo, dest, "task-1").created).toBe(true);
    expect(addWorktree(repo, dest, "task-1").created).toBe(false);
    expect(worktreesByBranch(listWorktrees(repo))["task-1"]).toBeDefined();
    expect(normalizePath(listWorktrees(repo).find((e) => e.branch === "task-1")?.path ?? "")).toBe(normalizePath(dest));
  });

  test("an existing branch is checked out, not recreated", () => {
    const repo = gitRepo();
    runGit(["branch", "old"], repo);
    expect(addWorktree(repo, join(scratch(), "w2"), "old").created).toBe(true);
  });

  test("status: clean, dirty and unmerged", () => {
    const repo = gitRepo();
    const dest = join(scratch(), "w3");
    addWorktree(repo, dest, "task-3");
    expect(worktreeStatus(dest, "main")).toEqual({ branch: "task-3", dirty: false, unmerged: false });
    writeFileSync(join(dest, "a.txt"), "x");
    expect(worktreeStatus(dest, "main").dirty).toBe(true);
    runGit(["add", "."], dest);
    runGit(["commit", "-q", "-m", "work"], dest);
    expect(worktreeStatus(dest, "main")).toEqual({ branch: "task-3", dirty: false, unmerged: true });
  });
});

describe("removeWorktree", () => {
  const recorder = (fail: (args: readonly string[]) => boolean) => {
    const calls: string[] = [];
    const git = (args: readonly string[]): string => {
      calls.push(args.slice(0, 2).join(" "));
      if (fail(args)) throw new Error("git failed");
      return "";
    };
    return { calls, git };
  };

  test("a folder that is gone succeeds: no remove, prune runs", () => {
    const { calls, git } = recorder(() => false);
    removeWorktree("repo", join(scratch(), "gone"), true, git);
    expect(calls).toEqual(["worktree prune"]);
  });

  test("a failed remove is rethrown: no prune", () => {
    const dest = join(scratch(), "here");
    mkdirSync(dest);
    const { calls, git } = recorder((args) => args[0] === "worktree" && args[1] === "remove");
    expect(() => removeWorktree("repo", dest, true, git)).toThrow("git failed");
    expect(calls).toEqual(["worktree remove"]);
  });

  describe("a file lock", () => {
    const locked = (message: string, times: number, platform: NodeJS.Platform) => {
      const dest = join(scratch(), "here");
      mkdirSync(dest);
      const calls: string[] = [];
      const waits: number[] = [];
      let left = times;
      const git = (args: readonly string[]): string => {
        calls.push(args.slice(0, 2).join(" "));
        if (args[1] === "remove" && left-- > 0) throw new Error(message);
        return "";
      };
      const run = () => removeWorktree("repo", dest, true, git, { platform, sleep: (ms) => void waits.push(ms) });
      return { calls, waits, run };
    };

    test("is retried on Windows and succeeds on attempt 2", () => {
      const { calls, waits, run } = locked("error: Permission denied", 1, "win32");
      run();
      expect(calls.filter((c) => c === "worktree remove")).toHaveLength(2);
      expect(waits).toEqual([200]);
    });

    test("gives up after 3 attempts and rethrows: no prune", () => {
      const { calls, waits, run } = locked("unable to delete 'x': Directory not empty", 9, "win32");
      expect(run).toThrow("Directory not empty");
      expect(calls).toEqual(["worktree remove", "worktree remove", "worktree remove"]);
      expect(waits).toEqual([200, 400]);
    });

    test.each([
      ["a message that is not a lock", "git failed", "win32"],
      ["a lock message on linux", "Permission denied", "linux"],
    ] as const)("%s is not retried", (_label, message, platform) => {
      const { calls, waits, run } = locked(message, 9, platform);
      expect(run).toThrow(message);
      expect(calls.filter((c) => c === "worktree remove")).toHaveLength(1);
      expect(waits).toEqual([]);
    });
  });
});

describe("linkFolder", () => {
  test("links a folder, reads the target and unlinks without touching it", () => {
    const base = scratch();
    const target = join(base, "target");
    mkdirSync(target);
    writeFileSync(join(target, "keep.txt"), "k");
    const link = join(base, "link");
    const mode = linkFolder(target, link);
    expect(["linked", "marker"]).toContain(mode);
    expect(mode === "linked" ? lstatSync(link).isSymbolicLink() : existsSync(`${link}.link.json`)).toBe(true);
    expect(normalizePath(linkTarget(link) ?? "")).toBe(normalizePath(target));
    expect(unlinkFolder(link)).toBe(true);
    expect(existsSync(join(target, "keep.txt"))).toBe(true);
    expect(unlinkFolder(link)).toBe(false);
  });

  test("the marker file keeps the target", () => {
    const base = scratch();
    const link = join(base, "nolink");
    // a link inside a folder that does not exist cannot be made: the marker is written next to it
    writeFileSync(`${link}.link.json`, JSON.stringify({ target: base }));
    expect(linkTarget(link)).toBe(base);
    expect(JSON.parse(readFileSync(`${link}.link.json`, "utf8")).target).toBe(base);
  });
});
