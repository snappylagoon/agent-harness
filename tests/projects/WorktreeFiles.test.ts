import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listWorktreesFromFiles, normalizePath, parseWorktreeList, runGit } from "@agent-harness/plugin-projects";

setDefaultTimeout(60_000);

const temp: string[] = [];
const scratch = (): string => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "wfiles-")));
  temp.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

const commit = (dir: string): void => {
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  runGit(["commit", "-q", "--allow-empty", "-m", "first"], dir);
};

/** A repo `main` with linked worktrees: `feature` (branch), `loose` (detached), `held` (locked), `moved` (folder renamed away). */
function fixture(): { root: string; at: { feature: string; loose: string; held: string; moved: string } } {
  const base = scratch();
  const root = join(base, "main");
  mkdirSync(root);
  runGit(["init", "-q", "-b", "main"], root);
  commit(root);
  const at = { feature: join(base, "feature"), loose: join(base, "loose"), held: join(base, "held"), moved: join(base, "moved") };
  runGit(["worktree", "add", "-q", "-b", "feature", at.feature], root);
  runGit(["worktree", "add", "-q", "--detach", at.loose], root);
  runGit(["worktree", "add", "-q", "-b", "held", at.held], root);
  runGit(["worktree", "lock", "--reason", "usb", at.held], root);
  runGit(["worktree", "add", "-q", "-b", "moved", at.moved], root);
  renameSync(at.moved, `${at.moved}-gone`);
  return { root, at };
}

/** What both sources must agree on, in git's order. */
const shape = (entries: readonly { path: string; branch: string | null; head: string | null; bare: boolean; detached: boolean; locked: boolean; prunable: boolean }[]) =>
  entries.map((e) => ({ path: normalizePath(e.path), branch: e.branch, head: e.head, bare: e.bare, detached: e.detached, locked: e.locked, prunable: e.prunable }));
const fromGit = (start: string) => shape(parseWorktreeList(runGit(["worktree", "list", "--porcelain", "-z"], start, { raw: true })));
const fromFiles = (start: string) => shape(listWorktreesFromFiles(start).entries);

describe("listWorktreesFromFiles gives what git lists", () => {
  const { root, at } = fixture();
  const cases: readonly [string, () => string][] = [
    ["from the main folder (loose refs)", () => root],
    ["from a linked worktree", () => at.feature],
    ["from a subfolder", () => { mkdirSync(join(root, "sub")); return join(root, "sub"); }],
  ];
  test.each(cases)("%s", (_name, start) => {
    const dir = start();
    expect(fromFiles(dir)).toEqual(fromGit(dir));
  });

  test("packed refs", () => {
    runGit(["pack-refs", "--all"], root);
    expect(fromFiles(root)).toEqual(fromGit(root));
  });

  test("a locked worktree is locked and never prunable; a moved one is prunable", () => {
    const entries = listWorktreesFromFiles(root).entries;
    expect(entries.find((e) => normalizePath(e.path) === normalizePath(at.held))).toMatchObject({ locked: true, prunable: false });
    expect(entries.find((e) => normalizePath(e.path) === normalizePath(at.moved))).toMatchObject({ locked: false, prunable: true });
  });

  test("an unborn main has a zero head", () => {
    const dir = scratch();
    runGit(["init", "-q", "-b", "main"], dir);
    expect(fromFiles(dir)).toEqual(fromGit(dir));
  });

  test("a bare clone", () => {
    const base = scratch();
    runGit(["clone", "-q", "--bare", root, join(base, "bare.git")], base);
    runGit(["worktree", "add", "-q", join(base, "wt"), "main"], join(base, "bare.git"));
    expect(fromFiles(join(base, "bare.git"))).toEqual(fromGit(join(base, "bare.git")));
    expect(listWorktreesFromFiles(join(base, "wt")).bare).toBe(true);
  });

  test("a folder outside any repository throws", () => {
    const dir = scratch();
    writeFileSync(join(dir, "a.txt"), "x");
    expect(() => listWorktreesFromFiles(join(dir, "nested", "none"))).toThrow(/no git repository|ENOENT/);
  });
});
