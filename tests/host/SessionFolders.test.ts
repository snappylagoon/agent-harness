import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { quietChat } from "./QuietChat";

// The folders of one chat: the library is copied in once, a change in `chat` scope touches the chat only, `global` also (add) or only (remove,
// set_access) the library, `full` access is an operator's in both scopes, and a library change is announced on the bus.

const ann = AiCallerSchema.parse({ id: "ann" });
const root = AiCallerSchema.parse({ id: "root" });
const dirs: string[] = [];
const hosts: IHost[] = [];

/** `root` is the operator; `ann` owns sessions and is not. */
const policy: IAccessPolicy = (() => {
  const owner = new OwnerOnly();
  return {
    canView: (c, s) => owner.canView(c, s),
    canRun: (c, s) => owner.canRun(c, s),
    canAdmin: (c, s) => owner.canAdmin(c, s),
    canSearchMemory: () => true,
    canSearchHistory: () => true,
    canReadFull: () => true,
    canConfigureTypes: (c) => c.id === "root" || c.id === "quiet-chat",
    visibility: (c) => owner.visibility(c),
  };
})();

async function open() {
  const dir = mkdtempSync(join(tmpdir(), "host-sfolders-"));
  dirs.push(dir);
  const folders = ["a", "b", "c"].map((name) => {
    const path = join(dir, name);
    mkdirSync(path);
    return path;
  });
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    workspaces: join(dir, "workspaces"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    projects: join(dir, "projects"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    access: policy,
  });
  hosts.push(host);
  await quietChat(host);
  const [a, b, c] = folders as [string, string, string];
  return { host, a, b, c };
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

const newChat = async (host: IHost) => (await host.createSession({ caller: ann })).session.id;
const rows = async (host: IHost, sessionId: string) => (await host.listSessionFolders({ caller: ann, sessionId })).items.map((row) => [row.path, row.access, row.origin]);
const library = (host: IHost) => host.listWorkspaceFolders().items.map((row) => [row.path, row.access]);

describe("the transitions", () => {
  test("the first read copies the library once; later library changes do not reach it", async () => {
    const { host, a, b } = await open();
    await host.addWorkspaceFolder({ caller: root, path: a, access: "ask" });
    const sessionId = await newChat(host);
    expect(await rows(host, sessionId)).toEqual([[a, "ask", "global"]]);
    await host.addWorkspaceFolder({ caller: root, path: b, access: "ask" });
    expect(await rows(host, sessionId)).toEqual([[a, "ask", "global"]]);
  });

  test("two first calls at once make one copy", async () => {
    const { host, a } = await open();
    await host.addWorkspaceFolder({ caller: root, path: a, access: "ask" });
    const sessionId = await newChat(host);
    await Promise.all([host.listSessionFolders({ caller: ann, sessionId }), host.listSessionFolders({ caller: ann, sessionId })]);
    expect(await rows(host, sessionId)).toHaveLength(1);
  });

  test("add in chat scope touches the chat only and the origin is chat", async () => {
    const { host, a } = await open();
    const sessionId = await newChat(host);
    await host.addSessionFolder({ caller: ann, sessionId, scope: "chat", path: a, access: "ask" });
    expect(await rows(host, sessionId)).toEqual([[a, "ask", "chat"]]);
    expect(library(host)).toEqual([]);
  });

  test("add in global scope writes the library and the chat, and makes no project", async () => {
    const { host, a } = await open();
    const sessionId = await newChat(host);
    const before = (await host.listProjects({ caller: ann })).length;
    await host.addSessionFolder({ caller: ann, sessionId, scope: "global", path: a, access: "ask" });
    expect(library(host)).toEqual([[a, "ask"]]);
    expect(await rows(host, sessionId)).toEqual([[a, "ask", "global"]]);
    expect((await host.listProjects({ caller: ann }))).toHaveLength(before);
  });

  test("remove in chat scope keeps the library; in global scope it keeps the chat copy", async () => {
    const { host, a, b } = await open();
    await host.addWorkspaceFolder({ caller: root, path: a, access: "ask" });
    await host.addWorkspaceFolder({ caller: root, path: b, access: "ask" });
    const sessionId = await newChat(host);
    await host.removeSessionFolder({ caller: ann, sessionId, scope: "chat", path: a });
    expect(await rows(host, sessionId)).toEqual([[b, "ask", "global"]]);
    expect(library(host)).toEqual([[a, "ask"], [b, "ask"]]);
    await host.removeSessionFolder({ caller: ann, sessionId, scope: "global", path: b });
    expect(library(host)).toEqual([[a, "ask"]]);
    expect(await rows(host, sessionId)).toEqual([[b, "ask", "chat"]]);
  });

  test.each([
    ["chat", [["x", "full", "global"]], [["x", "ask"]]],
    ["global", [["x", "ask", "global"]], [["x", "full"]]],
  ] as const)("set_access in %s scope changes that scope only", async (scope, chatRows, libraryRows) => {
    const { host, a } = await open();
    await host.addWorkspaceFolder({ caller: root, path: a, access: "ask" });
    const sessionId = await newChatOf(host, root);
    await host.setSessionFolderAccess({ caller: root, sessionId, scope, path: a, access: "full" });
    const swap = (list: readonly (readonly string[])[]) => list.map(([, ...rest]) => [a, ...rest]);
    expect((await host.listSessionFolders({ caller: root, sessionId })).items.map((row) => [row.path, row.access, row.origin])).toEqual(swap(chatRows));
    expect(library(host)).toEqual(swap(libraryRows));
  });

  test("set_project_folders is kept per chat", async () => {
    const { host } = await open();
    const [one, two] = [await newChat(host), await newChat(host)];
    await host.setSessionProjectFolders({ caller: ann, sessionId: one, enabled: true });
    expect((await host.listSessionFolders({ caller: ann, sessionId: one })).project_folders_enabled).toBe(true);
    expect((await host.listSessionFolders({ caller: ann, sessionId: two })).project_folders_enabled).toBe(false);
  });
});

const newChatOf = async (host: IHost, caller: typeof ann) => (await host.createSession({ caller })).session.id;

describe("who may and what is refused", () => {
  test.each(["chat", "global"] as const)("full access in %s scope is an operator's", async (scope) => {
    const { host, a } = await open();
    const owned = await newChatOf(host, root);
    await expect(host.addSessionFolder({ caller: ann, sessionId: await newChat(host), scope, path: a, access: "full" })).rejects.toMatchObject({ code: "workspace_folder_forbidden" });
    expect((await host.addSessionFolder({ caller: root, sessionId: owned, scope, path: a, access: "full" })).access).toBe("full");
  });

  test("widening ask to full by set_access is an operator's", async () => {
    const { host, a } = await open();
    const sessionId = await newChat(host);
    await host.addSessionFolder({ caller: ann, sessionId, scope: "chat", path: a, access: "ask" });
    await expect(host.setSessionFolderAccess({ caller: ann, sessionId, scope: "chat", path: a, access: "full" })).rejects.toMatchObject({ code: "workspace_folder_forbidden" });
  });

  test.each([
    ["an unknown chat", "session_not_found"],
    ["a chat of another owner", "session_not_found"],
  ])("%s is refused", async (what, code) => {
    const { host } = await open();
    const sessionId = what === "an unknown chat" ? "nope" : await newChatOf(host, root);
    await expect(host.listSessionFolders({ caller: ann, sessionId })).rejects.toMatchObject({ code });
  });

  test("a path that is not a folder is invalid", async () => {
    const { host, a } = await open();
    await expect(host.addSessionFolder({ caller: ann, sessionId: await newChat(host), scope: "chat", path: join(a, "nothing"), access: "ask" })).rejects.toMatchObject({ code: "workspace_folder_invalid" });
  });
});

describe("events and clean-up", () => {
  test("a chat change appears for that chat only", async () => {
    const { host, a } = await open();
    const [one, two] = [await newChat(host), await newChat(host)];
    const bus = await host.bus();
    const head = await bus.head();
    await host.addSessionFolder({ caller: ann, sessionId: two, scope: "chat", path: a, access: "ask" });
    const seen = (await bus.read([EventType.SessionFoldersChanged], head, 100)).events.map((event) => event.data["session_id"]);
    expect(seen).toContain(two);
    expect(seen).not.toContain(one);
  });

  test("workspace.folders add and remove publish the library event", async () => {
    const { host, a } = await open();
    const bus = await host.bus();
    const count = async (): Promise<number> => (await bus.read([EventType.WorkspaceFoldersChanged], 0, 100)).events.length;
    await host.addWorkspaceFolder({ caller: root, path: a, access: "ask" });
    expect(await count()).toBe(1);
    host.removeWorkspaceFolder({ caller: root, path: a });
    const until = Date.now() + 2000;
    while ((await count()) < 2 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await count()).toBe(2);
  });

  test("deleting the chat removes its rows", async () => {
    const { host, a } = await open();
    const sessionId = await newChat(host);
    await host.addSessionFolder({ caller: ann, sessionId, scope: "chat", path: a, access: "ask" });
    await host.deleteSession({ caller: ann, sessionId } as never);
    expect(await host.withEnv((env) => env.uow.sessionFolders.list(sessionId))).toEqual([]);
  });
});
