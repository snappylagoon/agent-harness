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
import { GitPriority, runGit } from "@agent-harness/plugin-projects";


setDefaultTimeout(60_000);

const ann = AiCallerSchema.parse({ id: "ann" });
let base: string;
let host: IHost;
let sessionId: string;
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
const call = <T extends object = {}>(extra: T = {} as T) => ({ caller: ann, get sessionId() { return sessionId; }, ...extra });
const git = (dir: string, ...args: string[]): string => runGit(args, dir);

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
  test("every git read of the request is Interactive", async () => {
    folders = [repo()];
    const seenTiers = new Set<unknown>();
    const run = (args: readonly string[], cwd?: string, options?: { priority?: GitPriority }): string => {
      seenTiers.add(options?.priority);
      return runGit(args, cwd);
    };
    await branchesList(fake(), call({ run }));
    expect(seenTiers).toEqual(new Set([GitPriority.Interactive]));
  });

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

describe("Host.sessionGitFolders (the real host, a real project)", () => {
  const norm = (paths: readonly string[]): string[] => paths.map((path) => path.replaceAll("\\", "/").toLowerCase());
  const initRoot = (root: string): void => {
    git(root, "init", "-q", "-b", "trunk");
    for (const [key, value] of [["user.name", "t"], ["user.email", "t@t"]] as const) git(root, "config", key, value);
    git(root, "commit", "-q", "--allow-empty", "-m", "init");
    git(root, "branch", "dev");
  };

  test.each([
    ["root without a repo of its own, one linked repo", false, true, (_root: string, linked: string) => [linked]],
    ["root is a git repo, no linked repo", true, false, (root: string) => [root]],
    ["root is a git repo and a linked repo: root first", true, true, (root: string, linked: string) => [root, linked]],
    ["root is no repo, no linked repo: none", false, false, () => []],
  ] as const)("a session in the project root: %s", async (_name, rootRepo, linkedRepo, expected) => {
    const linked = repo("app");
    const project = await host.createProject({ caller: ann, name: `Shop ${_name}`, repos: linkedRepo ? [linked] : [] });
    if (rootRepo) initRoot(project.project.rootPath);
    const id = (await host.createSession({ caller: ann, project: project.project.id })).session.id;
    expect(norm(await host.sessionGitFolders(id))).toEqual(norm(expected(project.project.rootPath, linked)));
  });

  test("the root repo is listed with its branch and switched under the same rules", async () => {
    const project = await host.createProject({ caller: ann, name: "Root branches", repos: [] });
    const root = project.project.rootPath;
    initRoot(root);
    const id = (await host.createSession({ caller: ann, project: project.project.id })).session.id;
    const listed = await host.branchesList({ caller: ann, sessionId: id });
    expect(listed.repos.map((one) => [norm([one.path])[0], one.current])).toEqual([[norm([root])[0], "trunk"]]);
    expect((await host.branchesSwitch({ caller: ann, sessionId: id, repo: root, branch: "dev" })).current).toBe("dev");
    writeFileSync(join(root, "t.txt"), "x\n");
    git(root, "add", "t.txt");
    expect(await refusal(host.branchesSwitch({ caller: ann, sessionId: id, repo: root, branch: "trunk" }))).toBe(AiErrorCode.WorkingTreeDirty);
    expect(await refusal(host.branchesSwitch({ caller: ann, sessionId: id, repo: join(root, "elsewhere"), branch: "trunk" }))).toBe(AiErrorCode.InvalidInput);
  });

  test("a session in a task folder keeps the task folder worktree, not the root", async () => {
    const linked = repo("app");
    const project = await host.createProject({ caller: ann, name: "Task folder", repos: [linked] });
    initRoot(project.project.rootPath);
    await host.createProjectWorkspace({ caller: ann, projectId: project.project.id, name: "fix-1" });
    const id = (await host.createSession({ caller: ann, project: project.project.id, workspace: "fix-1" })).session.id;
    const folders = norm(await host.sessionGitFolders(id));
    expect(folders).toHaveLength(1);
    expect(folders[0]).toContain("fix-1");
    expect(folders[0]).not.toBe(norm([linked])[0]);
  });

  test("Git history reads commits reachable from the session worktree's HEAD", async () => {
    const linked = repo("app");
    const project = await host.createProject({ caller: ann, name: "History workspace", repos: [linked] });
    const workspace = await host.createProjectWorkspace({ caller: ann, projectId: project.project.id, name: "audit", branch: "review/audit" });
    const path = workspace.repos[0]!.path;
    git(path, "commit", "-q", "--allow-empty", "-m", "Review workspace");
    git(linked, "commit", "-q", "--allow-empty", "-m", "Root only");
    const { session } = await host.createSession({ caller: ann, project: project.project.id, workspace: "audit" });
    const { repos } = await host.branchesHistory({ caller: ann, sessionId: session.id });
    expect(repos).toHaveLength(1);
    expect(repos[0]).toMatchObject({ branch: "review/audit", commits: [
      { subject: "Review workspace", parentIds: [git(path, "rev-parse", "HEAD^")] },
      { subject: "init", parentIds: [] },
    ] });
  });
});

describe("projects.branches.list and projects.branches.switch", () => {
  const norm = (path: string): string => path.replaceAll("\\", "/").toLowerCase();

  test("lists and switches branches on a project root repo and on a task folder", async () => {
    const linked = repo("app");
    const project = await host.createProject({ caller: ann, name: "Project branches", repos: [linked] });
    const listedRoot = await host.projectBranchesList({ caller: ann, projectId: project.project.id });
    expect(listedRoot.repos.map((one) => [norm(one.path), one.current])).toEqual([[norm(linked), "main"]]);
    expect((await host.projectBranchesSwitch({ caller: ann, projectId: project.project.id, repo: linked, branch: "dev" })).current).toBe("dev");
    expect(git(linked, "symbolic-ref", "--short", "HEAD")).toBe("dev");

    await host.createProjectWorkspace({ caller: ann, projectId: project.project.id, name: "fix-2" });
    const listedWs = await host.projectBranchesList({ caller: ann, projectId: project.project.id, workspace: "fix-2" });
    expect(listedWs.repos).toHaveLength(1);
    const wtPath = listedWs.repos[0]!.path;
    expect(norm(wtPath)).toContain("fix-2");
    expect((await host.projectBranchesSwitch({ caller: ann, projectId: project.project.id, workspace: "fix-2", repo: wtPath, branch: "feat/x" })).current).toBe("feat/x");
    expect(git(wtPath, "symbolic-ref", "--short", "HEAD")).toBe("feat/x");
    expect(git(linked, "symbolic-ref", "--short", "HEAD")).toBe("dev");
  });

  test("projects.branches.history reads the commits of the project root repo and of a task folder", async () => {
    const linked = repo("app");
    const project = await host.createProject({ caller: ann, name: "Project history", repos: [linked] });
    git(linked, "commit", "-q", "--allow-empty", "-m", "Root only");
    const root = await host.projectBranchesHistory({ caller: ann, projectId: project.project.id });
    expect(root.repos.map((one) => [norm(one.path), one.branch, one.commits.map((c) => c.subject)])).toEqual([[norm(linked), "main", ["Root only", "init"]]]);
    const workspace = await host.createProjectWorkspace({ caller: ann, projectId: project.project.id, name: "audit-2", branch: "review/audit-2" });
    git(workspace.repos[0]!.path, "commit", "-q", "--allow-empty", "-m", "Task only");
    const task = await host.projectBranchesHistory({ caller: ann, projectId: project.project.id, workspace: "audit-2" });
    expect(task.repos).toHaveLength(1);
    expect(task.repos[0]).toMatchObject({ branch: "review/audit-2", commits: [{ subject: "Task only", parentIds: [expect.any(String)] }, { subject: "Root only" }, { subject: "init" }] });
  });

  test.each([
    ["unknown task folder", () => host.projectBranchesList({ caller: ann, projectId: "project-branches-refusals", workspace: "nope" }), AiErrorCode.WorktreeNotFound],
    ["invalid task folder name", () => host.projectBranchesList({ caller: ann, projectId: "project-branches-refusals", workspace: "../escape" }), AiErrorCode.WorkspaceNameInvalid],
    ["history of an unknown task folder", () => host.projectBranchesHistory({ caller: ann, projectId: "project-branches-refusals", workspace: "nope" }), AiErrorCode.WorktreeNotFound],
    ["history with an invalid task folder name", () => host.projectBranchesHistory({ caller: ann, projectId: "project-branches-refusals", workspace: "../escape" }), AiErrorCode.WorkspaceNameInvalid],
    ["foreign repo path", () => host.projectBranchesSwitch({ caller: ann, projectId: "project-branches-refusals", repo: repo("foreign"), branch: "dev" }), AiErrorCode.InvalidInput],
  ] as const)("refused: %s", async (_name, runCall, code) => {
    const linked = repo("app");
    try {
      await host.createProject({ caller: ann, name: "Project branches refusals", repos: [linked] });
    } catch {
    }
    expect(await refusal(runCall())).toBe(code);
  });
});
