import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { foldersNote, sessionFolders } from "@agent-harness/host/Workspace";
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

async function open() {
  const dir = mkdtempSync(join(tmpdir(), "host-scopes-"));
  dirs.push(dir);
  const chat = join(dir, "chat");
  const repo = join(dir, "repo");
  const other = join(dir, "other");
  [chat, repo, other].forEach((path) => mkdirSync(path));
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
          // the host's hooks, given by hand: the project session has one ask repo
          sessionFolders: (context: { conversationId: string | null }) => (context.conversationId === PROJECT ? [{ path: repo, access: "ask" }] : []),
          projectBound: (context: { conversationId: string | null }) => context.conversationId === PROJECT,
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
  return { host, chat, repo, other };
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
  });

  test("the folders note of a project session lists no chat folder", async () => {
    const { host, chat } = await open();
    expect(foldersNote(sessionFolders(host.kernel.root, false)).text).toContain(chat);
    expect(sessionFolders(host.kernel.root, true)).toEqual([]);
  });
});
