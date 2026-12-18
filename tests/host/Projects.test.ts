import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { PROJECTS_ENV, ProjectKind } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { projectsBaseOf } from "@agent-harness/host/methods/Projects";
import { runGit } from "@agent-harness/plugin-projects";

// The projects methods of the host over a temporary projects base and temporary git repositories: the service's own rules are in
// tests/sessions/Projects.test.ts; this proves the host runs it committed, with the access policy, the base and the folder list.

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(extra: Partial<HostOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "host-prj-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    projects: join(dir, "projects"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    ...extra,
  });
  hosts.push(host);
  return { host, dir };
}

/** A git repository with one commit, in a folder of its own. */
function gitRepo(dir: string, name: string): string {
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  runGit(["init", "-q", "-b", "main"], path);
  runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"], path);
  return path;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

describe("a project over its life", () => {
  test("create, add a repo, get, list, rename, remove", async () => {
    const { host, dir } = await open();
    const made = await host.createProject({ caller: ann, name: "My App" });
    expect(made.project).toMatchObject({ slug: "my-app", kind: ProjectKind.Folder, ownerId: "ann", tenant: host.tenant });
    expect(made.project.rootPath).toBe(join(host.projectsBase, "my-app"));
    expect(existsSync(join(made.project.rootPath, "repos"))).toBe(true);

    const repo = await host.addProjectRepo({ caller: ann, projectId: made.project.id, path: gitRepo(dir, "web") });
    expect(repo).toMatchObject({ name: "web", kind: "git" });
    // the repo stays in the project: it is not written into the library of workspace folders (tests/host/LibraryLeak.test.ts)
    expect(host.listWorkspaceFolders().items).toEqual([]);
    const got = await host.getProject({ caller: ann, projectId: "my-app" });
    expect(got.project.kind).toBe(ProjectKind.Coding);
    expect(got.repos.map((one) => one.id)).toEqual([repo.id]);
    expect((await host.listProjects({ caller: ann })).map((one) => one.id)).toEqual([made.project.id]);

    const renamed = await host.updateProject({ caller: ann, projectId: made.project.id, name: "Renamed" });
    expect(renamed.project).toMatchObject({ name: "Renamed", slug: "my-app" });

    expect(await host.removeProject({ caller: ann, projectId: made.project.id })).toEqual({});
    expect(existsSync(made.project.rootPath)).toBe(false);
    expect(existsSync(repo.path)).toBe(true);
    expect(host.listWorkspaceFolders().items).toEqual([]);
  });

  test("an update over a copy that is out of date is project_conflict", async () => {
    const { host } = await open();
    const made = await host.createProject({ caller: ann, name: "Race" });
    await host.updateProject({ caller: ann, projectId: made.project.id, name: "First" });
    await expect(host.updateProject({ caller: ann, projectId: made.project.id, name: "Second", expectedUpdatedAt: made.project.updatedAt })).rejects.toMatchObject({ code: "project_conflict" });
  });

  test("another caller does not see the project", async () => {
    const { host } = await open();
    const made = await host.createProject({ caller: ann, name: "Mine" });
    expect(await host.listProjects({ caller: bob })).toEqual([]);
    await expect(host.getProject({ caller: bob, projectId: made.project.id })).rejects.toMatchObject({ code: "project_not_found" });
  });
});

describe("the summaries of the projects", () => {
  test("one call gives each project its repos, its chats and its last activity; another caller sees none", async () => {
    const { host, dir } = await open();
    const shop = await host.createProject({ caller: ann, name: "Shop", repos: [gitRepo(dir, "web")] });
    const empty = await host.createProject({ caller: ann, name: "Empty" });
    const first = await host.createSession({ caller: ann, project: shop.project.id });
    await host.createSession({ caller: ann, project: shop.project.id });
    await host.updateSession({ caller: ann, sessionId: first.session.id, state: "closed" });

    const summaries = await host.listProjectSummaries({ caller: ann });
    const byId = new Map(summaries.map((one) => [one.projectId, one]));

    expect(summaries.map((one) => one.projectId)).toEqual([shop.project.id, empty.project.id]);
    expect(byId.get(shop.project.id)).toMatchObject({ repos: [{ name: "web", kind: "git" }], sessionCount: 2, openSessionCount: 1 });
    expect(byId.get(shop.project.id)?.lastActiveAt).toBeInstanceOf(Date);
    expect(byId.get(empty.project.id)).toMatchObject({ repos: [], sessionCount: 0, openSessionCount: 0, lastActiveAt: null });
    expect(await host.listProjectSummaries({ caller: bob })).toEqual([]);
  });
});

describe("people and clone by url", () => {
  test("a person is not found until added; a viewer cannot write; the owner stays", async () => {
    const { host } = await open();
    const id = (await host.createProject({ caller: ann, name: "Shared" })).project.id;
    await expect(host.getProject({ caller: bob, projectId: id })).rejects.toMatchObject({ code: "project_not_found" });

    expect(await host.addProjectPerson({ caller: ann, projectId: id, person: "bob" })).toMatchObject({ person: "bob", role: "viewer" });
    expect((await host.getProject({ caller: bob, projectId: id })).project.id).toBe(id);
    expect((await host.listProjectPeople({ caller: bob, projectId: id })).map((one) => one.person)).toEqual(["bob"]);
    await expect(host.addProjectPerson({ caller: bob, projectId: id, person: "cy" })).rejects.toMatchObject({ code: "project_forbidden" });

    await host.addProjectPerson({ caller: ann, projectId: id, person: "bob", role: "editor" });
    expect(await host.addProjectPerson({ caller: bob, projectId: id, person: "cy" })).toMatchObject({ person: "cy" });

    await expect(host.removeProjectPerson({ caller: ann, projectId: id, person: "ann" })).rejects.toMatchObject({ code: "project_owner_required" });
    expect(await host.removeProjectPerson({ caller: ann, projectId: id, person: "bob" })).toEqual({});
    await expect(host.getProject({ caller: bob, projectId: id })).rejects.toMatchObject({ code: "project_not_found" });
  });

  test("a url is cloned into the project's repos folder, and a clean clone is deleted with its repo", async () => {
    const { host, dir } = await open();
    const id = (await host.createProject({ caller: ann, name: "Cloned" })).project.id;
    const repo = await host.addProjectRepo({ caller: ann, projectId: id, url: gitRepo(dir, "origin") });
    expect(repo).toMatchObject({ name: "origin", source: "cloned", kind: "git" });
    expect(existsSync(join(repo.path, ".git"))).toBe(true);
    expect(await host.removeProjectRepo({ caller: ann, projectId: id, repoId: repo.id })).toEqual({});
    expect(existsSync(repo.path)).toBe(false);
  });
});

describe("task folders", () => {
  test("create, list, a guarded remove is worktree_dirty, a forced remove goes", async () => {
    const { host, dir } = await open();
    const made = await host.createProject({ caller: ann, name: "Tasks", repos: [gitRepo(dir, "api")] });
    const id = made.project.id;
    const folder = await host.createProjectWorkspace({ caller: ann, projectId: id, name: "fix login" });
    expect(folder).toMatchObject({ name: "fix login", repos: [{ name: "api", mode: "worktree", branch: "fix-login", created: true, setup: { state: "none", command: null, hash: null } }] });
    expect(folder.path).toBe(join(made.project.rootPath, "workspaces", "fix login"));

    writeFileSync(join(folder.repos[0]!.path, "notes.txt"), "x");
    const listed = await host.listProjectWorkspaces({ caller: ann, projectId: id });
    expect(listed).toMatchObject([{ name: "fix login", dirty: true, sessions: [], repos: [{ name: "api", branch: "fix-login", dirty: true }] }]);

    await expect(host.removeProjectWorkspace({ caller: ann, projectId: id, name: "fix login" })).rejects.toMatchObject({ code: "worktree_dirty" });
    expect(await host.removeProjectWorkspace({ caller: ann, projectId: id, name: "fix login", force: true })).toEqual({ repos: [{ repo: "api", branch: { name: "fix-login", deleted: true } }] });
    expect(await host.listProjectWorkspaces({ caller: ann, projectId: id })).toEqual([]);
  });

  test("a forced remove keeps a branch with a commit the base lacks, and says why", async () => {
    const { host, dir } = await open();
    const made = await host.createProject({ caller: ann, name: "Keep", repos: [gitRepo(dir, "api")] });
    const folder = await host.createProjectWorkspace({ caller: ann, projectId: made.project.id, name: "fix login" });
    runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "work"], folder.repos[0]!.path);
    expect(await host.removeProjectWorkspace({ caller: ann, projectId: made.project.id, name: "fix login", force: true })).toEqual({ repos: [{ repo: "api", branch: { name: "fix-login", kept: true, reason: "unmerged" } }] });
  });

  test("a setup command needs approval, then is approved after approve, and the worktree is kept", async () => {
    const { host, dir } = await open();
    const made = await host.createProject({ caller: ann, name: "Setup", repos: [gitRepo(dir, "api")] });
    const projectId = made.project.id;
    const first = await host.createProjectWorkspace({ caller: ann, projectId, name: "t", setup: "echo hi" });
    expect(first.repos[0]).toMatchObject({ mode: "worktree", created: true, setup: { state: "needs_approval", command: "echo hi" } });
    const approved = await host.approveProjectWorkspaceSetup({ caller: ann, projectId, repo: "api", command: "echo hi" });
    expect(first.repos[0]!.setup.hash).toBe(approved.hash);
    const second = await host.createProjectWorkspace({ caller: ann, projectId, name: "t2", setup: "echo hi" });
    expect(second.repos[0]?.setup.state).toBe("approved");
  });

  test("a parent writes one lineage row with its origin, and the parent need not exist", async () => {
    const { host, dir } = await open();
    const id = (await host.createProject({ caller: ann, name: "Lineage", repos: [gitRepo(dir, "api")] })).project.id;
    await host.createProjectWorkspace({ caller: ann, projectId: id, name: "none" });
    await host.createProjectWorkspace({ caller: ann, projectId: id, name: "child", parent: { kind: "session", id: "gone" }, origin: "orchestrator" });
    expect(await host.listWorkspaceLineage({ caller: ann, projectId: id })).toMatchObject([
      { projectId: id, parentKind: "session", parentId: "gone", childKind: "task_folder", childId: `${id}/child`, origin: "orchestrator", createdBy: "ann" },
    ]);
  });

  test("lineage of another caller's project is not found", async () => {
    const { host } = await open();
    const made = await host.createProject({ caller: ann, name: "Mine2" });
    await expect(host.listWorkspaceLineage({ caller: bob, projectId: made.project.id })).rejects.toMatchObject({ code: "project_not_found" });
  });

  test("another caller cannot make one", async () => {
    const { host } = await open();
    const made = await host.createProject({ caller: ann, name: "Mine" });
    await expect(host.createProjectWorkspace({ caller: bob, projectId: made.project.id, name: "t" })).rejects.toMatchObject({ code: "project_not_found" });
  });
});

describe("the projects base", () => {
  test.each([
    ["the option", "/given/base", { [PROJECTS_ENV]: "/from/env" }, resolve("/given/base")],
    ["the environment variable", undefined, { [PROJECTS_ENV]: "/from/env" }, resolve("/from/env")],
    ["an empty variable is no variable", undefined, { [PROJECTS_ENV]: "" }, resolve("projects")],
    ["the working directory", undefined, {}, resolve("projects")],
  ])("comes from %s", (_name, option, env, expected) => {
    expect(projectsBaseOf(option, env)).toBe(expected);
  });
});
