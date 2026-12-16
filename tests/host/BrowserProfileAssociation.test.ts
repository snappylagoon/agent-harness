import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentRole, AiCallerSchema, browserRestrictionVerdict, parseAgentYaml } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { browserProfileStatuses, sessionBrowserRestriction } from "@agent-harness/host/methods/BrowserProfiles";
import type { IAccessPolicy } from "@agent-harness/sessions/Access";
import { OwnerOnly } from "@agent-harness/sessions/Access";

// Which browser access profiles a session has (docs/BROWSER_PROFILES.md, "Attaching a profile"): the names its type, its bound agent and its own settings
// set, resolved host-side into the restriction the browser tools get. Driven through the function the host calls at turn build.

const root = AiCallerSchema.parse({ id: "root" });
const policy: IAccessPolicy = (() => {
  const owner = new OwnerOnly();
  return {
    canView: (c, s) => owner.canView(c, s),
    canRun: (c, s) => owner.canRun(c, s),
    canAdmin: (c, s) => owner.canAdmin(c, s),
    canSearchMemory: () => true,
    canSearchHistory: () => true,
    canReadFull: () => true,
    canConfigureTypes: (c) => c.id === "root",
    visibility: (c) => owner.visibility(c),
  };
})();

const hosts: IHost[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds
    }
  }
});

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "bap-assoc-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [{ id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } }] as never,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    access: policy,
  });
  hosts.push(host);
  for (const [name, mode, patterns] of [
    ["Deny-A", "deny_list", ["a.example"]],
    ["Allow-AB", "allow_list", ["a.example", "b.example"]],
    ["Allow-B", "allow_list", ["b.example"]],
  ] as const) {
    await host.putBrowserProfile({ caller: root, name, mode, patterns });
  }
  for (const agent of ["agentab", "agentghost"]) {
    const profile = agent === "agentab" ? "Allow-AB" : "No-such";
    const parsed = parseAgentYaml(`version: 1\nagent: ${agent}\ndescription: A\ninstructions: Go.\nbrowser_profile: ${profile}\n`);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    host.kernel.root.agents.register(agent, { definition: parsed.definition, revision: parsed.revision, origin: "user", canEdit: true, path: `${agent}.agent.yaml`, requires: { skills: [], mcp: [], tools: [] } }, host.kernel.root);
  }
  return host;
}

/** A session whose type, agent and own settings name these profiles (each optional). */
async function session(host: IHost, names: { type?: string; agent?: string; own?: string }): Promise<{ id: string; sessionType: string }> {
  const created = (await host.createSession({ caller: root })).session;
  if (names.type !== undefined) await host.updateSessionTypeSettings({ caller: root, code: created.sessionType, config: { agent: { browser: { profile: names.type } } } as never });
  if (names.agent !== undefined) await host.bindSessionAgent({ caller: root, sessionId: created.id, agentId: names.agent });
  if (names.own !== undefined) await host.updateSessionSettings({ caller: root, sessionId: created.id, config: { agent: { browser: { profile: names.own } } } as never });
  return created;
}

const resolve = (host: IHost, s: { id: string; sessionType: string }) => host.withEnv((env) => sessionBrowserRestriction(env, s));

describe("the restriction a session's layers make", () => {
  test.each([
    ["no names: open", {}, "https://a.example", undefined],
    ["type deny", { type: "Deny-A" }, "https://a.example", "deny"],
    ["type deny leaves another origin open", { type: "Deny-A" }, "https://c.example", undefined],
    ["agent allow list", { agent: "agentab" }, "https://c.example", "not_in_allow_list"],
    ["denies union across layers, deny wins", { type: "Deny-A", agent: "agentab" }, "https://a.example", "deny"],
    ["allow lists intersect: in both", { agent: "agentab", own: "Allow-B" }, "https://b.example", undefined],
    ["a session cannot widen: outside its own list", { agent: "agentab", own: "Allow-B" }, "https://a.example", "not_in_allow_list"],
  ] as const)("%s", async (_name, names, origin, rule) => {
    const host = await open();
    const { restriction } = await resolve(host, await session(host, names));
    expect(browserRestrictionVerdict(restriction, origin)?.rule).toBe(rule);
  });

  test("a missing name has the missing status and adds nothing", async () => {
    const host = await open();
    const s = await session(host, { agent: "agentghost", own: "Deny-A" });
    const { restriction, statuses } = await resolve(host, s);
    expect(statuses.map((entry) => [entry.layer, entry.name, entry.status])).toEqual([["agent", "No-such", "missing"], ["session", "Deny-A", "found"]]);
    expect(restriction?.profiles.map((profile) => profile.name)).toEqual(["Deny-A"]);
    expect((await browserProfileStatuses(host, s.id)).map((entry) => entry.status)).toEqual(["missing", "found"]);
  });

  test("the bound session's snapshot records the profile name and revision", async () => {
    const host = await open();
    const s = await session(host, { agent: "agentab" });
    const binding = await host.withEnv((env) => env.uow.sessionAgents.active(s.id, AgentRole.Primary));
    const { restriction } = await resolve(host, s);
    expect(binding?.definitionSnapshot.browserProfile).toEqual({ name: "Allow-AB", revision: restriction?.profiles[0]?.revision ?? null });
  });
});
