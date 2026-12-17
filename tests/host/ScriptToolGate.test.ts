import { describe, expect, test } from "bun:test";
import { HookDecisionKind, SCRIPT_TOOL_TRUST } from "@agent-harness/agent";
import type { ScriptToolTrust } from "@agent-harness/agent";
import { SCRIPT_TOOL_NAMES, SCRIPT_TOOL_PREFIX } from "@agent-harness/core";
import { BUILTIN_HOOK_IDS, scriptToolDecision, scriptToolGateHook } from "../../packages/host/src/BuiltinHooks";

const ASK = HookDecisionKind.Ask;

describe("scriptToolDecision", () => {
  test.each<readonly [string, string, unknown, ScriptToolTrust | undefined, boolean]>([
    ["create asks", SCRIPT_TOOL_NAMES.write, { op: "create", name: "greet", scope: "user" }, undefined, true],
    ["update asks", SCRIPT_TOOL_NAMES.write, { op: "update", name: "greet", scope: "project" }, SCRIPT_TOOL_TRUST.trusted, true],
    ["delete does not", SCRIPT_TOOL_NAMES.write, { op: "delete", name: "greet" }, undefined, false],
    ["disable does not", SCRIPT_TOOL_NAMES.write, { op: "disable", name: "greet" }, undefined, false],
    ["get does not", SCRIPT_TOOL_NAMES.read, { op: "get", name: "greet" }, undefined, false],
    ["list does not", SCRIPT_TOOL_NAMES.read, { op: "list" }, undefined, false],
    ["run needing approval asks", SCRIPT_TOOL_NAMES.run, { name: "greet" }, SCRIPT_TOOL_TRUST.needsApproval, true],
    ["run trusted goes on", SCRIPT_TOOL_NAMES.run, { name: "greet" }, SCRIPT_TOOL_TRUST.trusted, false],
    ["run unknown goes on", SCRIPT_TOOL_NAMES.run, { name: "greet" }, SCRIPT_TOOL_TRUST.unknown, false],
    ["native tool needing approval asks", `${SCRIPT_TOOL_PREFIX}greet`, {}, SCRIPT_TOOL_TRUST.needsApproval, true],
    ["native tool trusted goes on", `${SCRIPT_TOOL_PREFIX}greet`, {}, SCRIPT_TOOL_TRUST.trusted, false],
  ])("%s", (_label, toolName, toolInput, trust, asks) => {
    const decision = scriptToolDecision({ toolName, toolInput, ...(trust === undefined ? {} : { trust }) });
    expect(decision?.decision ?? null).toBe(asks ? ASK : null);
  });

  test("the ask names the tool and says the script runs with the rights of the user", () => {
    const reason = scriptToolDecision({ toolName: SCRIPT_TOOL_NAMES.write, toolInput: { op: "create", name: "greet", scope: "user", source: "print(1)" } })?.reason ?? "";
    expect(reason).toContain('"greet"');
    expect(reason).toContain("scope user");
    expect(reason).toContain("rights of the user");
    expect(reason).toContain("print(1)");
  });
});

describe("the script tool gate hook", () => {
  const call = async (hook: ReturnType<typeof scriptToolGateHook>, tool_name: string, tool_input: unknown) =>
    await (hook.handler as (payload: unknown) => Promise<{ decision?: string } | undefined>)({ tool_name, tool_input, session_id: "s1" });

  test("it is a built-in gate on the fixed tools and the script___ prefix", () => {
    const hook = scriptToolGateHook();
    expect(hook.id).toBe(BUILTIN_HOOK_IDS.ScriptToolGate);
    expect(hook.matcher).toEqual([SCRIPT_TOOL_NAMES.write, SCRIPT_TOOL_NAMES.run, `${SCRIPT_TOOL_PREFIX}*`]);
  });

  test("with no lookup a run goes on, a write still asks", async () => {
    const hook = scriptToolGateHook();
    expect(await call(hook, SCRIPT_TOOL_NAMES.run, { name: "greet" })).toBeUndefined();
    expect((await call(hook, SCRIPT_TOOL_NAMES.write, { op: "create", name: "greet" }))?.decision).toBe(ASK);
  });

  test("the lookup gets the name and the project root of the session", async () => {
    const seen: Array<readonly [string, string | null]> = [];
    const hook = scriptToolGateHook({
      trustOf: (name, root) => {
        seen.push([name, root]);
        return SCRIPT_TOOL_TRUST.needsApproval;
      },
      projectRootOf: () => "/p",
    });
    expect((await call(hook, `${SCRIPT_TOOL_PREFIX}greet`, {}))?.decision).toBe(ASK);
    expect(seen).toEqual([["greet", "/p"]]);
  });
});
