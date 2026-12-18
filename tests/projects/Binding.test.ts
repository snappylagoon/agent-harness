import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WorkspaceAccess } from "@agent-harness/agent";
import { aiMessageWithTurnNotes } from "@agent-harness/agent/TurnNote";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { ProjectKind, ProjectRepoKind } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { foldersNote, workspaceNote } from "@agent-harness/host/Workspace";
import { PROJECT_NOTE, ProjectBindings, projectHarnessCwd, projectNote, worktreeBranch } from "@agent-harness/host/ProjectBinding";
import type { SessionBinding } from "@agent-harness/host/ProjectBinding";
import { runGit } from "@agent-harness/plugin-projects";

import { FILES } from "../support/FileTools";

// A session bound to a project: the file tools work in the project's folder and reach its repos; the model is told the project in a turn note.

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open() {
  const dir = mkdtempSync(join(tmpdir(), "bind-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { tools: [...FILES] } },
    ] as never,
    projects: join(dir, "projects"),
    workspaces: join(dir, "workspaces"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  return { host, dir };
}

function gitRepo(dir: string, name: string, file: string, text: string): string {
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, file), text);
  runGit(["init", "-q", "-b", "main"], path);
  runGit(["add", "."], path);
  runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"], path);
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

const same = (a: string | null, b: string): boolean => a !== null && a.toLowerCase() === b.toLowerCase();

describe("the file tools of a session in a project", () => {
  test("work in the project folder, reach both repos, ask for a write in a repo, refuse to climb out", async () => {
    const { host, dir } = await open();
    const made = await host.createProject({ caller: ann, name: "Shop" });
    const one = await host.addProjectRepo({ caller: ann, projectId: made.project.id, path: gitRepo(dir, "api", "a.txt", "alpha") });
    const two = await host.addProjectRepo({ caller: ann, projectId: made.project.id, path: gitRepo(dir, "web", "b.txt", "beta") });
    const { session } = await host.createSession({ caller: ann, project: "shop" });
    const conversationId = session.id.replaceAll("-", "");
    const run = async (tool: string, input: Record<string, unknown>) =>
      String(await host.kernel.root.tools.get(tool)?.handler(input, { signal: new AbortController().signal, extras: { conversationId } }));

    expect(same((await host.sessionWorkspace({ caller: ann, sessionId: session.id })).path, made.project.rootPath)).toBe(true);
    await run("file_write", { op: "write", path: "note.txt", content: "hi" });
    expect(readFileSync(join(made.project.rootPath, "note.txt"), "utf8")).toBe("hi");
    expect(await run("file_read", { op: "list", path: "." })).toContain("note.txt");
    expect(await run("file_read", { op: "read", path: join(one.path, "a.txt") })).toContain("alpha");
    expect(await run("file_read", { op: "read", path: join(two.path, "b.txt") })).toContain("beta");

    const entry = host.kernel.root.tools.get("file_write");
    expect(entry?.unasked?.({ path: join(one.path, "a.txt") }) ?? false).toBe(false);
    expect(entry?.folders?.({ conversationId })?.filter((folder) => folder.access === "ask").length).toBeGreaterThanOrEqual(2);
    await expect(run("file_read", { op: "read", path: join("..", "..", "outside.txt") })).rejects.toThrow(/outside_root/);
  });

  test("a task folder is the folder under workspaces/<name>; no project keeps the session folder", async () => {
    const { host } = await open();
    const made = await host.createProject({ caller: ann, name: "Shop" });
    mkdirSync(join(made.project.rootPath, "workspaces", "fix-1"), { recursive: true });
    const task = await host.createSession({ caller: ann, project: "shop", workspace: "fix-1" });
    const plain = await host.createSession({ caller: ann });
    const folder = (await host.sessionWorkspace({ caller: ann, sessionId: task.session.id })).path;
    expect(same(folder, join(made.project.rootPath, "workspaces", "fix-1"))).toBe(true);
    const own = (await host.sessionWorkspace({ caller: ann, sessionId: plain.session.id })).path;
    expect(own?.endsWith(plain.session.id)).toBe(true);
  });
});

describe("sessions.list with a project", () => {
  test("lists only the sessions bound to that project", async () => {
    const { host } = await open();
    const shop = await host.createProject({ caller: ann, name: "Shop" });
    const blog = await host.createProject({ caller: ann, name: "Blog" });
    const inShop = await host.createSession({ caller: ann, project: "shop" });
    await host.createSession({ caller: ann, project: "blog" });
    await host.createSession({ caller: ann });
    const ids = async (projectId: string) => (await host.listSessions({ caller: ann, projectId })).items.map((item) => item.id);
    expect(await ids(shop.project.id)).toEqual([inShop.session.id]);
    expect(await ids(blog.project.id)).toHaveLength(1);
    expect((await host.listSessions({ caller: ann })).items).toHaveLength(3);
  });
});

const binding = (overrides: Partial<SessionBinding> = {}): SessionBinding => ({
  projectId: "p1",
  name: "Shop",
  kind: ProjectKind.Coding,
  folder: "/base/shop",
  workspace: null,
  repos: [{ name: "api", path: "/r/api", kind: ProjectRepoKind.Git, branch: "main", remotes: [{ name: "origin", url: "https://github.com/a/api.git", forge: "github" }], access: "ask" }],
  ...overrides,
});

describe("the project note", () => {
  test.each([
    ["a repo with a remote", binding(), ['"Shop" (kind coding)', "/base/shop", "api: /r/api (git, branch main, remotes origin https://github.com/a/api.git [github])"]],
    ["a task folder", binding({ workspace: "fix-1" }), ["(task folder fix-1)"]],
    ["no repos", binding({ kind: ProjectKind.Folder, repos: [] }), ["(kind folder)", "The project has no repos."]],
    ["no branch and no remote", binding({ repos: [{ name: "x", path: "/r/x", kind: ProjectRepoKind.Folder, branch: null, remotes: [], access: "ask" }] }), ["x: /r/x (folder, branch none, remotes none)"]],
  ])("%s", (_name, bound, parts) => {
    const note = projectNote(bound);
    expect(note.name).toBe(PROJECT_NOTE);
    expect(note.idle).toBe(false);
    for (const part of parts) {
      expect(note.text).toContain(part);
    }
  });

  const turn = (text: string, history: AiMessage[], notes: ReturnType<typeof projectNote>[]): AiMessage => aiMessageWithTurnNotes(aiMessageFromText(AiRole.USER, text), history, notes);
  const noteParts = (message: AiMessage): number => message.content.filter((part) => part.kind === "text" && part.text.startsWith("<note")).length;

  test("is written on the first turn, not again while unchanged, once more when a branch or remote changes", () => {
    const history: AiMessage[] = [];
    const say = (bound: SessionBinding): number => {
      const message = turn("go", history, [projectNote(bound)]);
      history.push(message);
      return noteParts(message);
    };
    expect(say(binding())).toBe(1);
    expect(say(binding())).toBe(0);
    expect(say(binding({ repos: [{ ...binding().repos[0]!, branch: "dev" }] }))).toBe(1);
    expect(say(binding({ repos: [{ ...binding().repos[0]!, branch: "dev", remotes: [] }] }))).toBe(1);
    expect(say(binding({ repos: [{ ...binding().repos[0]!, branch: "dev", remotes: [] }] }))).toBe(0);
  });

  test("with the folders note: both written in order, and each is found again beside the other", () => {
    const folders = { name: "workspace_folders", text: "none", idle: false };
    const history: AiMessage[] = [];
    const first = turn("go", history, [folders, projectNote(binding())]);
    history.push(first);
    const texts = first.content.map((part) => (part.kind === "text" ? part.text : ""));
    expect(texts[0]?.startsWith('<note name="workspace_folders">')).toBe(true);
    expect(texts[1]?.startsWith('<note name="project">')).toBe(true);
    expect(noteParts(turn("again", history, [folders, projectNote(binding())]))).toBe(0);
  });
});

describe("a session in a task folder", () => {
  const task = (overrides: Partial<SessionBinding["repos"][number]> = {}): SessionBinding =>
    binding({ folder: "/base/shop/workspaces/fix-1", workspace: "fix-1", repos: [{ ...binding().repos[0]!, worktree: "/base/shop/workspaces/fix-1/api", branch: "fix/1", ...overrides }] });

  test("the note names the worktree, not the linked checkout, and says not to write the checkout", () => {
    const { text } = projectNote(task());
    expect(text).toContain("api: /base/shop/workspaces/fix-1/api (git, the task folder's worktree of /r/api, which you do not write to, branch fix/1");
    expect(text).not.toContain("api: /r/api");
  });

  test("a repo the task folder does not hold keeps its linked path", () => {
    expect(projectNote(task({ worktree: null })).text).toContain("api: /r/api (git, branch");
  });

  test.each([
    ["a git repo with a worktree", task(), [{ name: "api", main: "/r/api", worktree: "/base/shop/workspaces/fix-1/api" }]],
    ["a folder repo linked into the task folder", task({ kind: ProjectRepoKind.Folder }), []],
    ["no worktree", task({ worktree: null }), []],
    ["not in a task folder", binding(), []],
  ])("the checkouts bash refuses: %s", (_name, bound, expected) => {
    const bindings = new ProjectBindings();
    bindings.set("s1", bound);
    expect(bindings.checkoutsOf({ conversationId: "c1", sessionId: "s1", caller: null })).toEqual(expected);
    expect(bindings.checkoutsOf({ conversationId: null, sessionId: null, caller: null })).toEqual([]);
  });

  test("a worktree's branch is read from its files", () => {
    const dir = mkdtempSync(join(tmpdir(), "wt-"));
    dirs.push(dir);
    const gitdir = join(dir, "main.git", "worktrees", "t");
    mkdirSync(gitdir, { recursive: true });
    writeFileSync(join(gitdir, "HEAD"), "ref: refs/heads/work/x\n");
    mkdirSync(join(dir, "tree"));
    writeFileSync(join(dir, "tree", ".git"), `gitdir: ${gitdir}\n`);
    expect(worktreeBranch(join(dir, "tree"))).toBe("work/x");
    writeFileSync(join(gitdir, "HEAD"), "0123456789abcdef\n");
    expect(worktreeBranch(join(dir, "tree"))).toBeNull();
    expect(worktreeBranch(join(dir, "missing"))).toBeNull();
  });
});

describe("what the model is told when the shell is its tool", () => {
  const SHELL = "PowerShell 7 (`pwsh`) on Windows";

  test.each([
    ["no shell: the file tools' rule", workspaceNote("/w"), ["File tools take paths relative to it"]],
    ["a shell", workspaceNote("/w", false, SHELL), ["Your working folder is /w", `Commands run there (shell: ${SHELL})`, "outside these folders is refused"]],
    ["a shell in a project", workspaceNote("/w", true, SHELL), ["the folder of the project you work in", "the project's repos"]],
  ])("the workspace piece: %s", (_name, text, parts) => {
    for (const part of parts) {
      expect(text).toContain(part);
    }
  });

  test("a shell's note never says the file tools' rule", () => {
    expect(workspaceNote("/w", false, SHELL)).not.toContain("File tools");
  });

  test("the folders note names the folder access, with or without the shell", () => {
    const folders = [{ path: "/g", access: "ask" as const }, { path: "/f", access: "full" as const }];
    expect(foldersNote(folders, SHELL).text).toContain("/f (folder access: full); /g (folder access: ask)");
    expect(foldersNote(folders).text).toContain("/g (folder access: ask)");
  });
});

describe("projectHarnessCwd", () => {
  const repo = (name: string, path: string, kind: ProjectRepoKind, worktree: string | null = null): SessionBinding["repos"][number] => ({
    name,
    path,
    worktree,
    kind,
    branch: kind === ProjectRepoKind.Git ? "main" : null,
    remotes: [],
    access: WorkspaceAccess.Ask,
  });

  test.each([
    ["single git repo in project root", binding({ repos: [repo("app", "/code/app", ProjectRepoKind.Git)] }), "/code/app"],
    ["single folder repo in project root", binding({ repos: [repo("docs", "/docs", ProjectRepoKind.Folder)] }), "/docs"],
    ["one git repo plus a folder repo in project root", binding({ repos: [repo("docs", "/docs", ProjectRepoKind.Folder), repo("app", "/code/app", ProjectRepoKind.Git)] }), "/code/app"],
    ["multiple git repos in project root", binding({ repos: [repo("api", "/code/api", ProjectRepoKind.Git), repo("web", "/code/web", ProjectRepoKind.Git)] }), "/base/shop"],
    ["no repos in project root", binding({ repos: [] }), "/base/shop"],
    ["single repo in a task folder with worktree", binding({ folder: "/base/shop/workspaces/fix-1", workspace: "fix-1", repos: [repo("app", "/code/app", ProjectRepoKind.Git, "/base/shop/workspaces/fix-1/app")] }), "/base/shop/workspaces/fix-1/app"],
    ["single repo in a task folder without worktree", binding({ folder: "/base/shop/workspaces/fix-1", workspace: "fix-1", repos: [repo("app", "/code/app", ProjectRepoKind.Git, null)] }), "/base/shop/workspaces/fix-1"],
    ["multiple git repos in a task folder", binding({ folder: "/base/shop/workspaces/fix-1", workspace: "fix-1", repos: [repo("api", "/code/api", ProjectRepoKind.Git, "/base/shop/workspaces/fix-1/api"), repo("web", "/code/web", ProjectRepoKind.Git, "/base/shop/workspaces/fix-1/web")] }), "/base/shop/workspaces/fix-1"],
  ])("%s", (_label, bound, expected) => {
    expect(projectHarnessCwd(bound)).toBe(expected);
  });
});
