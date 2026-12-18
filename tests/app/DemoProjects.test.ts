import { describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { parseRemote, probeDemoPath } from "@agent-harness/app/demo/Projects";
import { LinkScopeKind } from "@agent-harness/app/features/chat/FolderPaths";
import { folderLinkerOf } from "@agent-harness/app/features/chat/useFolderPaths";
import { branchLine, projectFolderName, remoteLine } from "@agent-harness/app/features/settings/Projects";

const setup = () => createDemoBackend({ validate: true }).client;
const GIT = String.raw`C:\Work\shop-git`;
const PLAIN = String.raw`C:\Work\notes`;

describe("demo probe", () => {
  test.each<[string, "folder" | "git"]>([
    [String.raw`C:\Work\notes`, "folder"],
    [String.raw`C:\Work\shop-git`, "git"],
    [String.raw`C:\Work\my-repo`, "git"],
    [String.raw`C:\Demo\Projects\atlas`, "git"],
  ])("%s is a %s", (path, kind) => {
    const probe = probeDemoPath(path);
    expect(probe.kind).toBe(kind);
    expect(probe.detected === null).toBe(kind === "folder");
  });

  test.each([
    ["https://github.com/o/r.git", { host: "github.com", owner: "o", repo: "r", forge: "github" }],
    ["git@gitlab.com:o/r.git", { host: "gitlab.com", owner: "o", repo: "r", forge: "gitlab" }],
    ["https://git.internal.example/o/r", { host: "git.internal.example", owner: "o", repo: "r", forge: null }],
    ["not a url", { host: null, owner: null, repo: null, forge: null }],
  ])("remote %s", (url, expected) => {
    expect(parseRemote("origin", url)).toMatchObject(expected);
  });

  test("a git path has an origin on a forge and an upstream on none", () => {
    const remotes = probeDemoPath(GIT).detected!.remotes;
    expect(remotes.map((remote) => remote.forge)).toEqual(["github", null]);
  });
});

describe("demo projects", () => {
  test("kind follows the repos, and a pin wins until it is removed", async () => {
    const client = setup();
    const project = await client.projects.create({ name: "Shop", repos: [PLAIN] });
    expect(project.kind).toBe("folder");
    const added = await client.projects.repos.add({ projectId: project.id, path: GIT });
    expect((await client.projects.get({ projectId: project.id })).kind).toBe("coding");
    expect((await client.projects.update({ projectId: project.id, kind: "folder" })).kind).toBe("folder");
    expect((await client.projects.update({ projectId: project.id, kind: null })).kind).toBe("coding");
    await client.projects.repos.remove({ projectId: project.id, repoId: added.id });
    expect((await client.projects.get({ projectId: project.id })).kind).toBe("folder");
  });

  test("projects.add names the project for the folder; the slug is unique and kept on rename", async () => {
    const client = setup();
    const first = await client.projects.add({ path: GIT });
    const second = await client.projects.create({ name: "shop git" });
    expect([first.name, first.slug, first.kind, first.repos.length]).toEqual(["shop-git", "shop-git", "coding", 1]);
    expect(second.slug).toBe("shop-git-2");
    const renamed = await client.projects.update({ projectId: first.id, name: "Shop" });
    expect(renamed.slug).toBe("shop-git");
    expect((await client.projects.list({})).items.map((item) => item.name)).toEqual(["Shop", "shop git"]);
  });

  test("a repo name defaults to the folder name, a taken default gets a number, a taken given name is refused", async () => {
    const client = setup();
    const project = await client.projects.create({ name: "P" });
    const a = await client.projects.repos.add({ projectId: project.id, path: String.raw`C:\a\notes` });
    const b = await client.projects.repos.add({ projectId: project.id, path: String.raw`C:\b\notes` });
    expect([a.name, b.name]).toEqual(["notes", "notes-2"]);
    await expect(client.projects.repos.add({ projectId: project.id, path: String.raw`C:\c\x`, name: "notes" })).rejects.toMatchObject({ code: "project_repo_duplicate" });
  });

  test("a url is cloned under repos/<name>; a bad url is refused", async () => {
    const client = setup();
    const project = await client.projects.create({ name: "P" });
    const repo = await client.projects.repos.add({ projectId: project.id, url: "https://github.com/acme/web.git" });
    expect([repo.name, repo.source, repo.kind, repo.path.endsWith("repos\\web")]).toEqual(["web", "cloned", "git", true]);
    await expect(client.projects.repos.add({ projectId: project.id, url: "not a url" })).rejects.toMatchObject({ code: "project_url_invalid" });
  });

  test("people: a role defaults to viewer, the owner cannot be removed", async () => {
    const client = setup();
    const project = await client.projects.create({ name: "P" });
    expect((await client.projects.people.add({ projectId: project.id, person: "ana" })).role).toBe("viewer");
    await client.projects.people.add({ projectId: project.id, person: "ana", role: "editor" });
    expect((await client.projects.people.list({ projectId: project.id })).items.map((one) => [one.person, one.role])).toEqual([["ana", "editor"]]);
    await expect(client.projects.people.remove({ projectId: project.id, person: project.ownerId! })).rejects.toMatchObject({ code: "project_owner_required" });
    await client.projects.people.remove({ projectId: project.id, person: "ana" });
    expect((await client.projects.people.list({ projectId: project.id })).items).toEqual([]);
  });

  test("the same path twice is a duplicate", async () => {
    const client = setup();
    const project = await client.projects.create({ name: "P", repos: [PLAIN] });
    await expect(client.projects.repos.add({ projectId: project.id, path: `${PLAIN}\\` })).rejects.toMatchObject({ code: "project_repo_duplicate" });
  });

  test.each(["relative/dir", "C:\\", String.raw`C:\Users\me\.ssh`])("%s is an invalid path", async (path) => {
    await expect(setup().projects.add({ path })).rejects.toMatchObject({ code: "project_path_invalid" });
  });

  test("a stale expectedUpdatedAt is a conflict, and unknown ids are not found", async () => {
    const client = setup();
    const project = await client.projects.create({ name: "P" });
    await client.projects.update({ projectId: project.id, name: "Q" });
    await expect(client.projects.update({ projectId: project.id, name: "R", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" })).rejects.toMatchObject({ code: "project_conflict" });
    await expect(client.projects.get({ projectId: "nope" })).rejects.toMatchObject({ code: "project_not_found" });
    await expect(client.projects.repos.remove({ projectId: project.id, repoId: "nope" })).rejects.toMatchObject({ code: "project_repo_not_found" });
    await client.projects.remove({ projectId: project.id });
    expect((await client.projects.list({})).items).toEqual([]);
  });
});

describe("projects helpers", () => {
  test("lines of a git repo and of a folder", async () => {
    const client = setup();
    const project = await client.projects.create({ name: "P", repos: [GIT, PLAIN] });
    const [git, folder] = project.repos;
    expect(branchLine(git!)).toBe("branch main");
    expect(branchLine(folder!)).toBeNull();
    expect(git!.detected!.remotes.map(remoteLine)).toEqual([
      "origin  github.com/demo/shop-git  GitHub",
      "upstream  git.internal.example/demo/shop-git",
    ]);
    expect(projectFolderName(project)).toBe("p");
  });
});

describe("demo folders make projects", () => {
  test.each([
    [GIT, "coding"],
    [PLAIN, "folder"],
  ])("adding %s makes a %s project once, and the folders list says so", async (path, kind) => {
    const client = setup();
    const first = await client.workspace.folders.add({ path });
    const again = await client.workspace.folders.add({ path });
    expect(first.project).toMatchObject({ kind });
    expect(again.project).toEqual(first.project);
    expect((await client.projects.list({})).items).toHaveLength(1);
    expect((await client.workspace.folders.list({})).items.find((folder) => folder.path === path)?.project).toEqual(first.project);
  });
});

describe("a repo read from its .git files", () => {
  test("the branch line says so, with the reason", async () => {
    const client = setup();
    const { repos } = await client.projects.add({ path: GIT });
    const marked = { ...repos[0]!, detected: { ...repos[0]!.detected!, probe: "marker" as const, warning: "git could not be run: spawn git ENOENT" } };
    expect(branchLine(marked)).toBe("branch main, read from the .git files (git could not be run: spawn git ENOENT)");
    expect(branchLine({ ...marked, detected: { ...marked.detected, branch: null } })).toStartWith("detached, read from the .git files");
  });
});

describe("demo session.folders", () => {
  const LIB = String.raw`C:\Demo\Projects\agent-harness`;
  const NEW = String.raw`C:\Work\notes`;
  const start = async () => {
    const client = setup();
    return { client, sessionId: (await client.sessions.create({})).session.id };
  };
  const chatPaths = async (client: ReturnType<typeof setup>, sessionId: string) => (await client.session.folders.list({ sessionId })).items.map((row) => row.path);
  const libraryPaths = async (client: ReturnType<typeof setup>) => (await client.workspace.folders.list({})).items.map((row) => row.path);

  test("the first read copies the library, each row says global", async () => {
    const { client, sessionId } = await start();
    expect(await client.session.folders.list({ sessionId })).toEqual({ items: [{ path: LIB, access: "ask", origin: "global" }], projectFoldersEnabled: false });
  });

  test.each([
    ["chat", false],
    ["global", true],
  ] as const)("add with scope %s reaches the library: %s", async (scope, inLibrary) => {
    const { client, sessionId } = await start();
    const added = await client.session.folders.add({ sessionId, path: NEW, access: "ask", scope });
    expect(added.origin).toBe(inLibrary ? "global" : "chat");
    expect(await chatPaths(client, sessionId)).toContain(NEW);
    expect((await libraryPaths(client)).includes(NEW)).toBe(inLibrary);
  });

  test("remove with scope chat keeps the library, scope global keeps the chat copy", async () => {
    const { client, sessionId } = await start();
    await client.session.folders.remove({ sessionId, path: LIB, scope: "chat" });
    expect(await chatPaths(client, sessionId)).toEqual([]);
    expect(await libraryPaths(client)).toContain(LIB);
    const other = (await client.sessions.create({})).session.id;
    await client.session.folders.remove({ sessionId: other, path: LIB, scope: "global" });
    expect(await libraryPaths(client)).toEqual([]);
    expect(await chatPaths(client, other)).toEqual([LIB]);
    expect((await client.session.folders.list({ sessionId: other })).items[0]!.origin).toBe("chat");
  });

  test("another chat does not see this chat's folder", async () => {
    const { client, sessionId } = await start();
    await client.session.folders.add({ sessionId, path: NEW, access: "ask", scope: "chat" });
    expect(await chatPaths(client, (await client.sessions.create({})).session.id)).not.toContain(NEW);
  });

  test("set_project_folders is kept in the list", async () => {
    const { client, sessionId } = await start();
    expect(await client.session.folders.setProjectFolders({ sessionId, enabled: true })).toEqual({ projectFoldersEnabled: true });
    expect((await client.session.folders.list({ sessionId })).projectFoldersEnabled).toBe(true);
  });

  test("full needs an operator, a relative path is refused, an unknown session is refused", async () => {
    const demo = createDemoBackend({ validate: true, operator: false });
    const { session } = await demo.client.sessions.create({});
    await expect(demo.client.session.folders.add({ sessionId: session.id, path: NEW, access: "full", scope: "chat" })).rejects.toMatchObject({ code: "workspace_folder_forbidden" });
    await expect(demo.client.session.folders.add({ sessionId: session.id, path: "rel", access: "ask", scope: "chat" })).rejects.toMatchObject({ code: "workspace_folder_invalid" });
    await expect(demo.client.session.folders.list({ sessionId: "nope" })).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("the linker of a chat adds to the chat list only, and Undo takes it out", async () => {
    const { client, sessionId } = await start();
    const linker = folderLinkerOf(client, sessionId);
    const scope = { kind: LinkScopeKind.Workspace } as const;
    const undo = await linker.add(scope, NEW);
    expect(await linker.linked(scope)).toContain(NEW);
    expect(await libraryPaths(client)).not.toContain(NEW);
    await linker.remove(undo);
    expect(await linker.linked(scope)).not.toContain(NEW);
  });
});

describe("demo projects.folders.shared", () => {
  const setupShared = async () => {
    const client = setup();
    const shop = await client.projects.create({ name: "Shop", repos: [GIT, PLAIN] });
    const blog = await client.projects.create({ name: "Blog", repos: [GIT.toLowerCase() + "\\"] });
    const solo = await client.projects.create({ name: "Solo", repos: [String.raw`C:\Work\solo`] });
    return { client, shop, blog, solo };
  };

  test("none when no folder is held twice", async () => {
    const client = setup();
    await client.projects.create({ name: "Shop", repos: [PLAIN] });
    expect((await client.projects.folders.shared({})).items).toEqual([]);
  });

  test("a folder held by two projects (case and trailing separator ignored) lists both", async () => {
    const { client, shop, blog } = await setupShared();
    const { items } = await client.projects.folders.shared({});
    expect(items.map((item) => [item.path, item.projects.map((p) => p.id)])).toEqual([[GIT, [shop.id, blog.id]]]);
  });

  test("excluding a project leaves out the folders it holds", async () => {
    const { client, blog, solo } = await setupShared();
    expect((await client.projects.folders.shared({ excludeProjectId: blog.id })).items).toEqual([]);
    expect((await client.projects.folders.shared({ excludeProjectId: solo.id })).items).toHaveLength(1);
  });
});

describe("demo missing task folder", () => {
  const bound = async () => {
    const client = setup();
    const project = await client.projects.create({ name: "Shop", repos: [GIT] });
    await client.projects.workspaces.create({ projectId: project.id, name: "fix-1" });
    const { session } = await client.sessions.create({ title: "t", project: project.slug, workspace: "fix-1" });
    return { client, project, sessionId: session.id };
  };

  test("a turn on a removed task folder is refused, with the project and the name", async () => {
    const { client, project, sessionId } = await bound();
    const removed = await client.projects.workspaces.remove({ projectId: project.id, name: "fix-1" });
    expect(removed.repos.every((one) => "deleted" in one.branch)).toBe(true);
    await expect(client.turns.start({ sessionId, message: "hi" })).rejects.toMatchObject({ code: "task_folder_missing", details: { project: project.slug, name: "fix-1" } });
  });

  test("recreate brings the folder back and the turn starts", async () => {
    const { client, project, sessionId } = await bound();
    await client.projects.workspaces.remove({ projectId: project.id, name: "fix-1" });
    expect((await client.projects.workspaces.recreate({ projectId: project.id, name: "fix-1" })).name).toBe("fix-1");
    await client.turns.start({ sessionId, message: "hi" });
  });

  test("unbind clears the task folder and the turn starts in the project root", async () => {
    const { client, project, sessionId } = await bound();
    await client.projects.workspaces.remove({ projectId: project.id, name: "fix-1" });
    expect((await client.sessions.project.unbind({ sessionId })).workspace).toBeNull();
    await client.turns.start({ sessionId, message: "hi" });
  });

  test("sessions.project.get names the writer: the earliest open session of the task folder", async () => {
    const { client, project, sessionId } = await bound();
    const { session: later } = await client.sessions.create({ title: "t2", project: project.slug, workspace: "fix-1" });
    expect((await client.sessions.project.get({ sessionId })).writer).toBe(sessionId);
    expect((await client.sessions.project.get({ sessionId: later.id })).writer).toBe(sessionId);
    expect((await client.sessions.project.unbind({ sessionId: later.id })).writer).toBeNull();
  });

  test("recreate of an unknown name is worktree_not_found", async () => {
    const { client, project } = await bound();
    await expect(client.projects.workspaces.recreate({ projectId: project.id, name: "nope" })).rejects.toMatchObject({ code: "worktree_not_found" });
  });
});

describe("demo setup approval", () => {
  const stateAfter = async (approve: string | null, command: string) => {
    const client = setup();
    const project = await client.projects.create({ name: "Shop", repos: [GIT] });
    const repo = project.repos[0]!.name;
    if (approve !== null) await client.projects.workspaces.setupApprove({ projectId: project.id, repo, command: approve });
    return (await client.projects.workspaces.create({ projectId: project.id, name: "fix-1", setup: command })).repos[0]!.setup;
  };

  test.each([
    { name: "approved first", approve: "bun install", command: "bun install", state: "approved" },
    { name: "the same text with spaces around it", approve: "bun install", command: "  bun install  ", state: "approved" },
    { name: "not approved", approve: null, command: "bun install", state: "needs_approval" },
    { name: "changed text", approve: "bun install", command: "bun install --frozen", state: "needs_approval" },
    { name: "empty command", approve: null, command: "   ", state: "refused" },
  ])("$name gives $state", async ({ approve, command, state }) => {
    expect((await stateAfter(approve, command)).state).toBe(state);
  });

  test("no setup gives none, and approving twice gives the same hash", async () => {
    expect(await stateAfter(null, undefined as unknown as string)).toEqual({ state: "none", command: null, hash: null });
    const client = setup();
    const project = await client.projects.create({ name: "Shop", repos: [GIT] });
    const first = await client.projects.workspaces.setupApprove({ projectId: project.id, repo: project.repos[0]!.name, command: "make" });
    expect(await client.projects.workspaces.setupApprove({ projectId: project.id, repo: project.repos[0]!.name, command: "make" })).toEqual(first);
  });
});
