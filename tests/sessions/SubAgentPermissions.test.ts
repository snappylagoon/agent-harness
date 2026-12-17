import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BuiltinTool, FileWriteOp, HookDispatcher } from "@agent-harness/agent";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { AiPermissionMode, type AiPermissionSettings } from "@agent-harness/agent/tools/Permissions";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { newProject, newProjectRepo, newSessionProject } from "@agent-harness/sessions/records";
import { ProjectRepoKind } from "@agent-harness/core";
import { BUILTIN_HOOKS } from "../../packages/host/src/BuiltinHooks";
import { loadBinding } from "../../packages/host/src/ProjectBinding";
import { ann, freshEnv } from "./ServicesCSupport";
import { answer, delegateAgent, ScriptedGenerator, toolCall } from "./SubAgentSupport";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const full = { mode: AiPermissionMode.Bypass };

async function writeWithChild(options: {
  tool: typeof BuiltinTool.FileWrite | typeof BuiltinTool.Bash;
  /** The op of `file_write` (default `write`). */
  op?: FileWriteOp;
  parent?: AiPermissionSettings;
  child?: AiPermissionSettings;
  linked?: boolean;
  protected?: boolean;
  outside?: boolean;
  request?: AiPermissionSettings;
}) {
  const dir = mkdtempSync(join(tmpdir(), "child-permissions-"));
  dirs.push(dir);
  const root = join(dir, "workspace");
  const linked = join(dir, "linked");
  mkdirSync(root);
  mkdirSync(linked);
  const relative = options.protected ? "packages/host/src/BuiltinHooks.ts" : "out.txt";
  const target = join(options.outside ? dir : options.linked ? linked : root, relative);
  mkdirSync(join(target, ".."), { recursive: true });
  const op = options.op ?? FileWriteOp.Write;
  if (options.tool === BuiltinTool.FileWrite && op === FileWriteOp.Edit) writeFileSync(target, "before");
  const input = options.tool === BuiltinTool.Bash
    ? { command: `echo after > "${relative}"`, ...(options.outside ? { workdir: dir } : options.linked ? { workdir: linked } : {}), timeout_seconds: 5 }
    : op === FileWriteOp.Edit
      ? { op, path: target, old_text: "before", new_text: "after" }
      : { op, path: target, content: "after" };
  let folders: NonNullable<Awaited<ReturnType<typeof loadBinding>>>["repos"] = [];
  const runtime = builtinTools(root, { tools: [BuiltinTool.FileWrite, BuiltinTool.Bash], folders: () => folders.map(({ path, access }) => ({ path, access })) });
  const helper = delegateAgent("helper", new ScriptedGenerator(toolCall(options.tool, { input }), answer("done")), {
    tools: runtime, settings: { permissions: options.child ?? {} },
  });
  let asks = 0;
  const world = await freshEnv(new ScriptedGenerator(toolCall("helper", { input: { task: "write" } }), answer("done")), {
    settings: { permissions: options.parent ?? full },
    delegates: [{ name: "helper", description: "write a fixture", agent: helper }],
    approver: async () => { asks += 1; return false; },
  });
  const hooks = new HookDispatcher();
  for (const hook of BUILTIN_HOOKS) hooks.register(hook);
  if (options.linked) {
    const project = newProject({ tenant: "default", name: "Fixture", slug: "fixture", rootPath: root, ownerId: ann.id });
    await world.uow.projects.create(project);
    await world.uow.projects.addRepo(newProjectRepo({ projectId: project.id, name: "linked", path: linked, kind: ProjectRepoKind.Folder }));
    await world.uow.sessionProjects.bind(newSessionProject({ sessionId: world.session.id, projectId: project.id }));
    folders = (await loadBinding(world.uow, world.session))!.repos;
  }
  await world.uow.commit();
  const out = await generate({ ...world.env, hooks }, { caller: ann, sessionId: world.session.id, message: "write", ...(options.request === undefined ? {} : { settings: { permissions: options.request } }) });
  await runtime.aclose();
  const bytes = existsSync(target) ? readFileSync(target) : null;
  const content = bytes === null ? null : bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "utf8").replace(/^\uFEFF/, "").trim();
  return { asks, out, exists: bytes !== null, content };
}

describe("effective child file permissions", () => {
  test.each([
    { name: "workspace create", tool: BuiltinTool.FileWrite },
    { name: "workspace edit", tool: BuiltinTool.FileWrite, op: FileWriteOp.Edit },
    { name: "workspace shell write", tool: BuiltinTool.Bash },
    { name: "linked folder create", tool: BuiltinTool.FileWrite, linked: true },
    { name: "linked folder edit", tool: BuiltinTool.FileWrite, op: FileWriteOp.Edit, linked: true },
    { name: "linked folder shell write", tool: BuiltinTool.Bash, linked: true },
    { name: "protected source create", tool: BuiltinTool.FileWrite, protected: true },
    { name: "protected source shell write", tool: BuiltinTool.Bash, protected: true },
  ])("full access $name mutates without approval", async (row) => {
    const result = await writeWithChild(row);
    expect(result.asks).toBe(0);
    expect(result.content).toBe("after");
  });

  test.each([
    { parent: { mode: AiPermissionMode.Manual } },
    { parent: { mode: AiPermissionMode.Manual }, child: full },
    { child: { mode: AiPermissionMode.Manual } },
    { request: { mode: AiPermissionMode.Manual } },
    { parent: { ...full, ask: [BuiltinTool.FileWrite] } },
    { parent: { ...full, ask: [BuiltinTool.FileWrite] }, protected: true },
    { parent: { mode: AiPermissionMode.Manual }, protected: true },
  ])("a reduced grant or explicit ask still asks: %j", async (row) => {
    const result = await writeWithChild({ tool: BuiltinTool.FileWrite, ...row });
    expect(result.asks).toBe(1);
    expect(result.exists).toBe(false);
  });

  test.each([
    { tool: BuiltinTool.FileWrite, parent: { ...full, deny: [BuiltinTool.FileWrite] } },
    { tool: BuiltinTool.FileWrite, parent: { ...full, deny: [BuiltinTool.FileWrite] }, protected: true },
    { tool: BuiltinTool.FileWrite, outside: true },
    { tool: BuiltinTool.Bash, outside: true },
    { tool: BuiltinTool.FileWrite, request: { deny: [BuiltinTool.FileWrite] } },
    { tool: BuiltinTool.Bash, parent: { ...full, denyCommands: ["echo*"] } },
    { tool: BuiltinTool.Bash, parent: { ...full, shellProfile: "read_only" as const } },
  ])("a denied or outside path never mutates: %j", async (row) => {
    const result = await writeWithChild(row);
    expect(result.asks).toBe(0);
    expect(result.exists).toBe(false);
  });
});
