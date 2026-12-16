import { describe, expect, test } from "bun:test";

import { GitError } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";
import { StatusFreshness, countPorcelain, parseLeftRight, readRepoStatus, statusChanged } from "../../packages/host/src/taskfolders/TaskFolderStatus";
import type { TaskFolderRepoStatus, TaskFolderStatus } from "../../packages/host/src/taskfolders/TaskFolderStatus";

// The pure status reader with a fake git: no process, no sleeping.

const lock = (): GitError => new GitError("git status failed: Unable to create '.git/index.lock': File exists.", ["status"]);

interface IFake {
  head?: string | null;
  branch?: string | null;
  porcelain?: string;
  base?: string | null;
  counts?: string | null;
  statusFails?: number;
}

function fakeGit(fake: IFake): { git: GitRunner; calls: string[][] } {
  const calls: string[][] = [];
  let statusFails = fake.statusFails ?? 0;
  const git: GitRunner = (args) => {
    calls.push([...args]);
    const out = (value: string | null | undefined, fallback: string): string => {
      if (value === null) throw new GitError("git failed: nothing", [...args]);
      return value ?? fallback;
    };
    if (args[0] === "rev-parse") return out(fake.head, "abc123");
    if (args[0] === "symbolic-ref") return out(fake.branch, "task/x");
    if (args.includes("status")) {
      if (statusFails > 0) {
        statusFails--;
        throw lock();
      }
      return fake.porcelain ?? "";
    }
    if (args[0] === "config") return out(fake.base, "dev");
    if (args[0] === "rev-list") return out(fake.counts, "1\t3");
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
  return { git, calls };
}

const noSleep = async (): Promise<void> => undefined;

describe("countPorcelain", () => {
  test.each([
    ["clean", "", 0],
    ["modified, untracked", " M a.ts\0?? b.ts\0", 2],
    ["a rename counts once", "R  new.ts\0old.ts\0 M c.ts\0", 2],
  ])("%s", (_name, output, count) => {
    expect(countPorcelain(output)).toBe(count);
  });
});

describe("parseLeftRight", () => {
  test.each([
    ["1\t3", { behind: 1, ahead: 3 }],
    ["0 0", { behind: 0, ahead: 0 }],
    ["junk", null],
  ])("%s", (text, expected) => {
    expect(parseLeftRight(text)).toEqual(expected);
  });
});

describe("readRepoStatus", () => {
  test("reads branch, head, dirty count, base, ahead and behind", async () => {
    const { git, calls } = fakeGit({ porcelain: " M a\0?? b\0" });
    const read = await readRepoStatus("/r", git, { sleep: noSleep });
    expect(read.freshness).toBe(StatusFreshness.Live);
    expect(read.status).toEqual({ repo: "/r", branch: "task/x", headId: "abc123", dirtyCount: 2, ahead: 3, behind: 1, base: "dev" });
    expect(calls.find((call) => call[0] === "rev-list")).toEqual(["rev-list", "--left-right", "--count", "dev...HEAD"]);
  });

  test.each([
    ["no base recorded", { base: null }, { base: null, ahead: null, behind: null }],
    ["base missing", { counts: null }, { base: "dev", ahead: null, behind: null }],
    ["detached HEAD", { branch: null }, { branch: null, base: null, ahead: null, behind: null }],
    ["unborn branch", { head: null }, { headId: null }],
  ] as const)("%s gives null fields", async (_name, fake, expected) => {
    const read = await readRepoStatus("/r", fakeGit(fake).git, { sleep: noSleep });
    expect(read.status).toMatchObject(expected);
  });

  test("a busy index is retried with back-off 50, 100, 200 and then succeeds", async () => {
    const sleeps: number[] = [];
    const read = await readRepoStatus("/r", fakeGit({ statusFails: 2 }).git, { sleep: async (ms) => void sleeps.push(ms) });
    expect(sleeps).toEqual([50, 100]);
    expect(read.freshness).toBe(StatusFreshness.Live);
  });

  test("a busy index after the third retry returns the cached value as cached", async () => {
    const sleeps: number[] = [];
    const cached: TaskFolderRepoStatus = { repo: "/r", branch: "old", headId: "h0", dirtyCount: 9, ahead: null, behind: null, base: null };
    const read = await readRepoStatus("/r", fakeGit({ statusFails: 99 }).git, { sleep: async (ms) => void sleeps.push(ms), cached });
    expect(sleeps).toEqual([50, 100, 200]);
    expect(read).toEqual({ status: cached, freshness: StatusFreshness.Cached });
  });

  test("a busy index with nothing cached throws", async () => {
    await expect(readRepoStatus("/r", fakeGit({ statusFails: 99 }).git, { sleep: noSleep })).rejects.toThrow("index.lock");
  });
});

describe("statusChanged", () => {
  const repo: TaskFolderRepoStatus = { repo: "/r", branch: "b", headId: "h", dirtyCount: 0, ahead: 0, behind: 0, base: "dev" };
  const status = (over: Partial<TaskFolderRepoStatus> = {}, phase: TaskFolderStatus["phase"] = "ready"): TaskFolderStatus => ({
    projectId: "p", name: "n", phase, repos: [{ ...repo, ...over }], freshness: StatusFreshness.Live,
  });
  test.each([
    ["same", status(), false],
    ["branch", status({ branch: "c" }), true],
    ["head", status({ headId: "i" }), true],
    ["dirty", status({ dirtyCount: 1 }), true],
    ["ahead", status({ ahead: 1 }), true],
    ["behind", status({ behind: 1 }), true],
    ["phase", status({}, "removing"), true],
    ["freshness only", { ...status(), freshness: StatusFreshness.Cached }, false],
  ] as const)("%s", (_name, next, changed) => {
    expect(statusChanged(status(), next)).toBe(changed);
  });
  test("first snapshot is a change", () => expect(statusChanged(null, status())).toBe(true));
});
