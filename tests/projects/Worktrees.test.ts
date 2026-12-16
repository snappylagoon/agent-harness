import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

  test("the branch map leaves out entries with no branch", () => {
    const entries = parseWorktreeList("worktree /a\nbranch refs/heads/m\n\nworktree /b\ndetached\n");
    expect(worktreesByBranch(entries)).toEqual({ m: "/a" });
    expect(entries[1]?.detached).toBe(true);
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

  test("a failed remove is rethrown: no prune, no branch delete", () => {
    const dest = join(scratch(), "here");
    mkdirSync(dest);
    const { calls, git } = recorder((args) => args[0] === "worktree" && args[1] === "remove");
    expect(() => removeWorktree("repo", dest, true, git)).toThrow("git failed");
    expect(calls).toEqual(["rev-parse --abbrev-ref", "worktree remove"]);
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
