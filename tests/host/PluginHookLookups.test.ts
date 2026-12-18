import { describe, expect, test } from "bun:test";

import { HookEvent } from "@agent-harness/agent";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { HostLookup, PluginCapability } from "@agent-harness/kernel";
import type { IHookLookups, IKernel, PluginCapabilityName } from "@agent-harness/kernel";

import { hostLookupSource } from "../../packages/host/src/HookLookups";
import { hookInputOf } from "../../packages/host/src/PluginHooks";

// Host lookups for plugin hooks (docs/PLUGIN_CAPABILITIES.md): read-only, need hooks_observe or hooks_gate, pinned to the payload's tenant and bound project.

const issue = (tenant: string, projectId: string, number: number) => ({ id: `${tenant}-${projectId}-${number}`, tenant, projectId, number, title: `T${number}`, state: "open", body: "b" });
const ISSUES = [issue("A", "pa", 1), issue("A", "pb", 1), issue("B", "pc", 1)];
const BINDINGS: Record<string, { projectId: string }> = { sa: { projectId: "pa" }, sb: { projectId: "pc" } };
const SESSIONS: Record<string, { id: string; tenant: string; title: string | null }> = { sa: { id: "sa", tenant: "A", title: "chat" }, sb: { id: "sb", tenant: "B", title: null } };
const PROJECTS = [{ id: "pa", tenant: "A", name: "Alpha" }, { id: "pc", tenant: "B", name: "Gamma" }];

const env = {
  uow: {
    sessionProjects: { get: async (id: string) => BINDINGS[id] ?? null },
    issues: {
      getByNumber: async (tenant: string, projectId: string, number: number) => ISSUES.find((i) => i.tenant === tenant && i.projectId === projectId && i.number === number) ?? null,
      list: async (tenant: string, f: { projectId?: string }) => ISSUES.filter((i) => i.tenant === tenant && (f.projectId === undefined || i.projectId === f.projectId)),
    },
    sessions: { get: async (id: string) => SESSIONS[id] ?? null },
    projects: { get: async (tenant: string, id: string) => PROJECTS.find((p) => p.tenant === tenant && p.id === id) ?? null },
  },
};
const source = hostLookupSource(async (work) => await work(env as never), () => "A");

/** Run a plugin handler through `hookInputOf`: it hands back the `call.lookups` it was given. */
async function lookupsFor(effective: PluginCapabilityName[], payload: { tenant: string; session_id: string }) {
  const denied: string[] = [];
  const kernel = { lookupGuard: (owner: string) => ({ pluginId: owner, effective: () => effective, onDenied: (_p: string, cap: string) => denied.push(cap) }) } as unknown as IKernel;
  let got: IHookLookups | undefined;
  const input = hookInputOf("plugin:p:h", { event: HookEvent.PreToolUse, kind: "observe", handler: (_payload: unknown, call: { lookups: IHookLookups }) => (got = call.lookups) } as never, { source, kernel, owner: "p" });
  await input.handler(payload as never, { hookId: "plugin:p:h", event: HookEvent.PreToolUse, signal: new AbortController().signal } as never);
  return { lookups: got!, denied };
}
const calls: Record<HostLookup, (l: IHookLookups) => Promise<unknown>> = {
  [HostLookup.Issue]: (l) => l.getIssue(1),
  [HostLookup.Issues]: (l) => l.listIssues(),
  [HostLookup.Session]: (l) => l.getSession(),
  [HostLookup.Project]: (l) => l.getProject(),
};
const own = { tenant: "A", session_id: "sa" };

describe("host lookups for plugin hooks", () => {
  test.each(Object.values(HostLookup))("refuses-undeclared: %s without hooks_observe or hooks_gate is capability_denied and audited", async (name) => {
    const { lookups, denied } = await lookupsFor([PluginCapability.ContributeTools], own);
    await expect(calls[name]!(lookups)).rejects.toMatchObject({ code: AiErrorCode.CapabilityDenied });
    expect(denied).toHaveLength(1);
  });

  test("a granted plugin reads the issue, the session and the project of its own session", async () => {
    const { lookups } = await lookupsFor([PluginCapability.HooksObserve], own);
    expect(await lookups.getIssue(1)).toMatchObject({ id: "A-pa-1", title: "T1", status: "open" });
    expect((await lookups.listIssues()).map((i) => i.id)).toEqual(["A-pa-1"]);
    expect(await lookups.getSession()).toEqual({ id: "sa", title: "chat", projectId: "pa" });
    expect(await lookups.getProject()).toEqual({ id: "pa", name: "Alpha" });
  });

  test.each([
    ["a payload of tenant B naming session sa", { tenant: "B", session_id: "sa" }],
    ["a payload of tenant B naming its own session", { tenant: "B", session_id: "sb" }],
    ["tenant A naming the session of tenant B", { tenant: "A", session_id: "sb" }],
    ["tenant A naming an unknown session", { tenant: "A", session_id: "nope" }],
  ])("tenant scope: %s sees nothing of tenant A's rows", async (_name, payload) => {
    const { lookups } = await lookupsFor([PluginCapability.HooksGate], payload);
    expect(await lookups.getIssue(1)).toBeNull();
    expect(await lookups.listIssues()).toEqual([]);
    expect(await lookups.getSession()).toBeNull();
    expect(await lookups.getProject()).toBeNull();
  });

  test("the lookups offer read methods only, and none takes a scope", async () => {
    const { lookups } = await lookupsFor([PluginCapability.HooksObserve], own);
    expect(Object.keys(lookups).sort()).toEqual(["getIssue", "getProject", "getSession", "listIssues"]);
  });
});
