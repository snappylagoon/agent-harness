import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { FILES } from "../support/FileTools";
import { aiSkillRender } from "@agent-harness/agent/skills/Skill";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { workspaceSkill } from "@agent-harness/host/Workspace";
import { quietChat } from "./QuietChat";


const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(options: Partial<HostOptions> = {}, row: Record<string, unknown> = {}): Promise<{ host: IHost; base: string }> {
  const dir = mkdtempSync(join(tmpdir(), "host-workspace-"));
  dirs.push(dir);
  const base = join(dir, "workspaces");
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [{ tools: [{ name: BuiltinTool.FileRead, input: { op: "list" } }], usage: { input: 900, output: 30 } }, { text: "Listed.", usage: { input: 1200, output: 40 } }] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { tools: [BuiltinTool.CurrentTime, ...FILES], ...row } },
    ] as never,
    workspaces: base,
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    ...options,
  });
  hosts.push(host);
  await quietChat(host);
  return { host, base };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

async function turn(host: IHost): Promise<string> {
  const { session } = await host.createSession({ caller: ann });
  await host.generate({ caller: ann, sessionId: session.id, message: "What is in my folder?" });
  return session.id;
}

test("a session's folder is <base>/<session id>: told to its owner before it exists, made by the first tool that needs it", async () => {
  const { host, base } = await open();
  const { session } = await host.createSession({ caller: ann });
  expect(await host.sessionWorkspace({ caller: ann, sessionId: session.id })).toMatchObject({ path: join(base, session.id), exists: false });
  await host.generate({ caller: ann, sessionId: session.id, message: "list" });
  expect(await host.sessionWorkspace({ caller: ann, sessionId: session.id })).toMatchObject({ path: join(base, session.id), exists: true });
  expect(existsSync(join(base, session.id))).toBe(true);
  const other = (await host.createSession({ caller: ann })).session;
  expect((await host.sessionWorkspace({ caller: ann, sessionId: other.id })).path).toBe(join(base, other.id));
});

test("the folder is not shown to a caller who may not view the session", async () => {
  const { host } = await open();
  const sessionId = await turn(host);
  await expect(host.sessionWorkspace({ caller: bob, sessionId })).rejects.toMatchObject({ code: "session_not_found" });
});

test("a transcript file opens relative to the stored turn workspace", async () => {
  const { host, base } = await open();
  const { session } = await host.createSession({ caller: ann });
  const { turn } = await host.generate({ caller: ann, sessionId: session.id, message: "list" });
  const filename = "source with spaces.ts";
  const path = join(base, session.id, filename);
  writeFileSync(path, "export {};");
  expect(turn.snapshot["workspace_cwd"]).toBe(join(base, session.id));
  expect(await host.filesView({ caller: ann, sessionId: session.id, turnId: turn.id, path: filename })).toMatchObject({
    path, content: "export {};",
  });
});

test("a transcript file still requires access to the named turn and its file roots", async () => {
  const { host, base } = await open();
  const { session } = await host.createSession({ caller: ann });
  const { turn } = await host.generate({ caller: ann, sessionId: session.id, message: "list" });
  const other = (await host.createSession({ caller: ann })).session;
  const path = join(base, session.id, "source.ts");
  writeFileSync(path, "export {};");
  writeFileSync(join(base, "outside.txt"), "outside");
  const input = { caller: ann, sessionId: session.id, turnId: turn.id, path };
  const denied = [
    [{ ...input, caller: bob }, "session_not_found"],
    [{ ...input, sessionId: other.id }, "turn_not_found"],
    [{ ...input, path: "../outside.txt" }, "path_not_granted"],
  ] as const;
  for (const [request, code] of denied) {
    await expect(host.filesView(request)).rejects.toMatchObject({ code });
  }
});

test("the model is told the absolute folder as its own named part, `workspace`, which the context meter lists", async () => {
  const { host, base } = await open();
  const sessionId = await turn(host);
  const measured = await host.measureContext({ caller: ann, sessionId });
  const part = measured.components.find((component) => component.name === "workspace");
  expect(part?.kind).toBe("skill");
  expect(part?.tokens).toBeGreaterThan(0);
  const folder = join(base, sessionId);
  expect(aiSkillRender(workspaceSkill(folder))).toContain(`Your working folder for this session is ${folder}. File tools take paths relative to it.`);
  expect(aiSkillRender(workspaceSkill("/home/a$b"))).toContain("/home/a$b.");
});

test("no file tool enabled for the turn: no workspace part, and no folder to show", async () => {
  const { host } = await open({ agent: { model: "fake:scripted", tools: [BuiltinTool.CurrentTime, BuiltinTool.HttpGet] } });
  const sessionId = await turn(host);
  const measured = await host.measureContext({ caller: ann, sessionId });
  expect(measured.components.some((component) => component.name === "workspace")).toBe(false);
});

test("a row that names a fixed root keeps it: every session works there", async () => {
  const root = mkdtempSync(join(tmpdir(), "host-workspace-root-"));
  dirs.push(root);
  const { host } = await open({}, { root });
  const sessionId = await turn(host);
  expect((await host.sessionWorkspace({ caller: ann, sessionId })).path).toBe(root);
});
