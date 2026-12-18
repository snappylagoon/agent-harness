import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookDecisionKind, HookDispatcher, HookEvent, SCRIPT_TOOL_TRUST } from "@agent-harness/agent";
import type { HookPayload, ScriptToolTrust } from "@agent-harness/agent";
import { SCRIPT_TOOL_NAMES, SCRIPT_TOOL_PREFIX } from "@agent-harness/core";
import { PluginCapability, bootHarness } from "@agent-harness/kernel";
import { SCRIPT_TOOL_GATE_HOOK_ID } from "@agent-harness/plugin-script-tools/Tools";
import { SCRIPT_TOOL_GATE_MATCHER, scriptToolDecision as pluginDecision } from "@agent-harness/plugin-script-tools/Gate";
import { BUILTIN_HOOKS, scriptToolDecision as coreDecision, scriptToolGateHook } from "../../packages/host/src/BuiltinHooks";
import { mountPluginHooks } from "../../packages/host/src/PluginHooks";

const ASK = HookDecisionKind.Ask;

interface GateCase {
  readonly label: string;
  readonly toolName: string;
  readonly toolInput: unknown;
  readonly trust?: ScriptToolTrust;
  readonly asks: boolean;
  readonly contains?: readonly string[];
}

/** One case list, run by the core gate and by the plugin gate. */
const CASES: readonly GateCase[] = [
  { label: "create asks", toolName: SCRIPT_TOOL_NAMES.write, toolInput: { op: "create", name: "greet", scope: "user" }, asks: true },
  { label: "update asks", toolName: SCRIPT_TOOL_NAMES.write, toolInput: { op: "update", name: "greet", scope: "project" }, trust: SCRIPT_TOOL_TRUST.trusted, asks: true },
  { label: "delete does not", toolName: SCRIPT_TOOL_NAMES.write, toolInput: { op: "delete", name: "greet" }, asks: false },
  { label: "disable does not", toolName: SCRIPT_TOOL_NAMES.write, toolInput: { op: "disable", name: "greet" }, asks: false },
  { label: "get does not", toolName: SCRIPT_TOOL_NAMES.read, toolInput: { op: "get", name: "greet" }, asks: false },
  { label: "list does not", toolName: SCRIPT_TOOL_NAMES.read, toolInput: { op: "list" }, asks: false },
  { label: "run needing approval asks", toolName: SCRIPT_TOOL_NAMES.run, toolInput: { name: "greet" }, trust: SCRIPT_TOOL_TRUST.needsApproval, asks: true, contains: ['"greet"'] },
  { label: "run trusted goes on", toolName: SCRIPT_TOOL_NAMES.run, toolInput: { name: "greet" }, trust: SCRIPT_TOOL_TRUST.trusted, asks: false },
  { label: "run unknown goes on", toolName: SCRIPT_TOOL_NAMES.run, toolInput: { name: "greet" }, trust: SCRIPT_TOOL_TRUST.unknown, asks: false },
  { label: "native tool needing approval asks", toolName: `${SCRIPT_TOOL_PREFIX}greet`, toolInput: {}, trust: SCRIPT_TOOL_TRUST.needsApproval, asks: true, contains: ['"greet"'] },
  { label: "native tool trusted goes on", toolName: `${SCRIPT_TOOL_PREFIX}greet`, toolInput: {}, trust: SCRIPT_TOOL_TRUST.trusted, asks: false },
  { label: "native tool unknown goes on", toolName: `${SCRIPT_TOOL_PREFIX}greet`, toolInput: {}, trust: SCRIPT_TOOL_TRUST.unknown, asks: false },
  {
    label: "create names the tool, the scope, the rights and the source head",
    toolName: SCRIPT_TOOL_NAMES.write,
    toolInput: { op: "create", name: "greet", scope: "user", source: "print(1)" },
    asks: true,
    contains: ['"greet"', "scope user", "rights of the user", "print(1)"],
  },
  {
    label: "create shows the manifest description",
    toolName: SCRIPT_TOOL_NAMES.write,
    toolInput: { op: "create", name: "greet", scope: "user", manifest: { description: "says hello" } },
    asks: true,
    contains: ["description: says hello"],
  },
];

const decide = (run: typeof coreDecision, c: GateCase) => run({ toolName: c.toolName, toolInput: c.toolInput, ...(c.trust === undefined ? {} : { trust: c.trust }) });

describe.each([
  ["core", coreDecision],
  ["plugin", pluginDecision],
] as const)("scriptToolDecision (%s)", (_runner, run) => {
  test.each(CASES.map((c) => [c.label, c] as const))("%s", (_label, c) => {
    const result = decide(run, c);
    expect(result?.decision ?? null).toBe(c.asks ? ASK : null);
    for (const part of c.contains ?? []) {
      expect(result?.reason ?? "").toContain(part);
    }
  });
});

describe("the plugin gate copy", () => {
  test("it gives the same result as core for every case", () => {
    for (const c of CASES) {
      expect(decide(pluginDecision, c)).toEqual(decide(coreDecision, c));
    }
  });

  test("its matcher is the matcher of the core hook", () => {
    expect(SCRIPT_TOOL_GATE_MATCHER).toEqual(scriptToolGateHook().matcher as readonly string[]);
  });
});

describe("through the real path", () => {
  const dir = mkdtempSync(join(tmpdir(), "script-gate-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const base = { session_id: null, tenant: "t1", turn_id: "t", at: "2031-05-06T07:08:09.000Z", seq: 1, event: HookEvent.PreToolUse, tool_use_id: "u", step: 1, access: null } as const;
  const payload = (tool: string, input: unknown, extra: Record<string, unknown> = {}): HookPayload => ({ ...base, tool_name: tool, tool_input: input, ...extra }) as unknown as HookPayload;
  const GRANT = [PluginCapability.ContributeTools, PluginCapability.HooksGate];

  async function world(allow: Record<string, string[]> | undefined, withCore = false) {
    const dispatcher = new HookDispatcher();
    for (const hook of BUILTIN_HOOKS) {
      dispatcher.register(hook);
    }
    const userDir = join(dir, "tools");
    const kernel = await bootHarness({
      plugins: [{ id: "script-tools", module: "@agent-harness/plugin-script-tools/Tools", options: { userDir, trustFile: join(dir, "trust.json"), dataDir: join(dir, "runs") } }] as never,
      baseUrl: import.meta.url,
      reload: { cacheDir: dir },
      ...(allow === undefined ? {} : { allow }),
    });
    if (withCore) {
      dispatcher.register(scriptToolGateHook({ trustOf: (name, root) => (name === "known" ? SCRIPT_TOOL_TRUST.needsApproval : SCRIPT_TOOL_TRUST.unknown), projectRootOf: () => null }));
    }
    const stop = mountPluginHooks(kernel, dispatcher, () => true, () => ({}) as never);
    return { dispatcher, kernel, stop };
  }

  test("with the grant: the hook comes after the built-ins with the narrow matcher", async () => {
    const { dispatcher, kernel, stop } = await world({ "script-tools": GRANT });
    const spec = dispatcher.hooks().find((one) => one.id === `plugin:script-tools:${SCRIPT_TOOL_GATE_HOOK_ID}`);
    expect(spec?.matcher).toEqual(SCRIPT_TOOL_GATE_MATCHER as never);
    expect(dispatcher.hooks().at(-1)?.id).toBe(`plugin:script-tools:${SCRIPT_TOOL_GATE_HOOK_ID}`);
    stop();
    await kernel.dispose();
  }, 60_000);

  test.each([
    ["tool_write create asks", SCRIPT_TOOL_NAMES.write, { op: "create", name: "x", scope: "user" }, session(null), true],
    ["a script___ call of an unknown tool goes on", `${SCRIPT_TOOL_PREFIX}nobody`, {}, session(null), false],
    ["tool_run of an unknown tool goes on", SCRIPT_TOOL_NAMES.run, { name: "nobody" }, session(null), false],
    ["file_read never reaches the hook", "file_read", { op: "read", path: "a" }, session(null), false],
    ["a failing read (a session id of a wrong type) asks and does not throw", SCRIPT_TOOL_NAMES.run, { name: "x" }, session(5), true],
    ["a payload with a string input asks nothing and does not throw", SCRIPT_TOOL_NAMES.write, "oops", session(null), false],
  ] as const)("%s", async (_label, tool, input, extra, asks) => {
    const { dispatcher, kernel, stop } = await world({ "script-tools": GRANT });
    const out = await dispatcher.gate(HookEvent.PreToolUse, payload(tool, input, extra));
    expect(out.decision === ASK).toBe(asks);
    stop();
    await kernel.dispose();
  }, 60_000);

  test("without the hooks grant: no hook is registered", async () => {
    const { dispatcher, kernel, stop } = await world({ "script-tools": [PluginCapability.ContributeTools] });
    expect(dispatcher.hooks().map((spec) => spec.id)).toEqual(BUILTIN_HOOKS.map((hook) => hook.id));
    stop();
    await kernel.dispose();
  }, 60_000);

  test("strictest wins: with the core hook too, a create asks with the text of the plugin", async () => {
    const { dispatcher, kernel, stop } = await world({ "script-tools": GRANT }, true);
    const input = { op: "create", name: "x", scope: "user" };
    const out = await dispatcher.gate(HookEvent.PreToolUse, payload(SCRIPT_TOOL_NAMES.write, input));
    expect(out.decision).toBe(ASK);
    expect(out.reason).toBe(pluginDecision({ toolName: SCRIPT_TOOL_NAMES.write, toolInput: input })?.reason as string);
    stop();
    await kernel.dispose();
  }, 60_000);
});

function session(id: unknown): Record<string, unknown> {
  return { session_id: id };
}
