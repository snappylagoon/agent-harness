import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  addWorktree,
  linkFolder,
  linkTarget,
  listWorktrees,
  normalizePath,
  parseWorktreeList,
  removeWorktree,
  runGit,
  sanitizeBranchName,
  unlinkFolder,
  unlinkNestedLinks,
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

describe("worktrees on a real repository", () => {
  test("addWorktree creates once and a second call changes nothing", async () => {
    const repo = gitRepo();
    const dest = join(scratch(), "w1");
    expect((await addWorktree(repo, dest, "task-1")).created).toBe(true);
    expect((await addWorktree(repo, dest, "task-1")).created).toBe(false);
    expect(worktreesByBranch(await listWorktrees(repo))["task-1"]).toBeDefined();
    expect(normalizePath((await listWorktrees(repo)).find((e) => e.branch === "task-1")?.path ?? "")).toBe(normalizePath(dest));
  });

  test("an existing branch is checked out, not recreated", async () => {
    const repo = gitRepo();
    runGit(["branch", "old"], repo);
    expect((await addWorktree(repo, join(scratch(), "w2"), "old")).created).toBe(true);
  });

  test("a retry after the worktree folder was deleted by hand adds it again", async () => {
    const repo = gitRepo();
    const dest = join(scratch(), "w4");
    await addWorktree(repo, dest, "task-4");
    rmSync(dest, { recursive: true, force: true });
    expect((await addWorktree(repo, dest, "task-4")).created).toBe(true);
    expect(existsSync(join(dest, ".git"))).toBe(true);
  });

  test("a retry with an empty folder at the destination and an existing branch adds the worktree", async () => {
    const repo = gitRepo();
    runGit(["branch", "task-5"], repo);
    const dest = join(scratch(), "w5");
    mkdirSync(dest);
    expect((await addWorktree(repo, dest, "task-5")).created).toBe(true);
    expect(existsSync(join(dest, ".git"))).toBe(true);
  });

  test("real files in an unregistered destination give an error that names the path", async () => {
    const repo = gitRepo();
    const dest = join(scratch(), "w6");
    mkdirSync(dest);
    writeFileSync(join(dest, "keep.txt"), "mine");
    await expect(addWorktree(repo, dest, "task-6")).rejects.toThrow(dest);
    expect(readFileSync(join(dest, "keep.txt"), "utf8")).toBe("mine");
  });

  test("a branch checked out at another path gives an error that names that path", async () => {
    const repo = gitRepo();
    const first = join(scratch(), "w7");
    await addWorktree(repo, first, "task-7");
    await expect(addWorktree(repo, join(scratch(), "w8"), "task-7")).rejects.toThrow(/already checked out at .*w7/);
  });

  test("status: clean, dirty and unmerged", async () => {
    const repo = gitRepo();
    const dest = join(scratch(), "w3");
    await addWorktree(repo, dest, "task-3");
    expect(await worktreeStatus(dest, "main")).toEqual({ branch: "task-3", dirty: false, unmerged: false });
    writeFileSync(join(dest, "a.txt"), "x");
    expect((await worktreeStatus(dest, "main")).dirty).toBe(true);
    runGit(["add", "."], dest);
    runGit(["commit", "-q", "-m", "work"], dest);
    expect(await worktreeStatus(dest, "main")).toEqual({ branch: "task-3", dirty: false, unmerged: true });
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

  test("a folder that is gone succeeds: no remove, prune runs", async () => {
    const { calls, git } = recorder(() => false);
    await removeWorktree("repo", join(scratch(), "gone"), true, git);
    expect(calls).toEqual(["worktree prune"]);
  });

  test("a failed remove is rethrown: no prune", async () => {
    const dest = join(scratch(), "here");
    mkdirSync(dest);
    const { calls, git } = recorder((args) => args[0] === "worktree" && args[1] === "remove");
    await expect(removeWorktree("repo", dest, true, git)).rejects.toThrow("git failed");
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
      const run = async () => await removeWorktree("repo", dest, true, git, { platform, sleep: (ms) => void waits.push(ms) });
      return { calls, waits, run };
    };

    test("is retried on Windows and succeeds on attempt 2", async () => {
      const { calls, waits, run } = locked("error: Permission denied", 1, "win32");
      await run();
      expect(calls.filter((c) => c === "worktree remove")).toHaveLength(2);
      expect(waits).toEqual([200]);
    });

    test("gives up after 3 attempts and rethrows: no prune", async () => {
      const { calls, waits, run } = locked("unable to delete 'x': Directory not empty", 9, "win32");
      await expect(run()).rejects.toThrow("Directory not empty");
      expect(calls).toEqual(["worktree remove", "worktree remove", "worktree remove"]);
      expect(waits).toEqual([200, 400]);
    });

    test.each([
      ["a message that is not a lock", "git failed", "win32"],
      ["a lock message on linux", "Permission denied", "linux"],
    ] as const)("%s is not retried", async (_label, message, platform) => {
      const { calls, waits, run } = locked(message, 9, platform);
      await expect(run()).rejects.toThrow(message);
      expect(calls.filter((c) => c === "worktree remove")).toHaveLength(1);
      expect(waits).toEqual([]);
    });
  });

  test("unlinks nested junctions with >=260-char targets before remove and never touches external link targets", async () => {
    const repo = gitRepo();
    const shared = join(repo, "shared_cache");
    mkdirSync(shared);
    writeFileSync(join(shared, "keep.txt"), "safe");

    const dest = join(scratch(), "wt");
    await addWorktree(repo, dest, "task-junc");

    let deepTarget = join(dest, "node_modules", ".bun");
    while (deepTarget.length < 275) deepTarget = join(deepTarget, "long_package_segment_12345");
    mkdirSync(deepTarget, { recursive: true });
    writeFileSync(join(deepTarget, "index.js"), "x");

    const linkParent = join(dest, "packages", "sub", "node_modules");
    mkdirSync(linkParent, { recursive: true });
    const linkType = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(deepTarget, join(linkParent, "pkg"), linkType);
    symlinkSync(shared, join(dest, "shared_cache"), linkType);

    await removeWorktree(repo, dest, true, runGit, { platform: "win32" });
    expect(existsSync(dest)).toBe(false);
    expect(readFileSync(join(shared, "keep.txt"), "utf8")).toBe("safe");
    expect((await listWorktrees(repo)).some((e) => e.branch === "task-junc")).toBe(false);
  });

  test("unlinkNestedLinks removes nested symlinks without deleting target files", async () => {
    const base = scratch();
    const target = join(base, "target");
    mkdirSync(target);
    writeFileSync(join(target, "keep.txt"), "kept");
    const root = join(base, "root");
    mkdirSync(join(root, "nested"), { recursive: true });
    symlinkSync(target, join(root, "nested", "link"), process.platform === "win32" ? "junction" : "dir");
    expect(await unlinkNestedLinks(root)).toBe(1);
    expect(existsSync(join(root, "nested", "link"))).toBe(false);
    expect(readFileSync(join(target, "keep.txt"), "utf8")).toBe("kept");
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
    writeFileSync(`${link}.link.json`, JSON.stringify({ target: base }));
    expect(linkTarget(link)).toBe(base);
    expect(JSON.parse(readFileSync(`${link}.link.json`, "utf8")).target).toBe(base);
  });
});
