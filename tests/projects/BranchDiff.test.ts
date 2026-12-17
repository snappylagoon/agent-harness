import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BaseMissingError, batchPathspecs, branchDiff, branchFileDiff, parseNumstat, runGit } from "@agent-harness/plugin-projects";

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "bd-"));
  temp.push(root);
  const dir = join(root, "repo");
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  writeFileSync(join(dir, "a.txt"), "one\n");
  writeFileSync(join(dir, "gone.txt"), "x\n");
  runGit(["add", "."], dir);
  runGit(["commit", "-q", "-m", "first"], dir);
  return dir;
}

function commitOnBranch(dir: string): void {
  runGit(["checkout", "-q", "-b", "feat"], dir);
  writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
  writeFileSync(join(dir, "new.txt"), "n\n");
  writeFileSync(join(dir, "bin.dat"), Buffer.from([0, 1, 2, 0]));
  runGit(["rm", "-q", "gone.txt"], dir);
  runGit(["add", "."], dir);
  runGit(["commit", "-q", "-m", "work"], dir);
}

describe("parseNumstat", () => {
  test.each([
    ["normal", "3\t1\ta.txt\0", [{ path: "a.txt", added: 3, removed: 1 }]],
    ["binary", "-\t-\tb.bin\0", [{ path: "b.bin", added: null, removed: null }]],
    ["tab in path", "1\t0\tdir/a\tb.txt\0", [{ path: "dir/a\tb.txt", added: 1, removed: 0 }]],
    ["empty", "", []],
  ])("%s", (_name, text, expected) => {
    expect(parseNumstat(text)).toEqual(expected);
  });
});

describe("batchPathspecs", () => {
  test.each([
    ["empty", [], 10, []],
    ["one batch", ["a", "b"], 100, [["a", "b"]]],
    ["many batches, order kept", ["aa", "bb", "cc", "dd"], 10, [["aa", "bb"], ["cc", "dd"]]],
    ["oversized single path alone", ["a", "x".repeat(50), "b"], 10, [["a"], ["x".repeat(50)], ["b"]]],
  ])("%s", (_name, paths, max, expected) => {
    expect(batchPathspecs(paths, max)).toEqual(expected);
  });
});

describe("branchDiff", () => {
  test("uses the recorded base and lists status and counts", async () => {
    const dir = repo();
    commitOnBranch(dir);
    runGit(["config", "branch.feat.base", "main"], dir);
    const diff = await branchDiff({ repo: dir });
    expect(diff).toMatchObject({ base: "main", truncated: false, omitted: 0 });
    expect(diff.files).toEqual([
      { path: "a.txt", status: "modified", added: 1, removed: 0 },
      { path: "bin.dat", status: "added", added: null, removed: null },
      { path: "gone.txt", status: "deleted", added: 0, removed: 1 },
      { path: "new.txt", status: "added", added: 1, removed: 0 },
    ]);
  });

  test("marks the cut at the cap", async () => {
    const dir = repo();
    commitOnBranch(dir);
    runGit(["config", "branch.feat.base", "main"], dir);
    const diff = await branchDiff({ repo: dir, maxFiles: 3 });
    expect(diff.files.map((f) => f.path)).toEqual(["a.txt", "bin.dat", "gone.txt"]);
    expect(diff).toMatchObject({ truncated: true, omitted: 1 });
  });

  test("explicit paths are batched and merged", async () => {
    const dir = repo();
    commitOnBranch(dir);
    runGit(["config", "branch.feat.base", "main"], dir);
    expect((await branchDiff({ repo: dir, paths: ["new.txt", "a.txt"] })).files.map((f) => f.path)).toEqual(["a.txt", "new.txt"]);
  });

  test("falls back to the default branch, then fails typed", async () => {
    const dir = repo();
    commitOnBranch(dir);
    runGit(["config", "branch.feat.base", "nope"], dir);
    expect((await branchDiff({ repo: dir, defaultBranch: "main" })).base).toBe("main");
    await expect(branchDiff({ repo: dir })).rejects.toBeInstanceOf(BaseMissingError);
  });
});

describe("branchFileDiff", () => {
  test("returns the patch of one file", async () => {
    const dir = repo();
    commitOnBranch(dir);
    const out = await branchFileDiff({ repo: dir, path: "a.txt", defaultBranch: "main" });
    expect(out.truncated).toBe(false);
    expect(out.patch).toContain("+two");
  });

  test("cuts a long patch at a line boundary", async () => {
    const dir = repo();
    commitOnBranch(dir);
    const out = await branchFileDiff({ repo: dir, path: "a.txt", defaultBranch: "main", maxBytes: 80 });
    expect(out.truncated).toBe(true);
    expect(out.patch.endsWith("\n")).toBe(true);
    expect(out.patch.length).toBeLessThanOrEqual(80);
  });
});
