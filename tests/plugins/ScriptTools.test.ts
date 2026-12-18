import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { aiToolListEverything } from "@agent-harness/agent";
import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { RegistryToolRuntime } from "@agent-harness/plugin-agent";
import { ToolScope } from "@agent-harness/plugin-script-tools/Scopes";
import { ToolTrust, TrustVerdict } from "@agent-harness/plugin-script-tools/Trust";
import type { RunRequest, RunResult } from "@agent-harness/script-runner";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

const STATE_FOLDER = `.${HARNESS_NAME}`;

// `script-tools`: the fixed tools, the run path (hash, ajv, trust) and the per-turn exposure (docs/SCRIPT_TOOLS.md).

let kernel: IKernel | undefined;
let work = "";
let project = "";
const runs: RunRequest[] = [];
const finished = (text: string): RunResult => ({ status: "finished", envelope: { ok: true, text, files: [] }, unstructured: false, text, cutBytes: 0, durationMs: 1, stderrTail: "" });

const boot = async (extra: Record<string, unknown> = {}): Promise<void> => {
  kernel = await bootHarness({
    plugins: [
      {
        id: "script-tools",
        module: "@agent-harness/plugin-script-tools/Tools",
        options: { userDir: join(work, "tools"), trustFile: join(work, "tool-trust.json"), runner: async (request: RunRequest) => (runs.push(request), finished("hello")), ...extra },
      },
    ] as never,
  });
};
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "script-tools-plugin-"));
  project = join(work, "project");
  runs.length = 0;
});
afterEach(async () => {
  await kernel?.dispose();
  kernel = undefined;
  rmSync(work, { recursive: true, force: true });
});

const call = async (name: string, input: Record<string, unknown>): Promise<string> => String(await kernel!.root.tools.get(name)!.handler(input, {} as never));
const schema = { type: "object", properties: { who: { type: "string" } }, required: ["who"], additionalProperties: false };
const create = (name = "say-hi", patch: Record<string, unknown> = {}, scope = "user") =>
  call("tool_write", { op: "create", name, scope, manifest: { description: "Says hi", interpreter: "bash", args_schema: schema, permissions: { access: "read", network: false }, ...patch }, source: "echo hi\n" });
const turnTools = async (sessionId = "00000000-0000-0000-0000-000000000001") => {
  const row = kernel!.root.turnTools.list().find((one) => one.id.endsWith("script_tools"))!;
  return (await row.entry.factory({ id: sessionId }, undefined as never, new AbortController().signal))?.tools;
};
const offered = async (): Promise<string[]> => {
  const runtime = await turnTools();
  return runtime === undefined ? [] : (await runtime.tools(aiToolListEverything())).map((spec) => spec.tool.name);
};

describe("tool_write and tool_run", () => {
  test("create writes the tool, tool_run runs it through the runner with the args, and tool_read lists it", async () => {
    await boot();
    await create();
    expect(await call("tool_run", { name: "say-hi", args: { who: "you" } })).toBe("hello");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ language: "bash", input: { who: "you" }, timeoutMs: 30_000 });
    const list = JSON.parse(await call("tool_read", { op: "list" })) as { tools: { name: string; state: string }[] };
    expect(list.tools.map((tool) => [tool.name, tool.state])).toEqual([["say-hi", "active"]]);
  });

  test("update changes the version; delete removes the tool", async () => {
    await boot();
    await create();
    await call("tool_write", { op: "update", name: "say-hi", manifest: { description: "Says hi", interpreter: "bash", args_schema: schema, permissions: { access: "read", network: false } }, source: "echo again\n" });
    expect(JSON.parse(await call("tool_read", { op: "get", name: "say-hi" })).manifest.version).toBe(2);
    await call("tool_write", { op: "delete", name: "say-hi" });
    await expect(call("tool_run", { name: "say-hi", args: {} })).rejects.toThrow("no tool named");
  });

  test("a changed entry is a hash mismatch: nothing runs", async () => {
    await boot();
    await create();
    writeFileSync(join(work, "tools", "say-hi", "run.sh"), "echo changed\n");
    await expect(call("tool_run", { name: "say-hi", args: { who: "x" } })).rejects.toThrow("hash");
    expect(runs).toHaveLength(0);
  });

  test.each([
    ["a missing argument", {}],
    ["an argument of the wrong type", { who: 3 }],
    ["an argument the schema does not know", { who: "a", extra: 1 }],
  ])("%s is refused by the schema before the run", async (_name, args) => {
    await boot();
    await create();
    await expect(call("tool_run", { name: "say-hi", args })).rejects.toThrow("do not fit");
    expect(runs).toHaveLength(0);
  });

  test("a disabled tool is not run", async () => {
    await boot();
    await create();
    await call("tool_write", { op: "disable", name: "say-hi" });
    await expect(call("tool_run", { name: "say-hi", args: { who: "x" } })).rejects.toThrow("disabled");
  });

  test("a changed event is emitted after every write op", async () => {
    await boot();
    const seen: string[] = [];
    kernel!.root.on("script-tools/changed" as never, ((change: { op: string }) => void seen.push(change.op)) as never);
    await create();
    await call("tool_write", { op: "disable", name: "say-hi" });
    await call("tool_write", { op: "enable", name: "say-hi" });
    await call("tool_write", { op: "delete", name: "say-hi" });
    expect(seen).toEqual(["create", "disable", "enable", "delete"]);
  });
});

describe("collisions", () => {
  test.each([["tool-run"], ["tool-write"], ["file-read"], ["a".repeat(60)]])("create refuses the name %s", async (name) => {
    await boot();
    kernel!.root.tools.register("file_read", { description: "reads", handler: () => "" }, kernel!.root);
    await expect(create(name)).rejects.toThrow(/collides|too long/);
  });
});

describe("exposure from the next turn", () => {
  test("an agent whose enabled list names only the three tools still is offered the script___ tools", async () => {
    await boot();
    await create("say-hi");
    const runtime = (await turnTools("s"))!;
    expect((await runtime.tools({ every: false, names: new Set(["tool_read", "tool_write", "tool_run"]) } as never)).map((spec) => spec.tool.name)).toEqual(["script___say-hi"]);
  });
  test("an active tool is offered as script___<name> with its schema and access; disable, enable and delete show at the next call", async () => {
    await boot();
    expect(await offered()).toEqual([]);
    await create("say-hi", { permissions: { access: "write", network: false } });
    const runtime = (await turnTools("s"))!;
    const [spec] = await runtime.tools(aiToolListEverything());
    expect(spec).toMatchObject({ tool: { name: "script___say-hi", description: "Says hi", inputSchema: schema }, access: "write" });
    await call("tool_write", { op: "disable", name: "say-hi" });
    expect(await offered()).toEqual([]);
    await call("tool_write", { op: "enable", name: "say-hi" });
    expect(await offered()).toEqual(["script___say-hi"]);
    await call("tool_write", { op: "delete", name: "say-hi" });
    expect(await offered()).toEqual([]);
  });

  test("a native call goes through the same checks: bad args are refused, good ones run", async () => {
    await boot();
    await create();
    const runtime = (await turnTools("s"))!;
    const enabled = aiToolListEverything();
    await runtime.tools(enabled);
    const bad = await runtime.invoke({ callId: "1", tool: "script___say-hi", input: { who: 1 }, enabled, deadline: null, caller: null } as never);
    expect(bad.kind).toBe("failed");
    expect(runs).toHaveLength(0);
    const good = await runtime.invoke({ callId: "2", tool: "script___say-hi", input: { who: "a" }, enabled, deadline: null, caller: null } as never);
    expect(good).toMatchObject({ kind: "completed", output: "hello" });
  });
});

describe("approval", () => {
  /** The trust file's verdict on the hash that is on disk now. */
  const verdict = (scope: "user" | "project", name: string): string => {
    const folder = scope === "user" ? join(work, "tools", name) : join(project, STATE_FOLDER, "tools", name);
    const sha = (JSON.parse(readFileSync(join(folder, "tool.json"), "utf8")) as { sha256: string }).sha256;
    return new ToolTrust(join(work, "tool-trust.json")).trustOf(scope === "user" ? ToolScope.user : ToolScope.project, project, name, sha);
  };

  test("two scripts have two tool names, and tool_run is a read that asks before every call", async () => {
    await boot();
    await create("one");
    await create("two");
    expect(await offered()).toEqual(["script___one", "script___two"]);
    const specs = await new RegistryToolRuntime(kernel!.root).tools(aiToolListEverything());
    const byName = Object.fromEntries(specs.map((spec) => [spec.tool.name, [spec.access, spec.approval]]));
    expect(byName).toMatchObject({ tool_run: ["read", "call"], tool_write: ["write", "call"], tool_read: ["read", "none"] });
  });

  test("a user tool is trusted by its creation; a project tool needs approval on its first run and again when its hash changes", async () => {
    await boot({ projectRoot: project });
    await create("mine");
    expect(verdict("user", "mine")).toBe(TrustVerdict.trusted);
    await create("theirs", {}, "project");
    expect(verdict("project", "theirs")).toBe(TrustVerdict.needsApproval);
    await call("tool_run", { name: "theirs", args: { who: "a" } });
    expect(verdict("project", "theirs")).toBe(TrustVerdict.trusted);
    await call("tool_write", { op: "update", name: "theirs", scope: "project", manifest: { description: "Says hi", interpreter: "bash", args_schema: schema, permissions: { access: "read", network: false } }, source: "echo v2\n" });
    expect(verdict("project", "theirs")).toBe(TrustVerdict.needsApproval);
    expect(readFileSync(join(project, STATE_FOLDER, "tools", "theirs", "run.sh"), "utf8")).toBe("echo v2\n");
  });
});
