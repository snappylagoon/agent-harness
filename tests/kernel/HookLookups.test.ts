import { describe, expect, test } from "bun:test";

import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { HostLookup, PluginCapability, scopeLookups } from "@agent-harness/kernel";
import type { IHookLookupSource, IHookLookups, PluginCapabilityName } from "@agent-harness/kernel";

// scopeLookups: every lookup needs hooks_observe or hooks_gate at call time; the wrapper offers read methods only.

const source: IHookLookupSource = () => ({
  getIssue: async (number) => ({ id: "i", number, title: "t", status: "open" }),
  listIssues: async () => [],
  getSession: async () => ({ id: "s" }),
  getProject: async () => ({ id: "p" }),
});
const scope = { tenant: "t1", sessionId: "s1" };
const calls: Record<HostLookup, (lookups: IHookLookups) => Promise<unknown>> = {
  [HostLookup.Issue]: (l) => l.getIssue(1),
  [HostLookup.Issues]: (l) => l.listIssues(),
  [HostLookup.Session]: (l) => l.getSession(),
  [HostLookup.Project]: (l) => l.getProject(),
};
const METHODS = ["getIssue", "listIssues", "getSession", "getProject"];

function build(initial: PluginCapabilityName[]) {
  let set = initial;
  const denied: string[] = [];
  const lookups = scopeLookups(source, { pluginId: "p", effective: () => set, onDenied: (_plugin, cap) => denied.push(cap) }, scope);
  return { lookups, denied, setEffective: (next: PluginCapabilityName[]) => (set = next) };
}

describe("scopeLookups", () => {
  test.each(Object.values(HostLookup))("%s is refused without hooks_observe or hooks_gate", async (name) => {
    const { lookups, denied } = build([PluginCapability.ContributeTools]);
    await expect(calls[name]!(lookups)).rejects.toMatchObject({ code: AiErrorCode.CapabilityDenied });
    expect(denied).toHaveLength(1);
  });

  test.each([[PluginCapability.HooksObserve], [PluginCapability.HooksGate]])("%s lets every lookup through", async (cap) => {
    const { lookups, denied } = build([cap]);
    for (const call of Object.values(calls)) {
      await expect(call(lookups)).resolves.toBeDefined();
    }
    expect(denied).toEqual([]);
  });

  test("a revoke takes effect on the next call", async () => {
    const { lookups, setEffective } = build([PluginCapability.HooksObserve]);
    await expect(lookups.getSession()).resolves.toEqual({ id: "s" });
    setEffective([]);
    await expect(lookups.getSession()).rejects.toMatchObject({ code: AiErrorCode.CapabilityDenied });
  });

  test("the source gets the payload scope and the wrapper has only the read methods", () => {
    let seen: unknown;
    const lookups = scopeLookups((s) => ((seen = s), source(s)), { pluginId: "p", effective: [PluginCapability.HooksGate] }, scope);
    expect(seen).toEqual(scope);
    expect(Object.keys(lookups).sort()).toEqual([...METHODS].sort());
    expect(Object.keys(HostLookup)).toHaveLength(METHODS.length);
  });
});
