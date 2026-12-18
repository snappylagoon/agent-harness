import { describe, expect, test } from "bun:test";
import { HookDecisionKind, SCRIPT_TOOL_TRUST } from "@agent-harness/agent";
import type { ScriptToolTrust } from "@agent-harness/agent";
import { SCRIPT_TOOL_NAMES, SCRIPT_TOOL_PREFIX } from "@agent-harness/core";
import { SCRIPT_TOOL_GATE_MATCHER, scriptToolDecision as pluginDecision } from "@agent-harness/plugin-script-tools/Gate";
import { scriptToolDecision as coreDecision, scriptToolGateHook } from "../../packages/host/src/BuiltinHooks";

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
