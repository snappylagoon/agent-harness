import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HookDispatcher } from "@agent-harness/agent";
import { AiErrorCode, TaskFolderPhase } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { normalizePath, runGit } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { newSessionProject } from "@agent-harness/sessions/records/index";
import { ProjectService } from "@agent-harness/sessions/services/Projects";
import { ProjectWorkspaceService } from "@agent-harness/sessions/services/ProjectWorkspaces";
import { MemorySetupApprovalStore, setupHash, SetupState } from "@agent-harness/sessions/services/SetupApprovals";
import type { ISetupApprovalStore } from "@agent-harness/sessions/services/SetupApprovals";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";
import { fresh, seedSession } from "../db/support";

setDefaultTimeout(30_000);

const ann: AiCaller = { id: "ann", name: null, kind: "user" };

const temp: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "pws-"));
  temp.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

let template: string | null = null;
function gitRepo(name: string): string {
  if (template === null) {
    template = join(scratch(), "template");
    mkdirSync(template);
    runGit(["init", "-q", "-b", "main"], template);
    runGit(["config", "user.name", "t"], template);
    runGit(["config", "user.email", "t@t"], template);
    runGit(["commit", "-q", "--allow-empty", "-m", "first"], template);
  }
  const dir = join(scratch(), name);
  cpSync(template, dir, { recursive: true });
  return dir;
}

const code = async (work: Promise<unknown>): Promise<string | null> => await work.then(() => null, (error: { code?: string }) => error.code ?? "?");

type Seen = { event: string; payload: Record<string, unknown> };

function held(uow: ISessionUnitOfWork, hold: Promise<void>): ISessionUnitOfWork {
  let first = true;
  const projects = new Proxy(uow.projects, {
    get: (target, key) =>
      key === "listRepos"
        ? async (id: string) => {
            if (first) {
              first = false;
              await hold;
            }
            return target.listRepos(id);
          }
        : Reflect.get(target, key),
  });
  return new Proxy(uow, { get: (target, key) => (key === "projects" ? projects : Reflect.get(target, key)) });
}

async function world(repoNames: readonly string[], options: { repoPaths?: readonly string[]; approvals?: ISetupApprovalStore; hold?: Promise<void>; platform?: NodeJS.Platform; onGit?: (args: readonly string[]) => void } = {}) {
  const failAt: { repo: string | null } = { repo: null };
  const onGitFail = { on: false };
  const gitCalls: string[] = [];
  const runGitFake: GitRunner = (args, cwd, opts) => {
    if (args[0] === "worktree" && (args[1] === "add" || args[1] === "remove")) gitCalls.push(`${args[1]} ${cwd?.split(/[\\/]/).pop()}`);
    options.onGit?.(args);
    if (onGitFail.on && args[0] === "worktree" && args[1] === "list") throw new Error("git exploded\nmore");
    if (failAt.repo !== null && args[0] === "worktree" && args[1] === "add" && cwd?.endsWith(failAt.repo) === true) throw new Error("boom");
    return runGit(args, cwd, opts);
  };
  const { uow, clock } = fresh();
  const base = join(scratch(), "projects");
  const access = new OwnerOnly("default");
  const projects = new ProjectService({ uow, clock, base, tenant: "default", access });
  const folder = join(scratch(), "plain");
  mkdirSync(folder);
  const paths = options.repoPaths ?? repoNames.map((name) => (name === "plain" ? folder : gitRepo(name)));
  const { project } = await projects.create(ann, { name: "Demo", repos: paths });
  const seen: Seen[] = [];
  const hooks = { size: 1, emit: (event: string, payload: Record<string, unknown>) => void seen.push({ event, payload }) } as unknown as HookDispatcher;
  const service = new ProjectWorkspaceService({ uow: options.hold === undefined ? uow : held(uow, options.hold), access, tenant: "default", projects, clock, hooks, approvals: options.approvals ?? null, runGit: runGitFake, platform: options.platform });
  return { service, uow, project, seen, failAt, gitCalls, paths, onGitFail };
}

describe("create rolls back what it made", () => {
  const failing = async (work: Promise<unknown>): Promise<string> => await work.then(() => "", (error: Error) => error.message);

  test.each([["a"], ["b"], ["c"]])("a failure at repo %s leaves nothing this call made and names the repo", async (failed) => {
    const { service, project, failAt, seen } = await world(["a", "plain", "b", "c"]);
    failAt.repo = failed;
    const root = join(project.rootPath, "workspaces", "t1");
    expect(await failing(service.create(ann, project.id, { name: "t1" }))).toContain(`repo '${failed}' failed`);
    expect(existsSync(root)).toBe(false);
    const created = seen.filter((one) => one.event === "worktree_create").length;
    expect(seen.filter((one) => one.event === "worktree_remove")).toHaveLength(created);
  });

  test("a folder that existed before is kept, and a worktree already there is not removed", async () => {
    const { service, project, failAt } = await world(["a", "b"]);
    const root = join(project.rootPath, "workspaces", "t1");
    await service.create(ann, project.id, { name: "t1", repos: ["a"] });
    failAt.repo = "b";
    expect(await failing(service.create(ann, project.id, { name: "t1" }))).toContain("repo 'b' failed");
    expect(existsSync(join(root, "a"))).toBe(true);
    expect(existsSync(join(root, "b"))).toBe(false);
    expect(existsSync(root)).toBe(true);
  });

  test("a retry after a rollback creates everything", async () => {
    const { service, project, failAt } = await world(["a", "plain", "b"]);
    failAt.repo = "b";
    await failing(service.create(ann, project.id, { name: "t1" }));
    failAt.repo = null;
    const made = await service.create(ann, project.id, { name: "t1" });
    expect(made.repos.map((repo) => repo.created)).toEqual([true, true, true]);
  });
});

describe("listExternal", () => {
  test.each(["outside", "under workspaces"] as const)("shows an untracked worktree %s without duplicating managed worktrees", async (location) => {
    const { service, project, paths } = await world(["a"]);
    await service.create(ann, project.id, { name: "t1" });
    const outside = location === "outside" ? join(scratch(), "outside") : join(project.rootPath, "workspaces", "t1", "other-checkout");
    runGit(["worktree", "add", "-q", "-b", "ext", outside], paths[0]);
    const { external, warnings } = await service.listExternal(ann, project.id);
    expect(external).toHaveLength(1);
    expect(external[0]).toMatchObject({ repo: "a", branch: "ext", detached: false, locked: false, prunable: false });
    expect(normalizePath(external[0]?.path ?? "")).toBe(normalizePath(outside));
    expect(warnings).toEqual([]);
  });

  test("a project folder that is a linked worktree: the main checkout and the other worktrees show, the start worktree too", async () => {
    const main = gitRepo("main-repo");
    const start = join(scratch(), "start");
    const other = join(scratch(), "other");
    runGit(["worktree", "add", "-q", "-b", "s1", start], main);
    runGit(["worktree", "add", "-q", "-b", "o1", other], main);
    const { service, project } = await world([], { repoPaths: [start] });
    const { external } = await service.listExternal(ann, project.id);
    const byPath = (path: string) => external.find((row) => normalizePath(row.path) === normalizePath(path));
    expect(byPath(main)).toMatchObject({ main: true, branch: "main" });
    expect(byPath(other)).toMatchObject({ main: false, branch: "o1" });
    expect(byPath(start)).toMatchObject({ main: false, branch: "s1" });
    expect(external).toHaveLength(3);
  });

  test("a stored git root that is gone is probed again, the list works and the new root is stored", async () => {
    const { service, project, uow, paths } = await world(["a"]);
    const [repo] = await uow.projects.listRepos(project.id);
    await uow.projects.updateRepo({ ...repo!, detected: { ...repo!.detected!, gitRoot: join(scratch(), "no-such-folder") } });
    runGit(["worktree", "add", "-q", "-b", "ext", join(scratch(), "o")], paths[0]);
    const { external, warnings } = await service.listExternal(ann, project.id);
    expect(warnings).toEqual([]);
    expect(external.map((row) => row.branch)).toEqual(["ext"]);
    const [after] = await uow.projects.listRepos(project.id);
    expect(normalizePath(after!.detected!.gitRoot)).toBe(normalizePath(paths[0]!));
  });

  test("a bare repository recorded as a folder lists its worktrees; a plain folder lists none and warns of nothing", async () => {
    const source = gitRepo("source");
    const bare = join(scratch(), "bare.git");
    runGit(["clone", "-q", "--bare", source, bare]);
    runGit(["worktree", "add", "-q", "-b", "bw", join(scratch(), "bw")], bare);
    const layout = join(scratch(), "layout");
    mkdirSync(layout);
    runGit(["clone", "-q", "--bare", source, join(layout, ".bare")]);
    writeFileSync(join(layout, ".git"), "gitdir: ./.bare\n");
    runGit(["worktree", "add", "-q", join(layout, "wt"), "main"], layout);
    const plain = join(scratch(), "plain-folder");
    mkdirSync(plain);
    const { service, project } = await world([], { repoPaths: [bare, layout, plain] });
    const { external, warnings } = await service.listExternal(ann, project.id);
    expect(warnings).toEqual([]);
    expect(external.map((row) => [row.repo, row.main, row.bare])).toEqual([["bare.git", false, false], ["layout", true, true], ["layout", false, false]]);
  });

  test("a folder in workspaces/ that holds no git worktree does not break list and is not read as a worktree", async () => {
    const { service, project } = await world(["a"]);
    mkdirSync(join(project.rootPath, "workspaces", "t1", "a"), { recursive: true });
    const [state] = await service.list(ann, project.id);
    expect(state?.name).toBe("t1");
    expect(state?.repos).toMatchObject([{ name: "a", present: true, branch: null, worktrees: {}, dirty: false }]);
  });

  test("a repo whose git call fails gives one warning and no rows", async () => {
    const { service, project, onGitFail } = await world(["a"]);
    onGitFail.on = true;
    const { external, warnings } = await service.listExternal(ann, project.id);
    expect(external).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toStartWith("repo a: ");
  });

  test("a repo whose git call fails does not fail list: the task folder is listed, with no worktrees", async () => {
    const { service, project, onGitFail } = await world(["a"]);
    await service.create(ann, project.id, { name: "t1" });
    onGitFail.on = true;
    const [state] = await service.list(ann, project.id);
    expect(state).toMatchObject({ name: "t1", repos: [{ name: "a", present: true, branch: "t1", worktrees: {} }] });
  });
});

describe("create", () => {
  test("one repo: a plain worktree, and a second call creates nothing", async () => {
    const { service, project, seen } = await world(["a"]);
    const first = await service.create(ann, project.id, { name: "Fix login" });
    expect(first.repos).toMatchObject([{ name: "a", mode: "worktree", created: true, branch: "Fix-login", setup: { state: "none", command: null, hash: null } }]);
    expect(existsSync(first.repos[0]?.path ?? "")).toBe(true);
    const second = await service.create(ann, project.id, { name: "Fix login" });
    expect(second.repos[0]?.created).toBe(false);
    expect(seen.map((one) => one.event)).toEqual(["worktree_create"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.payload).toMatchObject({ project_id: project.id, repo: "a", branch: "Fix-login" });
  });

  test("two git repos and a folder repo: a worktree each and a link", async () => {
    const { service, project } = await world(["a", "b", "plain"]);
    const made = await service.create(ann, project.id, { name: "t1" });
    expect(made.repos.map((repo) => [repo.name, repo.mode === "worktree" ? "worktree" : "link"])).toEqual([["a", "worktree"], ["b", "worktree"], ["plain", "link"]]);
    const skipped = await service.create(ann, project.id, { name: "t2", includeFolders: false });
    expect(skipped.repos.find((repo) => repo.name === "plain")?.mode).toBe("skipped");
  });

  test("a name with a separator or '..' is refused", async () => {
    const { service, project } = await world(["a"]);
    for (const name of ["", "a/b", "..", "x\\y"]) {
      expect(await code(service.create(ann, project.id, { name }))).toBe(AiErrorCode.WorkspaceNameInvalid);
    }
  });

  const setupOf = async (approvals: ISetupApprovalStore | null, input: { setup?: string; hooks?: Record<string, string> }) => {
    const one = await world(["a"], approvals === null ? {} : { approvals });
    return (await one.service.create(ann, one.project.id, { name: "t", ...input })).repos[0]?.setup;
  };

  test.each([
    ["no store", null, { setup: "npm i" }, { state: SetupState.Refused, command: "npm i", hash: null }],
    ["an empty command", new MemorySetupApprovalStore(), { setup: "  " }, { state: SetupState.Refused, command: null, hash: null }],
    ["no approval", new MemorySetupApprovalStore(), { hooks: { a: "make" } }, { state: SetupState.NeedsApproval, command: "make", hash: setupHash("make") }],
    ["no command", new MemorySetupApprovalStore(), {}, { state: SetupState.None, command: null, hash: null }],
  ])("setup with %s", async (_name, approvals, input, expected) => {
    expect(await setupOf(approvals, input)).toEqual(expected);
  });

  test("an approved command is approved after create, and a changed text needs a new approval", async () => {
    const approvals = new MemorySetupApprovalStore();
    const one = await world(["a", "b"], { approvals });
    expect(await one.service.approveSetup(ann, one.project.id, { repo: "a", command: " npm i " })).toEqual({ repo: "a", hash: setupHash("npm i") });
    const made = await one.service.create(ann, one.project.id, { name: "t", setup: "npm i" });
    expect(made.repos.map((repo) => repo.setup.state)).toEqual(["approved", "needs_approval"]);
    const changed = await one.service.create(ann, one.project.id, { name: "t2", repos: ["a"], setup: "npm ci" });
    expect(changed.repos[0]?.setup.state).toBe("needs_approval");
  });

  test("an approval of another project does not carry over", async () => {
    const approvals = new MemorySetupApprovalStore();
    approvals.add("other-project", "a", setupHash("npm i"));
    expect((await setupOf(approvals, { setup: "npm i" }))?.state).toBe("needs_approval");
  });

  test.each([
    ["an unknown repo", "zzz", "npm i", true, AiErrorCode.ProjectRepoNotFound],
    ["an empty command", "a", " ", true, AiErrorCode.WorktreeHookRefused],
    ["no store", "a", "npm i", false, AiErrorCode.WorktreeHookRefused],
  ])("approve refuses %s", async (_name, repo, command, withStore, expected) => {
    const one = await world(["a"], withStore ? { approvals: new MemorySetupApprovalStore() } : {});
    expect(await code(one.service.approveSetup(ann, one.project.id, { repo, command }))).toBe(expected);
  });

  test("a caller that is not the owner cannot approve (the project is hidden from it)", async () => {
    const one = await world(["a"], { approvals: new MemorySetupApprovalStore() });
    const bob: AiCaller = { id: "bob", name: null, kind: "user" };
    expect(await code(one.service.approveSetup(bob, one.project.id, { repo: "a", command: "make" }))).toBe(AiErrorCode.ProjectNotFound);
  });
});

describe("list and remove", () => {
  test("list shows the folder with its branch map", async () => {
    const { service, project } = await world(["a"]);
    await service.create(ann, project.id, { name: "t" });
    const [one] = await service.list(ann, project.id);
    expect(one).toMatchObject({ name: "t", dirty: false, unmerged: false, sessions: [] });
    expect(Object.keys(one?.repos[0]?.worktrees ?? {})).toContain("t");
  });

  test("a clean folder is removed with its worktrees, events and links, and the folder", async () => {
    const { service, project, seen } = await world(["a", "plain"]);
    const made = await service.create(ann, project.id, { name: "t" });
    await service.remove(ann, project.id, "t");
    expect(existsSync(made.path)).toBe(false);
    expect(await service.list(ann, project.id)).toEqual([]);
    expect(seen.map((one) => one.event)).toEqual(["worktree_create", "worktree_remove"]);
  });

  test("an unknown folder is not found", async () => {
    const { service, project } = await world(["a"]);
    expect(await code(service.remove(ann, project.id, "nope"))).toBe(AiErrorCode.WorktreeNotFound);
  });

  test("dirty is refused and force removes it", async () => {
    const { service, project } = await world(["a"]);
    const made = await service.create(ann, project.id, { name: "t" });
    writeFileSync(join(made.repos[0]?.path ?? "", "x.txt"), "x");
    expect(await code(service.remove(ann, project.id, "t"))).toBe(AiErrorCode.WorktreeDirty);
    await service.remove(ann, project.id, "t", { force: true });
    expect(existsSync(made.path)).toBe(false);
  });

  test("an unmerged branch is refused", async () => {
    const { service, project } = await world(["a"]);
    const made = await service.create(ann, project.id, { name: "t" });
    const dir = made.repos[0]?.path ?? "";
    writeFileSync(join(dir, "x.txt"), "x");
    runGit(["add", "."], dir);
    runGit(["commit", "-q", "-m", "work"], dir);
    expect(await code(service.remove(ann, project.id, "t"))).toBe(AiErrorCode.WorktreeUnmerged);
  });

  test("a live session blocks removal even with force", async () => {
    const { service, project, uow } = await world(["a"]);
    await service.create(ann, project.id, { name: "t" });
    const { session } = await seedSession(uow);
    await uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id, workspace: "t" }));
    expect(await code(service.remove(ann, project.id, "t", { force: true }))).toBe(AiErrorCode.WorktreeInUse);
  });

  test("a closed session does not block removal", async () => {
    const { service, project, uow } = await world(["a"]);
    await service.create(ann, project.id, { name: "t" });
    const { session } = await seedSession(uow, { state: "closed" });
    await uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id, workspace: "t" }));
    await service.remove(ann, project.id, "t");
    expect(await service.list(ann, project.id)).toEqual([]);
  });
});

describe("task folder phase", () => {
  const phaseOf = async (service: ProjectWorkspaceService, projectId: string, name: string) => (await service.list(ann, projectId)).find((one) => one.name === name)?.phase;

  test("a made folder is ready", async () => {
    const { service, project } = await world(["a"]);
    await service.create(ann, project.id, { name: "t" });
    expect(await phaseOf(service, project.id, "t")).toBe(TaskFolderPhase.Ready);
  });

  test("a folder is creating while a create is held (no directory of a repo yet is needed)", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { service, project } = await world(["a"], { hold: gate });
    const creating = service.create(ann, project.id, { name: "t" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await phaseOf(service, project.id, "t")).toBe(TaskFolderPhase.Creating);
    release();
    await creating;
    expect(await phaseOf(service, project.id, "t")).toBe(TaskFolderPhase.Ready);
  });

  test("a folder is removing while a remove runs, and ready again after a refused remove", async () => {
    let during: unknown = null;
    const ref: { service: ProjectWorkspaceService | null } = { service: null };
    const { service, project } = await world(["a"], {
      onGit: (args) => {
        if (args[0] === "worktree" && args[1] === "remove") during = (ref.service as unknown as { phases: Map<string, string> }).phases.values().next().value;
      },
    });
    ref.service = service;
    const made = await service.create(ann, project.id, { name: "t" });
    writeFileSync(join(made.repos[0]?.path ?? "", "x.txt"), "x");
    expect(await code(service.remove(ann, project.id, "t"))).toBe(AiErrorCode.WorktreeDirty);
    expect(await phaseOf(service, project.id, "t")).toBe(TaskFolderPhase.Ready);
    await service.remove(ann, project.id, "t", { force: true });
    expect(during).toBe(TaskFolderPhase.Removing);
  });

  test("a bound session whose folder was deleted is missing", async () => {
    const { service, project, uow } = await world(["a"]);
    const made = await service.create(ann, project.id, { name: "t" });
    const { session } = await seedSession(uow);
    await uow.sessionProjects.bind(newSessionProject({ sessionId: session.id, projectId: project.id, workspace: "t" }));
    rmSync(made.path, { recursive: true, force: true });
    const [one] = await service.list(ann, project.id);
    expect(one).toMatchObject({ name: "t", phase: TaskFolderPhase.Missing, repos: [], sessions: [session.id] });
  });
});

describe("locks", () => {
  test("two parallel creates of one name make one worktree and both return it", async () => {
    const { service, project, gitCalls } = await world(["a"]);
    const [one, two] = await Promise.all([service.create(ann, project.id, { name: "t" }), service.create(ann, project.id, { name: "t" })]);
    expect(one.path).toBe(two.path);
    expect([one.repos[0]?.created, two.repos[0]?.created]).toEqual([true, false]);
    expect(gitCalls.filter((call) => call.startsWith("add"))).toHaveLength(1);
  });

  test("two parallel removes: the second does nothing and does not throw", async () => {
    const { service, project, seen } = await world(["a"]);
    const made = await service.create(ann, project.id, { name: "t" });
    await Promise.all([service.remove(ann, project.id, "t"), service.remove(ann, project.id, "t")]);
    expect(existsSync(made.path)).toBe(false);
    expect(seen.filter((one) => one.event === "worktree_remove")).toHaveLength(1);
  });

  test("create and remove of one name do not interleave", async () => {
    const { service, project, gitCalls } = await world(["a"]);
    await service.create(ann, project.id, { name: "t" });
    gitCalls.length = 0;
    const removing = service.remove(ann, project.id, "t");
    const creating = service.create(ann, project.id, { name: "t" });
    await Promise.all([removing, creating]);
    expect(gitCalls).toEqual(["remove a", "add a"]);
    expect(existsSync(join(project.rootPath, "workspaces", "t", "a"))).toBe(true);
  });

  test("a failing create releases the lock: a later create of the same name works", async () => {
    const { service, project, failAt } = await world(["a"]);
    failAt.repo = "a";
    expect(await code(service.create(ann, project.id, { name: "t" }))).toBe("?");
    failAt.repo = null;
    expect((await service.create(ann, project.id, { name: "t" })).repos[0]?.created).toBe(true);
  });
});

describe("task folder name", () => {
  const cases: readonly [string, boolean][] = [
    ["CON", false],
    ["nul", false],
    ["Aux.txt", false],
    ["com1", false],
    ["LPT9.log", false],
    ["name ", false],
    [" name", false],
    ["console", true],
    ["com10", true],
    ["lpt0", true],
    ["auxiliary", true],
  ];
  test.each(cases)("%j is a usable name: %p", async (name, usable) => {
    const { service, project } = await world(["a"]);
    const refused = (await code(service.create(ann, project.id, { name }))) === AiErrorCode.WorkspaceNameInvalid;
    expect(refused).toBe(!usable);
  });
});

describe("worktree path length", () => {
  const nameFor = (rootPath: string, length: number): string => "n".repeat(length - join(rootPath, "workspaces", "", "a").length);

  const refusals: readonly [string, number][] = [
    ["a path over 240", 245],
    ["a path over 260", 280],
  ];
  test.each(refusals)("%s is refused on win32: path_too_long, nothing created", async (_label, length) => {
    const { service, project, gitCalls } = await world(["a"], { platform: "win32" });
    const name = nameFor(project.rootPath, length);
    expect(await code(service.create(ann, project.id, { name }))).toBe(AiErrorCode.PathTooLong);
    expect(existsSync(join(project.rootPath, "workspaces", name))).toBe(false);
    expect(gitCalls).toEqual([]);
  });

  test("a path over 240 is not refused as too long on linux", async () => {
    const { service, project } = await world(["a"], { platform: "linux" });
    expect(await code(service.create(ann, project.id, { name: nameFor(project.rootPath, 245) }))).not.toBe(AiErrorCode.PathTooLong);
  });
});

describe("create records the base", () => {
  const configOf = (repo: string, branch: string): string | null => {
    try {
      return runGit(["config", "--get", `branch.${branch}.base`], repo).trim();
    } catch {
      return null;
    }
  };
  const bases: readonly [string, string | undefined, string][] = [
    ["the default", undefined, "main"],
    ["an explicit base wins", "first-branch", "first-branch"],
  ];
  test.each(bases)("%s: base in the result and in the git config, a second call keeps it", async (_label, asked, expected) => {
    const { service, project, paths } = await world(["a"]);
    const repo = paths[0] ?? "";
    if (asked !== undefined) runGit(["branch", asked], repo);
    const first = await service.create(ann, project.id, { name: "t1", base: asked });
    expect(first.repos[0]?.base).toBe(expected);
    expect(configOf(repo, "t1")).toBe(expected);
    const second = await service.create(ann, project.id, { name: "t1", base: "main" });
    expect(second.repos[0]).toMatchObject({ created: false, base: null });
    expect(configOf(repo, "t1")).toBe(expected);
  });

  test("a missing explicit base is refused with base_missing and leaves no folder", async () => {
    const { service, project } = await world(["a"]);
    expect(await code(service.create(ann, project.id, { name: "t1", base: "no-such-ref" }))).toBe(AiErrorCode.BaseMissing);
    expect(existsSync(join(project.rootPath, "workspaces", "t1"))).toBe(false);
  });
});

describe("create copies the include file and links shared directories", () => {
  const prepare = (repo: string): void => {
    writeFileSync(join(repo, ".gitignore"), "secret.env\ncache/\n");
    writeFileSync(join(repo, "secret.env"), "TOKEN=1");
    mkdirSync(join(repo, "cache"));
    writeFileSync(join(repo, "cache", "a.txt"), "a");
    writeFileSync(join(repo, ".worktreeinclude"), "secret.env\n*.log\n");
  };

  test("an included file is copied and a refused line is a warning of the repo", async () => {
    const w = await world(["a"]);
    prepare(w.paths[0]!);
    const made = await w.service.create(ann, w.project.id, { name: "t" });
    expect(readFileSync(join(made.repos[0]!.path, "secret.env"), "utf8")).toBe("TOKEN=1");
    expect(made.repos[0]!.warnings.some((line) => line.includes("*.log") && line.includes("glob"))).toBe(true);
  });

  test("a shared directory is linked, and a missing one is a warning that does not fail the create", async () => {
    const w = await world(["a"]);
    prepare(w.paths[0]!);
    const made = await w.service.create(ann, w.project.id, { name: "t", sharedDirectories: ["cache", "nodir"] });
    expect(readFileSync(join(made.repos[0]!.path, "cache", "a.txt"), "utf8")).toBe("a");
    expect(made.repos[0]!.created).toBe(true);
    expect(made.repos[0]!.warnings.some((line) => line.startsWith("nodir:"))).toBe(true);
  });

  test("a folder in the repo's .worktreeshare is linked without being asked for, and never copied", async () => {
    const w = await world(["a"]);
    const repo = w.paths[0]!;
    writeFileSync(join(repo, ".gitignore"), "references/\n");
    writeFileSync(join(repo, ".worktreeshare"), "references\n");
    writeFileSync(join(repo, ".worktreeinclude"), "references/\n");
    mkdirSync(join(repo, "references"));
    writeFileSync(join(repo, "references", "note.md"), "kept");
    const made = await w.service.create(ann, w.project.id, { name: "t" });
    const worktree = made.repos[0]!.path;
    expect(readFileSync(join(worktree, "references", "note.md"), "utf8")).toBe("kept");
    expect(realpathSync(join(worktree, "references"))).toBe(realpathSync(join(repo, "references")));
    expect(made.repos[0]!.warnings.some((line) => line.includes("linked and never copied"))).toBe(true);
  });

  test("a worktree that existed gets neither, and a link or skipped result has no warnings", async () => {
    const w = await world(["a", "plain"]);
    await w.service.create(ann, w.project.id, { name: "t" });
    prepare(w.paths[0]!);
    const again = await w.service.create(ann, w.project.id, { name: "t", sharedDirectories: ["cache"] });
    expect(again.repos.map((repo) => repo.warnings)).toEqual([[], []]);
    expect(existsSync(join(again.repos[0]!.path, "secret.env"))).toBe(false);
    expect(existsSync(join(again.repos[0]!.path, "cache"))).toBe(false);
  });
});

describe("list in two phases", () => {
  test("listFromPlan gives what list gives and uses no unit of work", async () => {
    const { service, project } = await world(["a"]);
    await service.create(ann, project.id, { name: "t" });
    const plan = await service.listPlan(ann, project.id);
    const never = new Proxy({}, { get: (_target, key) => { if (key === "outside") return async (fn: () => Promise<unknown>) => await fn(); throw new Error("the git phase used the unit of work"); } }) as ISessionUnitOfWork;
    const bare = new ProjectWorkspaceService({ uow: never, access: new OwnerOnly("default"), tenant: "default", projects: {} as ProjectService, clock: fresh().clock, hooks: { size: 0 } as unknown as HookDispatcher, approvals: null });
    expect(await bare.listFromPlan(plan)).toEqual(await service.list(ann, project.id));
  });
});
