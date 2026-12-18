import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { resolveTerminalCwd } from "@agent-harness/host/terminals/Cwd";
import { rootsOf } from "@agent-harness/host/methods/FilesTree";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { FILES } from "../support/FileTools";

// The folders given for chats reach chat sessions only: a project-bound session reaches its own repos and refuses the chat folders and other projects' repos.

const root = AiCallerSchema.parse({ id: "root" });
const dirs: string[] = [];
const hosts: IHost[] = [];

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

const PROJECT = "proj";

async function open(handHooks = true) {
  const dir = mkdtempSync(join(tmpdir(), "host-scopes-"));
  dirs.push(dir);
  const chat = join(dir, "chat");
  const repo = join(dir, "repo");
  const other = join(dir, "other");
  const mine = join(dir, "mine");
  const late = join(dir, "late");
  [chat, repo, other, mine, late].forEach((path) => mkdirSync(path));
  execFileSync("git", ["init", "-q", repo]);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      {
        id: "builtin",
        module: "@agent-harness/plugin-tools/Builtin",
        options: {
          tools: [...FILES],
          // the hooks by hand (the project session has one ask repo), or none: then the host gives its own
          ...(handHooks
            ? {
                sessionFolders: (context: { conversationId: string | null }) => [{ path: context.conversationId === PROJECT ? repo : chat, access: context.conversationId === PROJECT ? "ask" : "full" }],
                projectBound: (context: { conversationId: string | null }) => context.conversationId === PROJECT,
              }
            : {}),
        },
      },
    ] as never,
    workspaces: join(dir, "workspaces"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    projects: join(dir, "projects"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await host.addWorkspaceFolder({ caller: root, path: chat, access: "full" });
  return { host, chat, repo, other, mine, late, dir };
}

describe("what a session reaches of the folders", () => {
  // scope x { chat folder reachable, own repo reachable, another project's repo reachable, a write in the chat full folder unasked }
  test.each<[string, string | null, boolean, boolean, boolean]>([
    ["a chat session", null, true, false, true],
    ["a project session", PROJECT, false, true, false],
  ])("%s", async (_name, conversationId, chatReach, repoReach, writeUnasked) => {
    const { host, chat, repo, other } = await open();
    const tool = host.kernel.root.tools.get(BuiltinTool.FileWrite);
    const paths = (tool?.folders?.({ conversationId }) ?? []).map((folder) => folder.path);
    expect([paths.includes(chat), paths.includes(repo), paths.includes(other)]).toEqual([chatReach, repoReach, false]);
    expect(tool?.unasked?.({ path: join(chat, "a.txt") }, { allow: [], conversationId })).toBe(writeUnasked);
  }, 60_000);
});

// session kind x chat-list content x project folders toggle -> the folder names every consumer reaches
type Kind = "chat" | "chat with project" | "project session" | "no session";
type Content = "seeded copy" | "chat-only folder" | "library change after the seed";
const REACH: [Kind, Content, boolean, string[]][] = [
  ["chat", "seeded copy", false, ["chat"]],
  ["chat", "seeded copy", true, ["chat"]],
  ["chat", "chat-only folder", false, ["chat", "mine"]],
  ["chat", "library change after the seed", false, ["chat"]],
  ["chat with project", "seeded copy", false, ["chat"]],
  ["chat with project", "seeded copy", true, ["chat", "repo"]],
  ["chat with project", "chat-only folder", true, ["chat", "mine", "repo"]],
  ["chat with project", "library change after the seed", true, ["chat", "repo"]],
  ["project session", "seeded copy", false, ["repo"]],
  ["project session", "chat-only folder", true, ["repo"]],
  ["no session", "seeded copy", true, []],
];

describe("the one reach every consumer reads", () => {
  test.each(REACH)("%s, %s, project folders %p", async (kind, content, toggle, names) => {
    const { host, chat, repo, mine, late, dir } = await open(false);
    const project = await host.createProject({ caller: root, name: "Shop", repos: [repo] });
    host.removeWorkspaceFolder({ caller: root, path: repo }); // a project puts its repos in the library: the toggle is what is under test, not that
    const projectSession = (await host.createSession({ caller: root, project: project.project.id })).session.id;
    const id =
      kind === "project session"
        ? projectSession
        : kind === "chat with project"
          ? (await host.createSession({ caller: root, parentSessionId: projectSession })).session.id
          : kind === "chat"
            ? (await host.createSession({ caller: root })).session.id
            : "no-such-session";
    const real = kind !== "no session";
    if (real) {
      await host.sessionReach(id); // the lazy seed: a copy of the library
      await host.setSessionProjectFolders({ caller: root, sessionId: id, enabled: toggle });
      if (content === "chat-only folder" && kind !== "project session") {
        await host.addSessionFolder({ caller: root, sessionId: id, scope: "chat" as never, path: mine, access: "ask" as never });
      }
      if (content === "library change after the seed") {
        await host.addWorkspaceFolder({ caller: root, path: late, access: "full" });
      }
    }
    const named = (paths: readonly string[]) => paths.map((path) => basename(path));
    const conversationId = real ? id : null;
    expect(named((await host.sessionReach(id)).map((folder) => folder.path))).toEqual(names);
    const tool = host.kernel.root.tools.get(BuiltinTool.FileWrite);
    expect(named((tool?.folders?.({ conversationId }) ?? []).map((folder) => folder.path))).toEqual(names);
    expect(tool?.unasked?.({ path: join(chat, "a.txt") }, { allow: [], conversationId })).toBe(names.includes("chat"));
    expect(named(await host.sessionGitFolders(id))).toEqual(names);
    const roots = (await rootsOf(host, { caller: root, ...(real ? { sessionId: id } : {}) })).filter((entry) => entry.kind === "granted");
    expect(named(roots.map((entry) => entry.path))).toEqual(names);
    const start = resolveTerminalCwd(
      { cwd: join(chat, "sub"), ...(real ? { sessionId: id } : {}) },
      {
        platform: process.platform,
        sessionFolder: async () => null,
        projectFolder: async () => null,
        sessionFolders: async (sessionId) => (sessionId === undefined ? [] : (await host.sessionReach(sessionId)).map((folder) => folder.path)),
        workspacesBase: join(dir, "workspaces-none"),
        ensureFolder: () => undefined,
      },
    );
    if (names.includes("chat")) {
      await expect(start).resolves.toMatchObject({ cwd: join(chat, "sub") });
    } else {
      await expect(start).rejects.toMatchObject({ code: "terminal_cwd_invalid" });
    }
    expect(late).not.toBe(chat);
  }, 60_000);
});
