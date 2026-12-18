import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { branchesList, branchesSwitch } from "@agent-harness/host/methods/Branches";
import type { BranchesHost } from "@agent-harness/host/methods/Branches";
import { runGit } from "@agent-harness/plugin-projects";

// `sessions.branches.list` and `sessions.branches.switch`: the host side, over real temp git repos (no network).

setDefaultTimeout(60_000);

const ann = AiCallerSchema.parse({ id: "ann" });
let base: string;
let host: IHost;
let sessionId: string;
/** The folders the fake session reaches; each test sets it. */
let folders: string[] = [];
let running = false;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "branches-"));
  host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${base.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  sessionId = (await host.createSession({ caller: ann })).session.id;
}, 60_000);

afterAll(async () => {
  await host.dispose();
  try {
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // left for the OS
  }
});

const seen: { type: string; data: Record<string, unknown> }[] = [];
const fake = (): BranchesHost => ({
  tenant: host.tenant,
  withEnv: (work) => host.withEnv(work),
  bus: async () => {
    const bus = await host.bus();
    return { ...bus, publish: async (event: never) => { seen.push(event); return await bus.publish(event); } } as never;
  },
  listTurns: async (input) => (running ? ({ items: [{ state: "running" }] } as never) : await host.listTurns(input)),
  sessionGitFolders: async () => folders,
});
const call = (extra: object = {}) => ({ caller: ann, get sessionId() { return sessionId; }, ...extra });
const git = (dir: string, ...args: string[]): string => runGit(args, dir);

/** A repo on `main` with branches `dev` and `feat/x`, one tracked file. */
function repo(name = "r"): string {
  const dir = join(mkdtempSync(join(base, "r-")), name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [key, value] of [["core.autocrlf", "false"], ["user.name", "t"], ["user.email", "t@t"]] as const) {
    git(dir, "config", key, value);
  }
  writeFileSync(join(dir, "a.txt"), "a0\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "branch", "dev");
  git(dir, "branch", "feat/x");
  return dir;
}

const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (error) {
    return (error as { code: string }).code;
  }
  return "none";
};

describe("sessions.branches.list", () => {
  test("marks the current branch and the branch another worktree holds", async () => {
    const dir = repo();
    const other = join(mkdtempSync(join(base, "w-")), "wt");
    git(dir, "worktree", "add", "-q", other, "dev");
    folders = [dir];
    const { repos } = await branchesList(fake(), call());
    expect(repos).toHaveLength(1);
    expect(repos[0]).toMatchObject({ path: dir, current: "main", dirty: false });
    const byName = Object.fromEntries(repos[0]!.branches.map((one) => [one.name, one]));
    expect(byName["main"]).toEqual({ name: "main", current: true, checkedOutIn: null });
    expect(byName["feat/x"]).toEqual({ name: "feat/x", current: false, checkedOutIn: null });
    expect(byName["dev"]!.current).toBe(false);
    expect(byName["dev"]!.checkedOutIn?.replaceAll("\\", "/").toLowerCase()).toBe(other.replaceAll("\\", "/").toLowerCase());
  });

  test("a folder that is not a repo is left out; a detached head has no current branch; a tracked change is dirty", async () => {
    const plain = mkdtempSync(join(base, "p-"));
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "changed\n");
    const detached = repo("d");
    git(detached, "checkout", "-q", "--detach");
    folders = [plain, dir, detached];
    const { repos } = await branchesList(fake(), call());
    expect(repos.map((one) => [one.path, one.current, one.dirty])).toEqual([[dir, "main", true], [detached, null, false]]);
  });
});

describe("sessions.branches.switch", () => {
  test("switches, tells the bus, and an untracked file does not stop it", async () => {
    const dir = repo();
    writeFileSync(join(dir, "new.txt"), "untracked\n");
    folders = [dir];
    seen.length = 0;
    const out = await branchesSwitch(fake(), call({ repo: dir, branch: "dev" }));
    expect(out.current).toBe("dev");
    expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("dev");
    expect(seen.map((event) => [event.type, event.data["from"], event.data["to"]])).toEqual([["session.branch_switched", "main", "dev"]]);
  });

  test("the branch already checked out is a no-op", async () => {
    const dir = repo();
    folders = [dir];
    seen.length = 0;
    expect((await branchesSwitch(fake(), call({ repo: dir, branch: "main" }))).current).toBe("main");
    expect(seen).toHaveLength(0);
  });

  test.each([
    ["a dirty tree", AiErrorCode.WorkingTreeDirty, (dir: string) => writeFileSync(join(dir, "a.txt"), "dirty\n"), "dev"],
    ["an unknown branch", AiErrorCode.BranchNotFound, () => undefined, "nope"],
    ["a remote-looking name that is not local", AiErrorCode.BranchNotFound, () => undefined, "origin/main"],
  ] as const)("refused: %s", async (_name, code, prepare, branch) => {
    const dir = repo();
    prepare(dir);
    folders = [dir];
    expect(await refusal(branchesSwitch(fake(), call({ repo: dir, branch })))).toBe(code);
    expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  test("refused: a branch another worktree holds", async () => {
    const dir = repo();
    git(dir, "worktree", "add", "-q", join(mkdtempSync(join(base, "w-")), "wt"), "dev");
    folders = [dir];
    expect(await refusal(branchesSwitch(fake(), call({ repo: dir, branch: "dev" })))).toBe(AiErrorCode.BranchCheckedOutElsewhere);
  });

  test("refused: a path that is not one of the session's folders", async () => {
    const dir = repo();
    const foreign = repo("f");
    folders = [dir];
    expect(await refusal(branchesSwitch(fake(), call({ repo: foreign, branch: "dev" })))).toBe(AiErrorCode.InvalidInput);
    expect(git(foreign, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  test("refused: while a turn of the session runs", async () => {
    const dir = repo();
    folders = [dir];
    running = true;
    try {
      expect(await refusal(branchesSwitch(fake(), call({ repo: dir, branch: "dev" })))).toBe(AiErrorCode.SwitchBusy);
    } finally {
      running = false;
    }
    expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });
});
