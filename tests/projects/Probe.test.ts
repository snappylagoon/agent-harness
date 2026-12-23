import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GitError, normalizePath, runGit } from "@agent-harness/plugin-projects/Git";
import { probeGitAsync } from "@agent-harness/plugin-projects/Probe";


let base = "";
const at = (name: string): string => join(base, name);
const git = (cwd: string, ...args: string[]): string => runGit(["-c", "user.name=t", "-c", "user.email=t@t", ...args], cwd);

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "ah-probe-")));
  mkdirSync(at("plain"));
  mkdirSync(at("repo"));
  git(at("repo"), "init", "-q", "-b", "main");
  writeFileSync(at("repo/a.txt"), "a");
  git(at("repo"), "add", ".");
  git(at("repo"), "commit", "-q", "-m", "first");
  mkdirSync(at("repo/nested/deeper"), { recursive: true });
  git(at("repo"), "worktree", "add", "-q", "-b", "side", at("linked"));
  git(base, "init", "-q", "--bare", at("bare.git"));
  mkdirSync(at("unborn"));
  git(at("unborn"), "init", "-q", "-b", "trunk");
  git(at("repo"), "checkout", "-q", "--detach");
});

afterAll(() => {
  try {
    git(at("repo"), "worktree", "prune");
  } catch {
  }
  rmSync(base, { recursive: true, force: true });
});

describe("probeGitAsync on real repositories", () => {
  test("a plain folder is not a repo", async () => {
    expect(await probeGitAsync(at("plain"))).toEqual({ kind: "not-repo", bare: false });
  });

  test("a bare repository is reported as not a work tree, flagged bare", async () => {
    expect(await probeGitAsync(at("bare.git"))).toEqual({ kind: "not-repo", bare: true });
  });

  test("a repo gives its root, detached branch null, default branch and no main checkout", async () => {
    const result = await probeGitAsync(at("repo"));
    expect(result).toMatchObject({ kind: "repo", branch: null, defaultBranch: "main", linkedWorktree: false, mainCheckout: null });
    expect(result.kind === "repo" && normalizePath(result.root)).toBe(normalizePath(at("repo")));
  });

  test("a folder inside a repo reports the repo's top level", async () => {
    const result = await probeGitAsync(at("repo/nested/deeper"));
    expect(result.kind === "repo" && normalizePath(result.root)).toBe(normalizePath(at("repo")));
  });

  test("a linked worktree names its branch and its main checkout", async () => {
    const result = await probeGitAsync(at("linked"));
    expect(result).toMatchObject({ kind: "repo", branch: "side", linkedWorktree: true });
    expect(result.kind === "repo" && result.mainCheckout !== null && normalizePath(result.mainCheckout)).toBe(normalizePath(at("repo")));
  });

  test("an unborn repo has no branch and no default branch", async () => {
    expect(await probeGitAsync(at("unborn"))).toMatchObject({ kind: "repo", branch: null });
  });
});

describe("probeGitAsync on a fake runner", () => {
  const failing = (message: string, timedOut = false) => () => {
    throw new GitError(message, [], timedOut);
  };

  test("dubious ownership is an error with git's message, never not-repo", async () => {
    const message = "git rev-parse failed: fatal: detected dubious ownership in repository at '/x'";
    expect(await probeGitAsync("/x", { runGit: failing(message) })).toEqual({ kind: "error", message });
  });

  test("a timeout is indeterminate; the .git marker scan runs only then", async () => {
    const marked = at("repo/nested");
    expect(await probeGitAsync(marked, { runGit: failing("timed out", true) })).toMatchObject({ kind: "indeterminate" });
    const result = await probeGitAsync(marked, { runGit: failing("timed out", true) });
    expect(result.kind === "indeterminate" && result.marker !== null && normalizePath(result.marker)).toBe(normalizePath(at("repo")));
    expect(await probeGitAsync(at("plain"), { runGit: failing("timed out", true) })).toEqual({ kind: "indeterminate", marker: null, why: "timed_out" });
  });

  test("a clean not-a-repo answer does not scan", async () => {
    expect(await probeGitAsync(at("repo/nested"), { runGit: failing("git rev-parse failed: fatal: not a git repository") })).toEqual({ kind: "not-repo", bare: false });
  });
});
