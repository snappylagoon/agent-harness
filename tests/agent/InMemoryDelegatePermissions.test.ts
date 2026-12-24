import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AiAgent, AiPermissionMode, BuiltinTool, FileWriteOp, HookDispatcher, WorkspaceAccess, builtinTools } from "@agent-harness/agent";
import type { AiPermissionSettings } from "@agent-harness/agent";
import { ProjectKind, ProjectRepoKind } from "@agent-harness/core";
import { BUILTIN_HOOKS } from "../../packages/host/src/BuiltinHooks";
import { projectNote } from "../../packages/host/src/ProjectBinding";
import { composeNotes, type SessionNoteContext } from "../../packages/host/src/Notes";
import { foldersNote } from "../../packages/host/src/Workspace";
import { permissionWordingTexts } from "../support/PermissionWording";
import { answer, ScriptedGenerator, toolCall } from "./EngineSupport";
import { AiDelegateRuntime } from "@agent-harness/agent/Delegates";
import { AiHost } from "@agent-harness/agent/harness/Host";
import { servicesOf } from "./harnessSupport";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const full = { mode: AiPermissionMode.Bypass };

async function bareWrite(options: {
  tool?: typeof BuiltinTool.FileWrite | typeof BuiltinTool.Bash;
  op?: FileWriteOp;
  parent?: AiPermissionSettings; child?: AiPermissionSettings; request?: AiPermissionSettings;
  linked?: boolean; protected?: boolean; outside?: boolean; viaHarness?: boolean;
}) {
  const dir = mkdtempSync(join(tmpdir(), "bare-delegate-permissions-"));
  dirs.push(dir);
  const root = join(dir, "workspace"), linked = join(dir, "linked");
  mkdirSync(root); mkdirSync(linked);
  const relative = options.protected ? "packages/host/src/BuiltinHooks.ts" : "out.txt";
  const target = join(options.outside ? dir : options.linked ? linked : root, relative);
  mkdirSync(join(target, ".."), { recursive: true });
  const tool = options.tool ?? BuiltinTool.FileWrite;
  const op = options.op ?? FileWriteOp.Write;
  if (tool === BuiltinTool.FileWrite && op === FileWriteOp.Edit) writeFileSync(target, "before");
  const folders = [{ path: linked, access: WorkspaceAccess.Ask }];
  const runtime = builtinTools(root, { tools: [BuiltinTool.FileWrite, BuiltinTool.Bash], folders: () => folders });
  const input = tool === BuiltinTool.Bash
    ? { command: `echo after > "${relative}"`, timeout_seconds: 5, ...(options.outside ? { workdir: dir } : options.linked ? { workdir: linked } : {}) }
    : op === FileWriteOp.Edit ? { op, path: target, old_text: "before", new_text: "after" } : { op, path: target, content: "after" };
  const model = new ScriptedGenerator(toolCall(tool, { input }), answer("done"));
  const child = new AiAgent("child", {
    model: "test:m", client: model, tools: runtime, settings: { permissions: options.child ?? {} },
    note: await composeNotes([{ name: "project", build: async () => projectNote({ projectId: "fixture", name: "Fixture", kind: ProjectKind.Folder, folder: root, workspace: null,
      repos: [{ name: "linked", path: linked, kind: ProjectRepoKind.Folder, branch: null, remotes: [], access: WorkspaceAccess.Ask }] }) }, { name: "folders", build: async () => foldersNote(folders) }], { redact: (text: string) => text } as SessionNoteContext),
  });
  let asks = 0;
  const parent = new AiAgent("parent", {
    model: "test:m", client: new ScriptedGenerator(toolCall("child", { input: { task: "write" } }), answer("done")),
    settings: { permissions: options.parent ?? full }, approver: async () => { asks += 1; return false; },
    delegates: [{ name: "child", description: "write a fixture", agent: child }],
  });
  const hooks = new HookDispatcher();
  for (const hook of BUILTIN_HOOKS) hooks.register(hook);
  parent.useHooks(hooks); child.useHooks(hooks);
  try {
    if (options.viaHarness) {
      const tools = new AiDelegateRuntime({ approver: () => async () => { asks += 1; return false; } }, [{ name: "child", description: "write a fixture", agent: child }]);
      const services = await servicesOf({ runtime: tools, permissions: options.parent ?? full });
      const host = new AiHost({ cliTool: (name) => name, plain: (name) => name }, services);
      await host.call("child", { task: "write" }, "fixture-call");
      services.cancellation.cancel("fixture ended");
    } else {
      await parent.request("write", { caller: { id: "fixture", kind: "user", name: null }, ...(options.request === undefined ? {} : { settings: { permissions: options.request } }) });
    }
    const bytes = existsSync(target) ? readFileSync(target) : null;
    return { asks, shown: JSON.stringify(model.requests[0]), exists: bytes !== null,
      content: bytes?.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "utf8").replace(/^\uFEFF/, "").trim() ?? null };
  } finally { await runtime.aclose(); }
}

describe("generated permission guidance", () => {
  test.each(["bash_description", "file_write_description", "note_project", "note_folders"])("%s defers to active permission decisions", async (id) => {
    const text = (await permissionWordingTexts())[id]!;
    expect(text).toContain("Active permissions");
    expect(text).not.toMatch(/writes ask first|approves every call|asks the person first|commands that change things ask first/);
  });

  test("a full-access child receives the generated notes and descriptions before an actual linked-folder write", async () => {
    const result = await bareWrite({ linked: true });
    expect(result.shown).toContain("access: ask");
    expect(result.shown).toContain("Active permissions, explicit rules and safety guards");
    expect([result.asks, result.content]).toEqual([0, "after"]);
  });
});

describe("bare delegates inherit the effective parent grant", () => {
  test.each([
    { mode: AiPermissionMode.Bypass, asks: 0, content: "after" },
    { mode: AiPermissionMode.Manual, asks: 1, content: null },
  ])("harness invocation preserves the effective $mode grant through an actual child write", async (row) => {
    const result = await bareWrite({ parent: { mode: row.mode }, viaHarness: true, linked: true });
    expect([result.asks, result.content]).toEqual([row.asks, row.content]);
  });

  test.each([
    { name: "edit", op: FileWriteOp.Edit },
    { name: "shell", tool: BuiltinTool.Bash },
    { name: "linked edit", op: FileWriteOp.Edit, linked: true },
    { name: "linked shell", tool: BuiltinTool.Bash, linked: true },
    { name: "protected source", protected: true },
  ])("Full access permits $name without an ask and mutates the file", async (row) => {
    const result = await bareWrite(row);
    expect([result.asks, result.content]).toEqual([0, "after"]);
  });

  test.each([
    { name: "Manual parent", parent: { mode: AiPermissionMode.Manual } },
    { name: "parent cap", parent: { mode: AiPermissionMode.Manual }, child: full },
    { name: "explicit child Manual", child: { mode: AiPermissionMode.Manual } },
    { name: "turn-only narrowing", request: { mode: AiPermissionMode.Manual } },
    { name: "parent ask", parent: { ...full, ask: [BuiltinTool.FileWrite] } },
  ])("$name still asks and refusal does not write", async (row) => {
    const result = await bareWrite(row);
    expect([result.asks, result.exists]).toEqual([1, false]);
  });

  test.each([
    { name: "parent deny", parent: { ...full, deny: [BuiltinTool.FileWrite] }, child: full },
    { name: "turn-only deny", request: { deny: [BuiltinTool.FileWrite] }, child: full },
    { name: "outside file root", outside: true },
    { name: "outside shell workdir", outside: true, tool: BuiltinTool.Bash },
    { name: "denied command", tool: BuiltinTool.Bash, parent: { ...full, denyCommands: ["echo*"] } },
    { name: "read-only shell", tool: BuiltinTool.Bash, parent: { ...full, shellProfile: "read_only" as const } },
  ])("$name refuses an actual write", async (row) => {
    const result = await bareWrite(row);
    expect([result.asks, result.exists]).toEqual([0, false]);
  });
});
