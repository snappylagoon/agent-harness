import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { addWorktree, BaseMissingError, resolveBase, runGit } from "@agent-harness/plugin-projects";
import type { WorktreeBaseSource } from "@agent-harness/plugin-projects";

const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "wtb-"));
  temp.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function emptyRepo(): string {
  const dir = join(scratch(), "repo");
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  return dir;
}
function gitRepo(): string {
  const dir = emptyRepo();
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], dir);
  return dir;
}
const head = (repo: string, ref = "HEAD"): string => runGit(["rev-parse", ref], repo);
function repoWithDev(): string {
  const repo = gitRepo();
  runGit(["checkout", "-q", "-b", "dev"], repo);
  runGit(["commit", "-q", "--allow-empty", "-m", "second"], repo);
  runGit(["checkout", "-q", "main"], repo);
  return repo;
}
const configBase = (repo: string, branch: string): string => runGit(["config", "--get", `branch.${branch}.base`], repo);

describe("resolveBase", () => {
  const cases: readonly [string, string | undefined, string | null | undefined, string, WorktreeBaseSource][] = [
    ["explicit wins over default", "dev", "main", "dev", "explicit"],
    ["default used without explicit", undefined, "dev", "dev", "default"],
    ["head when no default", undefined, undefined, "HEAD", "head"],
    ["head when default is null", undefined, null, "HEAD", "head"],
    ["head when default does not resolve", undefined, "gone", "HEAD", "head"],
  ];
  test.each(cases)("%s", async (_name, explicit, defaultBranch, ref, source) => {
    const repo = repoWithDev();
    const base = await resolveBase(repo, runGit, explicit, defaultBranch);
    expect(base.ref).toBe(ref);
    expect(base.source).toBe(source);
    expect(base.commit).toBe(head(repo, ref === "HEAD" ? "main" : ref));
  });

  test("an explicit base that is gone throws and does not fall back", async () => {
    const repo = gitRepo();
    await expect(resolveBase(repo, runGit, "nope", "main")).rejects.toThrow(BaseMissingError);
    try {
      await resolveBase(repo, runGit, "nope", "main");
    } catch (error) {
      expect((error as BaseMissingError).ref).toBe("nope");
      expect((error as Error).message).toContain("nope");
    }
  });

  test("an empty repo has no base", async () => {
    await expect(resolveBase(emptyRepo(), runGit, undefined, "main")).rejects.toThrow(BaseMissingError);
  });

  test("a tag named like a short commit id cannot hijack the full id", async () => {
    const repo = gitRepo();
    const first = head(repo);
    runGit(["commit", "-q", "--allow-empty", "-m", "second"], repo);
    runGit(["tag", first.slice(0, 7)], repo);
    const second = head(repo);
    expect((await resolveBase(repo, runGit, first)).commit).toBe(first);
    expect((await resolveBase(repo, runGit, first.slice(0, 7))).commit).toBe(second);
  });
});

describe("addWorktree base", () => {
  test("a new branch starts at the pinned commit and records the base once", async () => {
    const repo = repoWithDev();
    const dest = join(scratch(), "w");
    const added = await addWorktree(repo, dest, "task-1", "dev", runGit, { defaultBranch: "main" });
    expect(added.base).toEqual({ ref: "dev", commit: head(repo, "dev"), source: "explicit" });
    expect(head(dest)).toBe(head(repo, "dev"));
    expect(configBase(repo, "task-1")).toBe("dev");
  });

  test("the default branch is the start when no base is given", async () => {
    const repo = repoWithDev();
    const added = await addWorktree(repo, join(scratch(), "w"), "task-2", undefined, runGit, { defaultBranch: "dev" });
    expect(added.base?.source).toBe("default");
    expect(configBase(repo, "task-2")).toBe("dev");
  });

  test("an existing branch is checked out untouched and no base is written", async () => {
    const repo = repoWithDev();
    const dest = join(scratch(), "w");
    const added = await addWorktree(repo, dest, "dev", "main", runGit);
    expect(added.base).toBeNull();
    expect(head(dest)).toBe(head(repo, "dev"));
    expect(() => configBase(repo, "dev")).toThrow();
  });

  test("a second call at the same dest changes nothing", async () => {
    const repo = gitRepo();
    const dest = join(scratch(), "w");
    await addWorktree(repo, dest, "task-3");
    runGit(["config", "branch.task-3.base", "custom"], repo);
    const again = await addWorktree(repo, dest, "task-3");
    expect(again).toEqual({ path: dest, branch: "task-3", created: false, base: null });
    expect(configBase(repo, "task-3")).toBe("custom");
  });

  test("a missing base creates no worktree and no branch", async () => {
    const repo = gitRepo();
    await expect(addWorktree(repo, join(scratch(), "w"), "task-4", "nope")).rejects.toThrow(BaseMissingError);
    expect(runGit(["branch", "--list", "task-4"], repo)).toBe("");
  });
});
