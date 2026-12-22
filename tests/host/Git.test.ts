import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { gitCommit, gitCommitMessage, gitCreateBranch, gitDiff, gitDiscard, gitStage, gitStatus, gitSync, gitUnstage } from "@agent-harness/host/methods/Git";
import type { GitHost } from "@agent-harness/host/methods/Git";
import { runGit } from "@agent-harness/plugin-projects";


setDefaultTimeout(60_000);

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
let base: string;
let host: IHost;
let sessionId: string;
let folders: string[] = [];
let running = false;
const seen: { type: string; data: Record<string, unknown> }[] = [];

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), "gitm-"));
  host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${base.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    projects: join(base, "projects-base"),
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
  }
});

const noModels = { catalogue: { providers: async () => [], providerModels: async () => [] } };
const fake = (): GitHost => ({
  tenant: host.tenant,
  withEnv: (work) => host.withEnv(work),
  bus: async () => {
    const bus = await host.bus();
    return { ...bus, publish: async (event: never) => { seen.push(event); return await bus.publish(event); } } as never;
  },
  listTurns: async (input) => (running ? ({ items: [{ state: "running" }] } as never) : await host.listTurns(input)),
  getProject: (input) => host.getProject(input),
  client: noModels as never,
  sessionGitFolders: async () => folders,
});
const call = (extra: object = {}): never => ({ caller: ann, target: { get sessionId() { return sessionId; } }, ...extra }) as never;
const git = (dir: string, ...args: string[]): string => runGit(args, dir);

function repo(): string {
  const dir = join(mkdtempSync(join(base, "r-")), "r");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [key, value] of [["core.autocrlf", "false"], ["user.name", "t"], ["user.email", "t@t"]] as const) git(dir, "config", key, value);
  writeFileSync(join(dir, "a.txt"), "a0\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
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


describe("git.* active-turn guard", () => {
  test.each([
    ["git.stage", (dir: string) => gitStage(fake(), call({ repo: dir }))],
    ["git.unstage", (dir: string) => gitUnstage(fake(), call({ repo: dir }))],
    ["git.discard", (dir: string) => gitDiscard(fake(), call({ repo: dir, paths: ["a.txt"] }))],
    ["git.commit", (dir: string) => gitCommit(fake(), call({ repo: dir, message: "m", stageAll: true }))],
    ["git.sync pull", (dir: string) => gitSync(fake(), call({ repo: dir, action: "pull" }))],
    ["git.branches.create with checkout", (dir: string) => gitCreateBranch(fake(), call({ repo: dir, name: "feat/x" }))],
  ])("%s is refused turn_in_progress while a turn runs and changes nothing", async (_name, run) => {
    const dir = repo();
    writeFileSync(join(dir, "n.txt"), "n\n");
    folders = [dir];
    running = true;
    try {
      expect(await refusal(run(dir))).toBe(AiErrorCode.TurnInProgress);
    } finally {
      running = false;
    }
    expect(git(dir, "status", "--porcelain")).toBe("?? n.txt");
    expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  test("a fetch, a push-free read and a branch created without checkout still run during a turn", async () => {
    const dir = repo();
    folders = [dir];
    running = true;
    try {
      expect((await gitStatus(fake(), call())).repos).toHaveLength(1);
      expect((await gitCreateBranch(fake(), call({ repo: dir, name: "side", checkout: false }))).branch).toBe("main");
    } finally {
      running = false;
    }
    expect(git(dir, "branch", "--list", "side")).toContain("side");
  });
});

describe("git.* access", () => {
  test("a caller who may not use the session is refused", async () => {
    const dir = repo();
    folders = [dir];
    expect(await refusal(gitStatus(fake(), { ...(call() as object), caller: bob } as never))).toMatch(/^session_(forbidden|not_found)$/);
    expect(await refusal(gitStage(fake(), { ...(call({ repo: dir }) as object), caller: bob } as never))).toMatch(/^session_(forbidden|not_found)$/);
  });

  test.each([
    ["git.status", (foreign: string) => gitStatus(fake(), call({ repo: foreign }))],
    ["git.diff", (foreign: string) => gitDiff(fake(), call({ repo: foreign, scope: "all" }))],
    ["git.stage", (foreign: string) => gitStage(fake(), call({ repo: foreign }))],
    ["git.commit_message", (foreign: string) => gitCommitMessage(fake(), call({ repo: foreign }))],
  ])("%s refuses a repo outside the folders of the target", async (_name, run) => {
    folders = [repo()];
    expect(await refusal(run(repo()))).toBe(AiErrorCode.InvalidInput);
  });
});

describe("git.* on a real repo", () => {
  test("stage, commit and discard change the tree, answer its status and say so on the bus", async () => {
    const dir = repo();
    folders = [dir];
    writeFileSync(join(dir, "a.txt"), "a0\na1\n");
    writeFileSync(join(dir, "n.txt"), "n\n");
    const first = (await gitStatus(fake(), call())).repos[0]!;
    expect(first.state).toBe("dirty");
    expect(first.files.map((file) => [file.path, file.stagedStatus, file.unstagedStatus])).toEqual([["a.txt", null, "modified"], ["n.txt", null, "untracked"]]);

    seen.length = 0;
    const staged = await gitStage(fake(), call({ repo: dir, paths: ["a.txt"] }));
    expect(staged.files.find((file) => file.path === "a.txt")?.stagedStatus).toBe("modified");
    expect(seen.map((event) => event.type)).toEqual([EventType.GitWorkingTreeChanged]);
    expect(seen[0]!.data).toMatchObject({ repo: dir, session_id: sessionId, tenant: host.tenant });

    const diff = await gitDiff(fake(), call({ repo: dir, scope: "staged" }));
    expect(diff.files.map((file) => [file.path, file.added])).toEqual([["a.txt", 1]]);

    expect(await refusal(gitCommit(fake(), call({ repo: dir, message: "  " })))).toBe(AiErrorCode.InvalidInput);
    const done = await gitCommit(fake(), call({ repo: dir, message: "add a1" }));
    expect(done.subject).toBe("add a1");
    expect(done.status.files.map((file) => file.path)).toEqual(["n.txt"]);
    expect(await refusal(gitCommit(fake(), call({ repo: dir, message: "again" })))).toBe(AiErrorCode.NothingToCommit);

    expect(await refusal(gitDiscard(fake(), call({ repo: dir, paths: ["../escape"] })))).toBe(AiErrorCode.InvalidInput);
    const cleaned = await gitDiscard(fake(), call({ repo: dir, paths: ["n.txt"], includeUntracked: true }));
    expect(cleaned.state).toBe("clean");
    expect(existsSync(join(dir, "n.txt"))).toBe(false);
  });

  test("git.commit_message answers no_model_configured when the host has no model, and nothing_to_commit without a diff", async () => {
    const dir = repo();
    folders = [dir];
    expect(await refusal(gitCommitMessage(fake(), call({ repo: dir })))).toBe(AiErrorCode.NothingToCommit);
    writeFileSync(join(dir, "a.txt"), "changed\n");
    git(dir, "add", "a.txt");
    expect(await refusal(gitCommitMessage(fake(), call({ repo: dir })))).toBe(AiErrorCode.NoModelConfigured);
  });

  test("git.branches.create switches to the new branch and says so as a session.branch_switched event", async () => {
    const dir = repo();
    folders = [dir];
    seen.length = 0;
    expect((await gitCreateBranch(fake(), call({ repo: dir, name: "feat/new" }))).branch).toBe("feat/new");
    expect(seen.map((event) => [event.type, event.data["from"], event.data["to"]])).toEqual([[EventType.SessionBranchSwitched, "main", "feat/new"]]);
    expect(await refusal(gitCreateBranch(fake(), call({ repo: dir, name: "bad..name" })))).toBe(AiErrorCode.InvalidInput);
  });
});
