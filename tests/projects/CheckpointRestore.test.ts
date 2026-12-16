import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { restoreFromCheckpoint, runGit, takeCheckpoint } from "@agent-harness/plugin-projects";

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "cr-"));
  temp.push(root);
  const dir = join(root, "repo");
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  writeFileSync(join(dir, "a.txt"), "one\n");
  writeFileSync(join(dir, "gone.txt"), "keep\n");
  runGit(["add", "."], dir);
  runGit(["commit", "-q", "-m", "first"], dir);
  return dir;
}

/** Checkpoint 1 is the start of the turn, then the turn edits, then checkpoint 2. */
function turn(dir: string): { from: string; to: string } {
  const from = takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t.base" }).ref;
  writeFileSync(join(dir, "a.txt"), "changed\n");
  rmSync(join(dir, "gone.txt"));
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "new.txt"), "new\n");
  const to = takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t" }).ref;
  return { from, to };
}

const state = (dir: string): string[] => [
  runGit(["diff", "--cached", "--name-only"], dir),
  runGit(["rev-parse", "HEAD"], dir),
  runGit(["symbolic-ref", "HEAD"], dir),
];

describe("restoreFromCheckpoint", () => {
  test("puts modified, deleted and added files back", () => {
    const dir = repo();
    const { from, to } = turn(dir);
    const before = state(dir);
    const out = restoreFromCheckpoint({ repo: dir, from, to });
    expect(out).toEqual({
      restored: [
        { path: "a.txt", status: "modified" },
        { path: "gone.txt", status: "deleted" },
        { path: "sub/new.txt", status: "added" },
      ],
    });
    expect(readFileSync(join(dir, "a.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("one\n");
    expect(readFileSync(join(dir, "gone.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("keep\n");
    expect(existsSync(join(dir, "sub"))).toBe(false);
    expect(state(dir)).toEqual(before);
  });

  test.each([
    ["modified", (dir: string) => writeFileSync(join(dir, "a.txt"), "later\n")],
    ["deleted", (dir: string) => rmSync(join(dir, "sub", "new.txt"))],
  ])("refuses and writes nothing when a file changed after the last checkpoint (%s)", (_name, edit) => {
    const dir = repo();
    const { from, to } = turn(dir);
    edit(dir);
    const files = runGit(["status", "--porcelain"], dir);
    const before = state(dir);
    const out = restoreFromCheckpoint({ repo: dir, from, to });
    expect("conflicts" in out && out.conflicts.length).toBeGreaterThan(0);
    expect(runGit(["status", "--porcelain"], dir)).toBe(files);
    expect(existsSync(join(dir, "gone.txt"))).toBe(false);
    expect(state(dir)).toEqual(before);
  });

  test("a file changed after the last checkpoint but outside the range does not block", () => {
    const dir = repo();
    const { from, to } = turn(dir);
    writeFileSync(join(dir, "other.txt"), "x\n");
    const out = restoreFromCheckpoint({ repo: dir, from, to });
    expect("restored" in out).toBe(true);
    expect(existsSync(join(dir, "other.txt"))).toBe(true);
  });
});
