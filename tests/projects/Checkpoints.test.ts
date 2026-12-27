import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CHECKPOINT_REF_PREFIX,
  GitError,
  checkpointDiff,
  checkpointStat,
  checkpointStats,
  encodeRefPart,
  listCheckpoints,
  removeCheckpoints,
  runGit,
  runGitAsync,
  takeCheckpoint,
} from "@agent-harness/plugin-projects";
import type { IGitAsyncOptions } from "@agent-harness/plugin-projects";

const temp: string[] = [];
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "cp-"));
  temp.push(root);
  const dir = join(root, "repo");
  mkdirSync(dir);
  runGit(["init", "-q", "-b", "main"], dir);
  runGit(["config", "user.name", "t"], dir);
  runGit(["config", "user.email", "t@t"], dir);
  writeFileSync(join(dir, "a.txt"), "one\n");
  runGit(["add", "."], dir);
  runGit(["commit", "-q", "-m", "first"], dir);
  return dir;
}

const refs = (dir: string): string[] => runGit(["for-each-ref", "--format=%(refname)", CHECKPOINT_REF_PREFIX], dir).split("\n").filter(Boolean);

describe("takeCheckpoint", () => {
  test("records modified and untracked files under the hidden ref", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "two\n");
    writeFileSync(join(dir, "new.txt"), "new\n");
    const cp = await takeCheckpoint({ repo: dir, sessionId: "s1", turnId: "t1" });
    expect(cp).toMatchObject({ n: 1, created: true, ref: `${CHECKPOINT_REF_PREFIX}/s1/1` });
    expect(runGit(["rev-parse", cp.ref], dir)).toBe(cp.commit);
    expect(runGit(["show", `${cp.ref}:a.txt`], dir)).toBe("two");
    expect(runGit(["show", `${cp.ref}:new.txt`], dir)).toBe("new");
  });

  test("leaves the index, HEAD, branch and files alone, and no temp index behind", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "two\n");
    writeFileSync(join(dir, "new.txt"), "new\n");
    runGit(["add", "a.txt"], dir);
    const state = (): string[] => [
      runGit(["diff", "--cached", "--name-only"], dir),
      runGit(["status", "--porcelain"], dir),
      runGit(["rev-parse", "HEAD"], dir),
      runGit(["symbolic-ref", "HEAD"], dir),
    ];
    const before = state();
    await takeCheckpoint({ repo: dir, sessionId: "s1", turnId: "t1" });
    expect(state()).toEqual(before);
    expect(readdirSync(join(dir, ".git")).filter((name) => name.startsWith("agha-checkpoint"))).toEqual([]);
  });

  test("is idempotent per turn and numbers the next turn", async () => {
    const dir = repo();
    const first = await takeCheckpoint({ repo: dir, sessionId: "s1", turnId: "t1" });
    const again = await takeCheckpoint({ repo: dir, sessionId: "s1", turnId: "t1" });
    expect(again).toEqual({ ...first, created: false });
    expect(refs(dir)).toHaveLength(1);
    expect((await takeCheckpoint({ repo: dir, sessionId: "s1", turnId: "t2" })).n).toBe(2);
    expect((await listCheckpoints({ repo: dir, sessionId: "s1" })).map((c) => [c.n, c.turnId])).toEqual([[1, "t1"], [2, "t2"]]);
  });

  test("keeps sessions apart and encodes unsafe ids", async () => {
    const dir = repo();
    await takeCheckpoint({ repo: dir, sessionId: "a/b c", turnId: "t 1:x" });
    await takeCheckpoint({ repo: dir, sessionId: "other", turnId: "t1" });
    expect((await listCheckpoints({ repo: dir, sessionId: "a/b c" })).map((c) => c.turnId)).toEqual(["t 1:x"]);
    expect(await listCheckpoints({ repo: dir, sessionId: "other" })).toHaveLength(1);
    expect(refs(dir)).toContain(`${CHECKPOINT_REF_PREFIX}/a%2Fb%20c/1`);
  });

  test.each(["", "x"])("refuses an empty id (%p as session)", async (turnId) => {
    const dir = repo();
    await expect(takeCheckpoint({ repo: dir, sessionId: "", turnId })).rejects.toThrow();
    expect(encodeRefPart("a.b")).toBe("a%2Eb");
  });

  test("works on an unborn branch", async () => {
    const root = mkdtempSync(join(tmpdir(), "cp-"));
    temp.push(root);
    runGit(["init", "-q", "-b", "main"], root);
    writeFileSync(join(root, "f.txt"), "x\n");
    const cp = await takeCheckpoint({ repo: root, sessionId: "s", turnId: "t" });
    expect(runGit(["show", `${cp.ref}:f.txt`], root)).toBe("x");
    expect(existsSync(join(root, ".git", "index"))).toBe(false);
  });
});

test("a timed-out checkpoint scan suppresses queued and new scans only in this checkout", async () => {
  const dir = repo();
  let scans = 0;
  const run = async (args: readonly string[], cwd?: string, options?: IGitAsyncOptions) => {
    if (args[0] === "add") {
      scans++;
      expect(options?.environment?.GIT_INDEX_FILE).toContain("agha-checkpoint-");
      expect(options?.readOnly).toBe(true);
      throw new GitError("scan timeout", [...args], true);
    }
    return await runGitAsync(args, cwd, options);
  };
  const attempt = (sessionId: string) => takeCheckpoint({ repo: dir, sessionId, turnId: "t", run });
  const results = await Promise.allSettled(["a", "b", "c"].map(attempt));
  expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "rejected"]);
  await expect(attempt("d")).rejects.toThrow("paused");
  expect(scans).toBe(1);
  expect((await takeCheckpoint({ repo: repo(), sessionId: "e", turnId: "t" })).created).toBe(true);
});

test("batched checkpoint stats preserve each range including clean and reversed trees", async () => {
  const dir = repo();
  const take = (turnId: string) => takeCheckpoint({ repo: dir, sessionId: "s", turnId });
  const a = await take("a");
  writeFileSync(join(dir, "space name.txt"), "one\ntwo\n");
  const b = await take("b");
  const c = await take("c");
  const stats = await checkpointStats({ repo: dir }, [
    { from: a.commit, to: b.commit },
    { from: b.commit, to: c.commit },
    { from: c.commit, to: a.commit },
  ]);
  expect(stats.get(b.commit)).toEqual([{ path: "space name.txt", status: "added", added: 2, removed: 0 }]);
  expect(stats.get(c.commit) ?? []).toEqual([]);
  expect(stats.get(a.commit)).toEqual([{ path: "space name.txt", status: "deleted", added: 0, removed: 2 }]);
});

describe("checkpointStat", () => {
  test("gives the files and counts and never asks git for the patch", async () => {
    const dir = repo();
    const one = await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t1" });
    writeFileSync(join(dir, "b.txt"), "b1\nb2\n");
    const two = await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t2" });
    const calls: string[][] = [];
    const run = async (args: readonly string[], cwd?: string, options?: IGitAsyncOptions): Promise<string> => { calls.push([...args]); return await runGitAsync(args, cwd, options); };
    const files = await checkpointStat({ repo: dir, from: one.ref, to: two.ref, run });
    expect(files).toEqual([{ path: "b.txt", status: "added", added: 2, removed: 0 }]);
    expect(calls.every((args) => args.includes("--name-status") || args.includes("--numstat"))).toBe(true);
  });
});

describe("checkpointDiff", () => {
  test("shows the change of the second turn only", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "two\n");
    const one = await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t1" });
    writeFileSync(join(dir, "b.txt"), "b1\nb2\n");
    const two = await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t2" });
    const diff = await checkpointDiff({ repo: dir, from: one.ref, to: two.ref });
    expect(diff.files).toEqual([{ path: "b.txt", status: "added", added: 2, removed: 0 }]);
    expect(diff.patch).toContain("+b2");
    expect(diff.patch).not.toContain("a.txt");
  });

  test("filters by path", async () => {
    const dir = repo();
    const one = await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t1" });
    writeFileSync(join(dir, "a.txt"), "two\n");
    writeFileSync(join(dir, "b.txt"), "b\n");
    const two = await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t2" });
    const diff = await checkpointDiff({ repo: dir, from: one.ref, to: two.ref, path: "a.txt" });
    expect(diff.files).toEqual([{ path: "a.txt", status: "modified", added: 1, removed: 1 }]);
  });

  test("a branch switch mid-run lands in the next checkpoint", async () => {
    const dir = repo();
    const one = await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t1" });
    runGit(["checkout", "-q", "-b", "other"], dir);
    writeFileSync(join(dir, "c.txt"), "c\n");
    runGit(["add", "c.txt"], dir);
    runGit(["commit", "-q", "-m", "c"], dir);
    const two = await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t2" });
    expect((await checkpointDiff({ repo: dir, from: one.ref, to: two.ref })).files.map((f) => f.path)).toEqual(["c.txt"]);
    expect(runGit(["rev-parse", `${two.ref}^`], dir)).toBe(runGit(["rev-parse", "other"], dir));
  });
});

test("removeCheckpoints deletes the refs of one session only", async () => {
  const dir = repo();
  await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t1" });
  await takeCheckpoint({ repo: dir, sessionId: "s", turnId: "t2" });
  await takeCheckpoint({ repo: dir, sessionId: "keep", turnId: "t1" });
  expect(await removeCheckpoints({ repo: dir, sessionId: "s" })).toBe(2);
  expect(refs(dir)).toEqual([`${CHECKPOINT_REF_PREFIX}/keep/1`]);
});
