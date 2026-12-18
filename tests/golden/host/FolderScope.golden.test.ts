import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { WorkspaceAccess } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { FolderOrigin, FolderScope } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

import { PROCESS_PREFIX } from "../../../scripts/Golden";
import { defineManifest } from "../support/Manifest";
import { goldenLabel } from "../support/Titles";

/**
 * G65: the folders of a chat (docs/specs/2026-12-18-chat-folder-scopes-plan.md). A real host with the fake provider, no model call and
 * no credential: the chat list is per chat and the library does not hold it; the project folders toggle changes the reach of one chat.
 */
export const manifest = defineManifest({ id: "G65", tier: "live", cost: "free", lane: "parallel" });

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

async function open() {
  const dir = mkdtempSync(join(tmpdir(), `${PROCESS_PREFIX}g65-scope-`));
  dirs.push(dir);
  const [chat, repo, mine] = ["chat", "repo", "mine"].map((name) => join(dir, name)) as [string, string, string];
  [chat, repo, mine].forEach((path) => mkdirSync(path));
  execFileSync("git", ["init", "-q", repo]);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin" },
    ] as never,
    workspaces: join(dir, "workspaces"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    projects: join(dir, "projects"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await host.addWorkspaceFolder({ caller: root, path: chat, access: WorkspaceAccess.Full });
  return { host, repo, mine };
}

const names = (paths: readonly string[]) => paths.map((path) => basename(path));

describe(goldenLabel("G65"), () => {
  test("a folder added with scope chat is in that chat's list only, not in the library", async () => {
    const { host, mine } = await open();
    const a = (await host.createSession({ caller: root })).session.id;
    const b = (await host.createSession({ caller: root })).session.id;
    await host.addSessionFolder({ caller: root, sessionId: a, scope: FolderScope.Chat, path: mine, access: WorkspaceAccess.Ask });
    const listA = await host.listSessionFolders({ caller: root, sessionId: a });
    expect(listA.items.map((row) => [basename(row.path), row.origin])).toEqual([["chat", FolderOrigin.Global], ["mine", FolderOrigin.Chat]]);
    expect(names((await host.listSessionFolders({ caller: root, sessionId: b })).items.map((row) => row.path))).toEqual(["chat"]);
    expect(names(host.listWorkspaceFolders().items.map((row) => row.path))).toEqual(["chat"]);
  }, 60_000);

  test("the project folders toggle adds and removes the project repo in one chat's reach", async () => {
    const { host, repo } = await open();
    const project = await host.createProject({ caller: root, name: "Shop", repos: [repo] });
    const projectSession = (await host.createSession({ caller: root, project: project.project.id })).session.id;
    const [a, b] = [
      (await host.createSession({ caller: root, parentSessionId: projectSession })).session.id,
      (await host.createSession({ caller: root, parentSessionId: projectSession })).session.id,
    ] as [string, string];
    const reach = async (id: string) => names((await host.sessionReach(id)).map((folder) => folder.path));
    expect([await reach(a), await reach(b)]).toEqual([["chat"], ["chat"]]);
    await host.setSessionProjectFolders({ caller: root, sessionId: a, enabled: true });
    expect([await reach(a), await reach(b)]).toEqual([["chat", "repo"], ["chat"]]);
    await host.setSessionProjectFolders({ caller: root, sessionId: a, enabled: false });
    expect([await reach(a), await reach(b)]).toEqual([["chat"], ["chat"]]);
  }, 60_000);
});
