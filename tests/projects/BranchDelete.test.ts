import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { addWorktree, branchTip, deleteBranchIfMerged, removeWorktree, runGit } from "@agent-harness/plugin-projects";

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function gitRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "bd-"));
  temp.push(root);
  const dir = join(root, "repo");
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], dir);
  return dir;
}

// A repo with a worktree on `task` (base main), removed again; the tip is read before the removal like the service does.
function removed(commitOnTask: boolean) {
  const repo = gitRepo();
  const dest = join(repo, "..", "wt");
  addWorktree(repo, dest, "task", "main");
  if (commitOnTask) runGit(["commit", "-q", "--allow-empty", "-m", "work"], dest);
  const tip = branchTip(repo, "task");
  removeWorktree(repo, dest, true);
  return { repo, tip };
}

const exists = (repo: string, branch: string): boolean => runGit(["branch", "--list", branch], repo) !== "";

describe("deleteBranchIfMerged", () => {
  test("a branch merged into its recorded base is deleted, with its config", () => {
    const { repo, tip } = removed(false);
    expect(deleteBranchIfMerged(repo, "task", tip)).toEqual({ deleted: true });
    expect(exists(repo, "task")).toBe(false);
    expect(() => runGit(["config", "--get", "branch.task.base"], repo)).toThrow();
  });

  test("a branch with commits the base lacks is kept: unmerged", () => {
    const { repo, tip } = removed(true);
    expect(deleteBranchIfMerged(repo, "task", tip)).toEqual({ kept: true, reason: "unmerged" });
    expect(exists(repo, "task")).toBe(true);
  });

  test("a branch that moved since the tip was read is kept: head_moved", () => {
    const { repo, tip } = removed(false);
    runGit(["update-ref", "refs/heads/task", runGit(["commit-tree", "-p", tip ?? "", "-m", "x", `${tip}^{tree}`], repo)], repo);
    expect(deleteBranchIfMerged(repo, "task", tip)).toEqual({ kept: true, reason: "head_moved" });
    expect(exists(repo, "task")).toBe(true);
  });

  test("a missing base falls back to the default branch", () => {
    const { repo, tip } = removed(false);
    runGit(["config", "branch.task.base", "gone"], repo);
    expect(deleteBranchIfMerged(repo, "task", tip, runGit, { defaultBranch: "main" })).toEqual({ deleted: true });
  });

  test("no base and no default branch that resolves is kept: base_missing", () => {
    const { repo, tip } = removed(false);
    runGit(["config", "branch.task.base", "gone"], repo);
    expect(deleteBranchIfMerged(repo, "task", tip, runGit, { defaultBranch: "nope" })).toEqual({ kept: true, reason: "base_missing" });
    expect(exists(repo, "task")).toBe(true);
  });

  test("a branch checked out in another worktree is kept: in_use", () => {
    const { repo, tip } = removed(false);
    runGit(["worktree", "add", "-q", join(repo, "..", "other"), "task"], repo);
    expect(deleteBranchIfMerged(repo, "task", tip)).toEqual({ kept: true, reason: "in_use" });
  });

  test("a detached head is kept: detached_head", () => {
    const repo = gitRepo();
    expect(deleteBranchIfMerged(repo, null, null)).toEqual({ kept: true, reason: "detached_head" });
  });

  test("the delete is a compare-and-delete: no branch -d, no branch -D", () => {
    const { repo, tip } = removed(false);
    const calls: string[] = [];
    const git: typeof runGit = (args, cwd, options) => {
      calls.push(args.slice(0, 2).join(" "));
      return runGit(args, cwd, options);
    };
    deleteBranchIfMerged(repo, "task", tip, git);
    expect(calls).toContain("update-ref -d");
    expect(calls.some((call) => call.startsWith("branch -"))).toBe(false);
  });
});
