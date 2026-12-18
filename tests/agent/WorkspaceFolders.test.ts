import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";

import { z } from "zod";

import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { AiToolAccess, AiToolInvocationSchema, aiToolListEverything, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome, IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime, tool } from "@agent-harness/agent/tools/Local";
import { withOwnTools } from "@agent-harness/agent/tools/Own";
import { RedactToolRuntime, withAccess } from "@agent-harness/agent/tools/Overrides";
import { AiToolRouter } from "@agent-harness/agent/tools/Router";
import { ScreenedRuntime } from "@agent-harness/agent/tools/Screen";
import { AiGrantedTools, AiToolUnion } from "@agent-harness/agent/tools/Union";

import { FILES } from "../support/FileTools";
import { WorkspaceFolderRefused, WorkspaceFolderStore, inFullFolder, samePlace, workspaceFolderStore } from "@agent-harness/agent/tools/WorkspaceFolders";
import { WorkspaceAccess, sessionWorkspaces } from "@agent-harness/agent/tools/Workspaces";
import type { ToolCallContext, WorkspaceFolder } from "@agent-harness/agent/tools/Workspaces";

// The folders a person gave the file tools besides the session's own: the same guard (links, `..`, secrets) holds in them, a write in one given with
// full access is not asked about, and the list is kept in a file shared by every store of it.

const SESSION = "11111111-1111-4111-8111-111111111111";

// the tables below are built when the file loads, so the folders exist from then on and each test starts them over
const base = mkdtempSync(join(tmpdir(), "ah-folders-"));
const work = join(base, "work");
const given = join(base, "given");

beforeEach(() => {
  for (const name of ["work", "given", "other", "outside", "full", "ask", "state", ".ssh"]) {
    rmSync(join(base, name), { recursive: true, force: true });
  }
  mkdirSync(given, { recursive: true });
  writeFileSync(join(given, "notes.txt"), "from the given folder");
  writeFileSync(join(given, ".env"), "TOKEN=secret");
});
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

const toolsWith = (...folders: WorkspaceFolder[]): LocalRuntime => builtinTools(sessionWorkspaces({ option: work, fallback: "unused" }), { tools: FILES, folders: () => folders });

async function call(runtime: LocalRuntime, tool: string, input: Record<string, unknown>): Promise<AiToolOutcome> {
  return await runtime.invoke(AiToolInvocationSchema.parse({ callId: "c1", tool, input, enabled: aiToolListOf([tool]), conversationId: SESSION.replaceAll("-", "") }));
}
const textOf = (outcome: AiToolOutcome): string => (outcome.kind === "completed" ? outcome.output : outcome.kind === "failed" ? `${outcome.error.code}: ${outcome.error.message}` : outcome.kind);

describe("file tools in a given folder", () => {
  const ask: WorkspaceFolder = { path: "", access: WorkspaceAccess.Ask };
  const open = (): LocalRuntime => toolsWith({ ...ask, path: given });

  test.each([
    ["file_read", { op: "read", path: join(given, "notes.txt") }, "from the given folder"],
    ["file_read", { op: "list", path: given }, "notes.txt"],
    ["glob", { pattern: "*.txt", path: given }, "notes.txt"],
    ["grep", { pattern: "given folder", path: given }, "notes.txt"],
  ])("%s works on an absolute path inside it", async (tool, input, shown) => {
    expect(textOf(await call(open(), tool, input))).toContain(shown);
  });

  test("a relative path is still the session's own folder", async () => {
    await call(open(), "file_write", { op: "write", path: "mine.txt", content: "x" });
    expect(existsSync(join(work, SESSION, "mine.txt"))).toBe(true);
    expect(textOf(await call(open(), "file_read", { op: "read", path: "notes.txt" }))).toContain("not_a_file");
  });

  test("file_write ops write and edit work in it", async () => {
    await call(open(), "file_write", { op: "write", path: join(given, "new.txt"), content: "hello" });
    expect(readFileSync(join(given, "new.txt"), "utf8")).toBe("hello");
    await call(open(), "file_write", { op: "edit", path: join(given, "new.txt"), old_text: "hello", new_text: "bye" });
    expect(readFileSync(join(given, "new.txt"), "utf8")).toBe("bye");
  });

  test.each([
    ["a folder that was not given", () => join(base, "other"), "outside_root"],
    ["a path that climbs out of it", () => join(given, "..", "other"), "outside_root"],
    ["its secrets", () => join(given, ".env"), "secret_path"],
  ])("%s is refused", async (_what, path, code) => {
    mkdirSync(join(base, "other"), { recursive: true });
    writeFileSync(join(base, "other", "x.txt"), "x");
    const asked = path();
    expect(textOf(await call(open(), "file_read", { op: "read", path: asked.endsWith("other") ? join(asked, "x.txt") : asked }))).toContain(code);
  });

  test("a link inside it that points out is refused", async () => {
    mkdirSync(join(base, "outside"), { recursive: true });
    writeFileSync(join(base, "outside", "x.txt"), "x");
    try {
      symlinkSync(join(base, "outside"), join(given, "link"), "junction");
    } catch {
      return; // links are not allowed here: nothing to prove
    }
    expect(textOf(await call(open(), "file_read", { op: "read", path: join(given, "link", "x.txt") }))).toContain("outside_root");
  });

  test("a folder that is not there any more is left out, not an error", async () => {
    const runtime = toolsWith({ ...ask, path: join(base, "gone") });
    expect(textOf(await call(runtime, "file_read", { op: "read", path: join(given, "notes.txt") }))).toContain("outside_root");
  });

  test("without any given folder the refusal is the plain one", async () => {
    expect(textOf(await call(toolsWith(), "file_read", { op: "read", path: join(given, "notes.txt") }))).toMatch(/outside_root: .*give a path relative to the working folder$/);
  });
});

describe("full access", () => {
  const folders: WorkspaceFolder[] = [
    { path: "FULL", access: WorkspaceAccess.Full },
    { path: "ASK", access: WorkspaceAccess.Ask },
  ];
  test.each([
    ["a path in the full folder", (b: string) => join(b, "full", "a.txt"), true],
    ["the full folder itself", (b: string) => join(b, "full"), true],
    ["a path in the ask folder", (b: string) => join(b, "ask", "a.txt"), false],
    ["a relative path", () => "a.txt", false],
    ["a path that climbs out of the full folder", (b: string) => join(b, "full", "..", "ask", "a.txt"), false],
    ["no path", () => undefined, false],
  ])("%s: unasked is %p", (_what, path, expected) => {
    mkdirSync(join(base, "full"), { recursive: true });
    mkdirSync(join(base, "ask"), { recursive: true });
    const real = folders.map((folder) => ({ ...folder, path: join(base, folder.path.toLowerCase()) }));
    expect(inFullFolder(real, path(base))).toBe(expected);
  });
});

describe("the list of folders", () => {
  const file = join(base, "state", "folders.json");

  test("a folder is kept in the file, listed, changed and removed", () => {
    const store = new WorkspaceFolderStore(file);
    expect(store.list()).toEqual([]);
    store.add(given, WorkspaceAccess.Ask);
    expect(store.add(given, WorkspaceAccess.Full).access).toBe(WorkspaceAccess.Full);
    expect(store.list()).toHaveLength(1);
    expect(new WorkspaceFolderStore(file).list().map((folder) => folder.access)).toEqual([WorkspaceAccess.Full]);
    expect(store.remove(given)).toBe(true);
    expect(store.remove(given)).toBe(false);
    expect(new WorkspaceFolderStore(file).list()).toEqual([]);
  });

  test("the store of one file is one object", () => {
    expect(workspaceFolderStore(file)).toBe(workspaceFolderStore(file));
  });

  test.each<[string, () => string, WorkspaceFolderRefused["code"]]>([
    ["a relative path", () => "relative/folder", "not_absolute"],
    ["a folder that is not there", () => join(base, "nothing"), "not_a_folder"],
    ["a file", () => join(given, "notes.txt"), "not_a_folder"],
    ["a whole drive", () => parse(base).root, "drive_root"],
    ["a folder of keys", () => join(base, ".ssh"), "secret_path"],
  ])("%s is refused", (_what, path, code) => {
    mkdirSync(join(base, ".ssh"), { recursive: true });
    const store = new WorkspaceFolderStore(file);
    expect(() => store.add(path(), WorkspaceAccess.Ask)).toThrow(WorkspaceFolderRefused);
    try {
      store.add(path(), WorkspaceAccess.Ask);
    } catch (error) {
      expect((error as WorkspaceFolderRefused).code).toBe(code);
    }
    expect(store.list()).toEqual([]);
  });

  test("the cleanup marker is kept in the file and survives a later add and remove", () => {
    const store = new WorkspaceFolderStore(file);
    expect(store.isCleaned).toBe(false);
    store.cleanup(() => false);
    store.add(given, WorkspaceAccess.Ask);
    store.remove(given);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ folders: [], library_cleaned: true });
    expect(new WorkspaceFolderStore(file).isCleaned).toBe(true);
  });

  test.each<[string, WorkspaceAccess, boolean, boolean]>([
    ["ask and a project repo holds it: removed", WorkspaceAccess.Ask, true, true],
    ["full and a project repo holds it: kept", WorkspaceAccess.Full, true, false],
    ["ask and no project repo holds it: kept", WorkspaceAccess.Ask, false, false],
  ])("the cleanup, %s", (_what, access, held, removed) => {
    const store = new WorkspaceFolderStore(file);
    const real = store.add(given, access).path;
    expect(store.cleanup((path) => held && samePlace(path, real))).toEqual(removed ? [real] : []);
    expect(store.list()).toHaveLength(removed ? 0 : 1);
    // the marker is set: a second run removes nothing
    store.add(given, access);
    expect(store.cleanup(() => true)).toEqual([]);
    expect(store.list()).toHaveLength(1);
  });

  test("a damaged file is an empty list", () => {
    mkdirSync(join(base, "state"), { recursive: true });
    writeFileSync(file, "{ not json");
    expect(new WorkspaceFolderStore(file).list()).toEqual([]);
  });
});

// The loop asks the runtime it holds, and that is its tools wrapped in other runtimes (access overrides, a screen, the agent's own tools, a router ...): every wrapper
// must pass the question on, or a write in a full-access folder is asked about in the app though the list says full.
describe("the question reaches the tool through every wrapper", () => {
  class Source extends LocalRuntime {
    unasked(call: { readonly tool: string; readonly input: Readonly<Record<string, unknown>> }): boolean {
      return call.tool === "file_write" && call.input["path"] === "inside";
    }
  }
  const source = (): Source => {
    const runtime = new Source();
    runtime.tool({ name: "file_write", input: z.object({ path: z.string() }), access: AiToolAccess.Delete, run: () => "ok" });
    return runtime;
  };
  const own = (): LocalRuntime => LocalRuntime.of(tool({ name: "skills", input: z.object({}), access: AiToolAccess.Read, run: () => "ok" }));
  const redactor = { redact: async (text: string) => ({ text, redactions: [] }) } as never;
  const wrappers: [string, () => { runtime: IAiToolRuntime; tool: string }][] = [
    ["none", () => ({ runtime: source(), tool: "file_write" })],
    ["an access override", () => ({ runtime: withAccess(source(), { file_write: AiToolAccess.Delete }), tool: "file_write" })],
    ["a screen", () => ({ runtime: new ScreenedRuntime(source(), redactor), tool: "file_write" })],
    ["a redaction of fields", () => ({ runtime: new RedactToolRuntime(source(), { file_write: ["path"] }), tool: "file_write" })],
    ["a union", () => ({ runtime: new AiToolUnion([source(), own()]), tool: "file_write" })],
    ["a grant", () => ({ runtime: new AiGrantedTools(source(), ["file_write"]), tool: "file_write" })],
    ["the agent's own tools", () => ({ runtime: withOwnTools(source(), own())!, tool: "file_write" })],
    ["a router", () => ({ runtime: new AiToolRouter([{ name: "fs", runtime: source() }]), tool: "fs___file_write" })],
    ["the own tools inside a router", () => ({ runtime: new AiToolRouter([{ name: "fs", runtime: withOwnTools(source(), own())! }]), tool: "fs___file_write" })],
  ];
  test.each(wrappers)("%s", async (_what, build) => {
    const { runtime, tool: name } = build();
    await runtime.tools(aiToolListEverything());
    expect(runtime.unasked?.({ tool: name, input: { path: "inside" } })).toBe(true);
    expect(runtime.unasked?.({ tool: name, input: { path: "outside" } })).toBe(false);
  });

  test("a tool of the agent itself is never unasked", async () => {
    const runtime = withOwnTools(source(), own())!;
    await runtime.tools(aiToolListEverything());
    expect(runtime.unasked?.({ tool: "skills", input: { path: "inside" } })).toBe(false);
  });
});

describe("folders of one session (a project's repos)", () => {
  const folders = (context?: ToolCallContext): readonly WorkspaceFolder[] => (context?.sessionId === SESSION ? [{ path: given, access: WorkspaceAccess.Ask }] : []);
  const runtime = (): LocalRuntime => builtinTools(sessionWorkspaces({ option: work, fallback: "unused" }), { tools: FILES, folders });

  test("the bound session reads an absolute path in its repo, another session is refused", async () => {
    expect(textOf(await call(runtime(), "file_read", { op: "read", path: join(given, "notes.txt") }))).toContain("from the given folder");
    const other = await runtime().invoke(
      AiToolInvocationSchema.parse({ callId: "c2", tool: "file_read", input: { op: "read", path: join(given, "notes.txt") }, enabled: aiToolListOf(["file_read"]), conversationId: "22222222222242228222222222222222" }),
    );
    expect(textOf(other)).toContain("outside_root");
  });

  test("the guard still refuses a path that climbs out of the repo", async () => {
    expect(textOf(await call(runtime(), "file_read", { op: "read", path: join(given, "..", "other", "x.txt") }))).toContain("outside_root");
  });
});
