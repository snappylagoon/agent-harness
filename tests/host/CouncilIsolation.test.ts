import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_NAME, ProjectRepoKind } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { SHARED_NATIVE_WARNING, SHARED_NO_GIT_WARNING, SHARED_OPTION_WARNING, changedFilesOf, memberFolderName, memberIndexOf, memberWorktreePlan, recordCouncilWorktree, releaseCouncilWorktrees } from "@agent-harness/host/CouncilWorktrees";
import { MemberKind, MemberIsolation } from "@agent-harness/plugin-council";
import { runGit } from "@agent-harness/project-git";
import { hostCouncil } from "../../packages/host/src/CouncilBindings";

const caller = { id: "ann" } as unknown as AiCaller;
let base: string;
let main: string;
const trees = ["m0", "m1"].map((name) => ({ name, path: "" }));

const git = (cwd: string, ...args: string[]) => runGit(["-c", "user.email=t@t", "-c", "user.name=t", ...args], cwd);

// A host stub: session "parent" is bound to project p1 with one repo; a child session is bound to its worktree folder.
function hostOf(options: { repoKind?: ProjectRepoKind; bound?: boolean } = {}) {
  const removed: string[] = [];
  const repoKind = options.repoKind ?? ProjectRepoKind.Git;
  const workspaceOf: Record<string, string | null> = { parent: null, c0: "m0", c1: "m1" };
  const uow = {
    sessions: { get: async (id: string) => ({ id, tenant: "t" }) },
    sessionProjects: { listByProject: async () => [], get: async (id: string) => options.bound === false || !(id in workspaceOf) ? null : { projectId: "p1", workspace: workspaceOf[id] } },
    projects: {
      get: async () => ({ id: "p1", name: "P", kind: "coding", rootPath: base }),
      listRepos: async () => [{ id: "r1", name: "api", path: main, kind: repoKind, detected: null }],
    },
  };
  const host = {
    council: hostCouncil,
    withReadEnv: async (work: (env: unknown) => Promise<unknown>) => await work({ uow }),
    removeProjectWorkspace: async (input: { name: string }) => { removed.push(input.name); },
  } as unknown as IHost;
  return { host, removed };
}

const input = (over: Record<string, unknown> = {}) => ({
  runId: "abcdef123456", callId: "abcdef123456:member:1", origin: { sessionId: "parent", timelineId: "tl", turnId: "tu", caller },
  member: { kind: MemberKind.Agent, agentId: "a" }, readOnly: false, ...over,
}) as Parameters<typeof memberWorktreePlan>[1];

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "council-iso-"));
  main = join(base, "api");
  mkdirSync(main);
  git(main, "init", "-q", "-b", "main");
  writeFileSync(join(main, "shared.txt"), "original\n");
  git(main, "add", ".");
  git(main, "commit", "-q", "-m", "init");
  for (const one of trees) {
    one.path = join(base, "workspaces", one.name, "api");
    mkdirSync(join(base, "workspaces", one.name), { recursive: true });
    git(main, "worktree", "add", "-q", "-b", `council-${one.name}`, one.path);
  }
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

test("two members edit one file in their own worktrees and each reply lists its change", async () => {
  const { host } = hostOf();
  writeFileSync(join(trees[0]!.path, "shared.txt"), "from m0\n");
  writeFileSync(join(trees[1]!.path, "shared.txt"), "from m1\n");
  writeFileSync(join(trees[1]!.path, "new.txt"), "new\n");
  expect(await changedFilesOf(host, "c0")).toEqual(["shared.txt"]);
  expect((await changedFilesOf(host, "c1")).sort()).toEqual(["new.txt", "shared.txt"]);
  expect(readFileSync(join(main, "shared.txt"), "utf8")).toBe("original\n");
  expect(readFileSync(join(trees[0]!.path, "shared.txt"), "utf8")).toBe("from m0\n");
});

test.each<[string, Parameters<typeof hostOf>[0], Record<string, unknown>, string | undefined]>([
  ["a workspace without a project", { bound: false }, {}, SHARED_NO_GIT_WARNING],
  ["a project without a git repository", { repoKind: ProjectRepoKind.Folder }, {}, SHARED_NO_GIT_WARNING],
  ["isolation shared", {}, { isolation: MemberIsolation.Shared }, SHARED_OPTION_WARNING],
  ["a native harness", {}, { member: { kind: MemberKind.Agent, agentId: "a", harness: "other" } }, SHARED_NATIVE_WARNING],
  ["a read only member", {}, { readOnly: true }, undefined],
])("%s falls back to the shared workspace", async (_name, world, over, warning) => {
  const plan = await memberWorktreePlan(hostOf(world).host, input(over));
  expect(plan).toEqual(warning === undefined ? { kind: "shared" } : { kind: "shared", warning });
});

test("a writable member of a git project gets a short folder named by run and member", async () => {
  const plan = await memberWorktreePlan(hostOf().host, input({ member: { kind: MemberKind.Agent, agentId: "a", harness: HARNESS_NAME } }));
  expect(plan).toEqual({ kind: "worktree", projectId: "p1", folder: "council-abcdef12-m1" });
  expect([memberIndexOf("r:member:7"), memberIndexOf(undefined), memberFolderName("run/../x", 2)]).toEqual([7, 0, "council-runx-m2"]);
});

test("release removes the created folders once, and never one it did not create", async () => {
  const { host, removed } = hostOf();
  recordCouncilWorktree("run-a", caller, "p1", "council-run-a-m0");
  recordCouncilWorktree("run-a", caller, "p1", "council-run-a-m1");
  await releaseCouncilWorktrees(host, "run-a");
  await releaseCouncilWorktrees(host, "run-a");
  await releaseCouncilWorktrees(host, "run-never-recorded");
  expect(removed).toEqual(["council-run-a-m0", "council-run-a-m1"]);
  expect(existsSync(join(base, "workspaces", "m0"))).toBe(true);
});

test("release goes on when one removal fails", async () => {
  const { host, removed } = hostOf();
  const failing = { ...host, removeProjectWorkspace: async (one: { name: string }) => { if (one.name.endsWith("m0")) throw new Error("gone"); removed.push(one.name); } } as unknown as IHost;
  recordCouncilWorktree("run-b", caller, "p1", "b-m0");
  recordCouncilWorktree("run-b", caller, "p1", "b-m1");
  await releaseCouncilWorktrees(failing, "run-b");
  expect(removed).toEqual(["b-m1"]);
});
