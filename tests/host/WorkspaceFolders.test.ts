import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { FILES } from "../support/FileTools";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { foldersNote, sessionFolders, workspaceNote } from "@agent-harness/host/Workspace";
import { quietChat } from "./QuietChat";

// The folders a person gave the file tools: kept for every session in one file, told to the model, reachable by its tools, and a write in one given
// with full access runs without asking (the loop's approval, end to end) while one given with ask access waits for a person.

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

type Opened = { readonly host: IHost; readonly dir: string; readonly given: string; readonly list: string };

async function open(replies: readonly unknown[] | ((given: string) => readonly unknown[]) = [], options: Partial<HostOptions> = {}): Promise<Opened> {
  const dir = mkdtempSync(join(tmpdir(), "host-folders-"));
  dirs.push(dir);
  const given = join(dir, "given");
  mkdirSync(given);
  writeFileSync(join(given, "notes.txt"), "from the given folder");
  const list = join(dir, "state", "workspace-folders.json");
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: typeof replies === "function" ? replies(given) : replies } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { tools: [...FILES] } },
    ] as never,
    workspaces: join(dir, "workspaces"),
    workspaceFolders: list,
    projects: join(dir, "projects"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    ...options,
  });
  hosts.push(host);
  await quietChat(host);
  return { host, dir, given, list };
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

describe("the list", () => {
  test("a folder is added, listed, changed, kept in the file and removed", async () => {
    const { host, given, list } = await open();
    expect(host.listWorkspaceFolders().items).toEqual([]);
    const added = await host.addWorkspaceFolder({ caller: ann, path: given, access: "ask" });
    expect(host.listWorkspaceFolders().items).toEqual([{ path: added.path, access: added.access }]);
    expect(JSON.parse(readFileSync(list, "utf8")).folders).toEqual([{ path: added.path, access: added.access }]);
    expect((await host.addWorkspaceFolder({ caller: ann, path: given, access: "full" })).access).toBe("full");
    expect(host.listWorkspaceFolders().items).toHaveLength(1);
    expect(host.removeWorkspaceFolder({ caller: ann, path: given })).toEqual({});
    expect(host.listWorkspaceFolders().items).toEqual([]);
    expect(() => host.removeWorkspaceFolder({ caller: ann, path: given })).toThrow(expect.objectContaining({ code: "workspace_folder_not_found" }));
  });

  test.each([
    ["relative", () => "some/folder"],
    ["missing", (given: string) => join(given, "nothing")],
    ["a file", (given: string) => join(given, "notes.txt")],
  ])("a path that is %s is refused as invalid", async (_what, path) => {
    const { host, given } = await open();
    await expect(host.addWorkspaceFolder({ caller: ann, path: path(given), access: "ask" })).rejects.toMatchObject({ code: "workspace_folder_invalid" });
    expect(host.listWorkspaceFolders().items).toEqual([]);
  });

  test("full access is an operator's: another caller adds the folder with ask access", async () => {
    const { host, given } = await open([], { access: policy });
    await expect(host.addWorkspaceFolder({ caller: ann, path: given, access: "full" })).rejects.toMatchObject({ code: "workspace_folder_forbidden" });
    expect((await host.addWorkspaceFolder({ caller: ann, path: given, access: "ask" })).access).toBe("ask");
    // making it more permissive is still the operator's; taking it away is anyone's
    await expect(host.addWorkspaceFolder({ caller: ann, path: given, access: "full" })).rejects.toMatchObject({ code: "workspace_folder_forbidden" });
    expect((await host.addWorkspaceFolder({ caller: root, path: given, access: "full" })).access).toBe("full");
    expect(host.removeWorkspaceFolder({ caller: ann, path: given })).toEqual({});
  });

  test("a host with no list refuses every method as not configured", async () => {
    const { host } = await open([], { workspaceFolders: undefined as never });
    expect(() => host.listWorkspaceFolders()).toThrow(expect.objectContaining({ code: "workspace_folders_not_configured" }));
  });
});

describe("what the model can do in a given folder", () => {
  const call = (tool: string, input: (given: string) => Record<string, unknown>) => (given: string) => [{ tools: [{ name: tool, input: input(given) }] }, { text: "Done." }];

  /**
   * Run one turn; `ended` is false when it holds a call for a person (`awaiting_approval`). A held turn is cancelled and let settle, so the
   * host's dispose has nothing left to wait for (its 10 s grace) and no heartbeat beats on a store whose folder the cleanup removes.
   */
  async function ask(opened: Opened, message: string): Promise<{ readonly sessionId: string; readonly ended: boolean }> {
    const { host } = opened;
    const { session } = await host.createSession({ caller: root });
    const sessionId = session.id;
    const started = await host.startTurn({ caller: root, sessionId, message });
    const turnId = started.turn!.id;
    const stateOf = async (): Promise<string> => (await host.getTurn({ caller: root, sessionId, turnId })).turn.state;
    const poll = async (done: (state: string) => boolean, what: string): Promise<string> => {
      const until = Date.now() + 20_000;
      for (;;) {
        const state = await stateOf();
        if (done(state)) {
          return state;
        }
        if (Date.now() > until) {
          throw new Error(`STALE: ${what}; the turn is ${state}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    const running = (state: string): boolean => state === "pending" || state === "running";
    const state = await poll((one) => !running(one), "the turn neither ended nor held a call");
    if (state !== "awaiting_approval") {
      return { sessionId, ended: true };
    }
    await host.cancelTurn({ caller: root, sessionId, turnId });
    await poll((one) => one !== "awaiting_approval" && !running(one), "the held turn did not stop after its cancel");
    return { sessionId, ended: false };
  }

  test("the model is told the folder, and the way it may write there", async () => {
    const opened = await open([], { access: policy });
    const other = join(opened.dir, "other");
    mkdirSync(other);
    await opened.host.addWorkspaceFolder({ caller: root, path: opened.given, access: "full" });
    await opened.host.addWorkspaceFolder({ caller: root, path: other, access: "ask" });
    const folders = sessionFolders(opened.host.kernel.root, false);
    expect(folders).toEqual(opened.host.listWorkspaceFolders().items);
    const note = foldersNote(folders).text;
    expect(note).toContain(`${opened.given} (folder access: full)`);
    expect(note).toContain(`${other} (folder access: ask)`);
    expect(note).toContain("You cannot access anything outside your working folder and these folders");
    // the system text carries none of the list: a folder another session gave does not move it
    expect(workspaceNote("/work/s1")).not.toContain(opened.given);
  });

  test("a read in the folder runs, by its absolute path", async () => {
    const opened = await open(call(BuiltinTool.FileRead, (given) => ({ op: "read", path: join(given, "notes.txt") })), { access: policy });
    await opened.host.addWorkspaceFolder({ caller: root, path: opened.given, access: "ask" });
    const { sessionId, ended } = await ask(opened, "read it");
    expect(ended).toBe(true);
    const transcript = JSON.stringify(await opened.host.getTranscript({ caller: root, sessionId }));
    expect(transcript).toContain("from the given folder");
  });

  test("a write in a folder given with full access runs without asking", async () => {
    const opened = await open(call(BuiltinTool.FileWrite, (given) => ({ op: "write", path: join(given, "full.txt"), content: "hello" })), { access: policy });
    await opened.host.addWorkspaceFolder({ caller: root, path: opened.given, access: "full" });
    const { ended } = await ask(opened, "write it");
    expect(ended).toBe(true);
    expect(readFileSync(join(opened.given, "full.txt"), "utf8")).toBe("hello");
  });

  test("a write in a folder given with ask access waits for a person: nothing is written", async () => {
    const opened = await open(call(BuiltinTool.FileWrite, (given) => ({ op: "write", path: join(given, "ask.txt"), content: "hello" })), { access: policy });
    await opened.host.addWorkspaceFolder({ caller: root, path: opened.given, access: "ask" });
    await ask(opened, "write it");
    expect(existsSync(join(opened.given, "ask.txt"))).toBe(false);
  });

  test("a folder that was taken away cannot be reached by the next call", async () => {
    const opened = await open(call(BuiltinTool.FileRead, (given) => ({ op: "read", path: join(given, "notes.txt") })), { access: policy });
    await opened.host.addWorkspaceFolder({ caller: root, path: opened.given, access: "ask" });
    opened.host.removeWorkspaceFolder({ caller: root, path: opened.given });
    const { sessionId } = await ask(opened, "read it");
    expect(JSON.stringify(await opened.host.getTranscript({ caller: root, sessionId }))).toContain("outside_root");
  });
});
