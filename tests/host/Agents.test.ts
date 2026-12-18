import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { quietChat } from "./QuietChat";

// `agents.list` and `agents.get` on a host: the catalogue with, for each agent, what it requires and what this host lacks (skills not mounted, tools not
// mounted, MCP servers not connected).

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
  const dir = mkdtempSync(join(tmpdir(), "host-agents-"));
  dirs.push(dir);
  const agents = join(dir, "agents");
  mkdirSync(agents);
  writeFileSync(
    join(agents, "mixed.agent.yaml"),
    "version: 1\nagent: mixed\ndescription: Needs a bit of everything\ninstructions: Go.\nskills: [agha-add-mcp, ghost-skill]\nmcp: [fx]\ntools: { enabled: [file_read, no_such_tool] }\n",
  );
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: ["bash", "file_read"] } },
      { id: "skills", module: "@agent-harness/plugin-skills/Internal" },
      { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { shipped: true, user: agents } },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: new ScriptedGenerator(answer("done")), commit })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
  } as never);
  hosts.push(host);
  await quietChat(host);
  return host;
}

describe("agents.list and agents.get", () => {
  test("list gives every scope with its origin and whether it can be edited", async () => {
    const host = await open();
    expect(host.listAgents().items.map((one) => [one.id, one.origin, one.canEdit])).toEqual([
      ["builder", "shipped", false],
      ["code-reviewer", "shipped", false],
      ["computer-operator", "shipped", false],
      ["explorer", "shipped", false],
      ["mixed", "user", true],
      ["orchestrator", "shipped", false],
      ["researcher", "shipped", false],
      ["reviewer", "shipped", false],
      ["web-researcher", "shipped", false],
    ]);
  });

  test.each([
    ["a shipped agent lacks nothing", "code-reviewer", { skills: [], mcp: [], tools: [] }],
    ["an agent names what the host lacks", "mixed", { skills: ["ghost-skill"], mcp: ["fx"], tools: ["no_such_tool"] }],
  ])("%s", async (_name, id, missing) => {
    const host = await open();
    expect(host.listAgents().items.find((one) => one.id === id)?.missing).toEqual(missing);
  });

  test("get gives the definition and its YAML, and the file path never leaves", async () => {
    const host = await open();
    const found = host.getAgent("mixed");
    expect(found.definition).toMatchObject({ agent: "mixed", mcp: ["fx"] });
    expect(found.yaml).toContain("agent: mixed");
    expect(found.requires.skills).toEqual([{ name: "agha-add-mcp", hash: null }, { name: "ghost-skill", hash: null }]);
    expect(JSON.stringify(found)).not.toContain("mixed.agent.yaml");
  });

  test("a name that is not in the catalogue is agent_not_found", async () => {
    const host = await open();
    expect(() => host.getAgent("no-such-agent")).toThrow(expect.objectContaining({ code: "agent_not_found" }));
  });
});

describe("agents.save, agents.delete, agents.import and agents.export", () => {
  const yamlOf = (slug: string, extra = ""): string => `version: 1\nagent: ${slug}\ndescription: Does a thing\ninstructions: Do it.\n${extra}`;
  const refused = async (run: () => Promise<unknown>, code: string): Promise<void> => await expect(run()).rejects.toMatchObject({ code });

  test("save makes a user agent the catalogue shows at once, from YAML or from an object", async () => {
    const host = await open();
    expect((await host.saveAgent({ yaml: yamlOf("fresh") })).agent).toMatchObject({ id: "fresh", origin: "user", canEdit: true });
    await host.saveAgent({ definition: { version: 1, agent: "from-object", description: "d", instructions: "i" } });
    expect(host.listAgents().items.map((one) => one.id)).toEqual(["builder", "code-reviewer", "computer-operator", "explorer", "fresh", "from-object", "mixed", "orchestrator", "researcher", "reviewer", "web-researcher"]);
  });

  test.each([
    ["a name that is taken", (host: IHost) => host.saveAgent({ yaml: yamlOf("mixed") }), "agent_exists"],
    ["a shipped agent being updated", (host: IHost) => host.saveAgent({ yaml: yamlOf("code-reviewer"), agentId: "code-reviewer" }), "agent_read_only"],
    ["a shipped agent being removed", (host: IHost) => host.deleteAgent("researcher"), "agent_read_only"],
    ["an agent that is not there", (host: IHost) => host.deleteAgent("ghost"), "agent_not_found"],
    ["a file that carries a command", (host: IHost) => host.saveAgent({ yaml: yamlOf("bad", "command: rm") }), "agent_invalid"],
    ["both yaml and definition", (host: IHost) => host.saveAgent({ yaml: yamlOf("x"), definition: {} }), "invalid_input"],
  ])("save and delete refuse %s", async (_name, run, code) => {
    const host = await open();
    await refused(() => run(host), code);
  });

  test("an update with a new name renames the file, and a delete removes it", async () => {
    const host = await open();
    await host.saveAgent({ yaml: yamlOf("renamed"), agentId: "mixed" });
    expect(host.listAgents().items.map((one) => one.id)).toEqual(["builder", "code-reviewer", "computer-operator", "explorer", "orchestrator", "renamed", "researcher", "reviewer", "web-researcher"]);
    await host.deleteAgent("renamed");
    expect(host.listAgents().items.map((one) => one.id)).toEqual(["builder", "code-reviewer", "computer-operator", "explorer", "orchestrator", "researcher", "reviewer", "web-researcher"]);
  });

  test("import reports what is missing and writes nothing until asked", async () => {
    const host = await open();
    const checked = await host.importAgent({ yaml: yamlOf("imported", "skills: [ghost-skill]\nmcp: [fx]\n") });
    expect(checked).toMatchObject({ valid: true, exists: false, saved: null, preview: { name: "imported", missing: { skills: ["ghost-skill"], mcp: ["fx"], tools: [] } } });
    expect(host.listAgents().items.some((one) => one.id === "imported")).toBe(false);
    expect((await host.importAgent({ yaml: yamlOf("imported"), save: true })).saved).toMatchObject({ id: "imported" });
    expect((await host.importAgent({ yaml: yamlOf("imported") })).exists).toBe(true);
    await refused(() => host.importAgent({ yaml: yamlOf("imported"), save: true }), "agent_exists");
  });

  test("import of a file that does not read is valid: false with each key", async () => {
    const host = await open();
    expect(await host.importAgent({ yaml: yamlOf("bad", "limits: { maxStep: 1 }\n") })).toMatchObject({ valid: false, preview: null, errors: [expect.objectContaining({ path: "limits.maxStep" })] });
  });

  test("export gives the YAML, and with includeSkills inlines the skills this host has", async () => {
    const host = await open();
    const plain = host.exportAgent("mixed", false);
    expect(plain).toMatchObject({ fileName: "mixed.agent.yaml", inlined: [] });
    expect(plain.yaml).toContain("agha-add-mcp");
    const inlined = host.exportAgent("mixed", true);
    expect(inlined.inlined).toEqual(["agha-add-mcp"]);
    expect(inlined.omitted).toEqual([{ name: "ghost-skill", reason: "not on this host" }]);
    expect(inlined.yaml).toContain("body:");
    // read where the skill is not mounted, the inlined skill is not missing and the one left as a reference is reported
    expect((await host.importAgent({ yaml: inlined.yaml })).preview?.missing.skills).toEqual(["ghost-skill"]);
  });

  test("skills.export gives a zip of a skill of this host or its inline form, and refuses a skill that is not mounted", async () => {
    const host = await open();
    expect(host.exportSkill("agha-add-mcp", "zip")).toMatchObject({ fileName: "agha-add-mcp.zip", format: "zip", text: null, data: expect.any(String) });
    expect(host.exportSkill("agha-add-mcp", "inline")).toMatchObject({ fileName: "agha-add-mcp.skill.yaml", data: null, text: expect.stringContaining("name: agha-add-mcp") });
    expect(() => host.exportSkill("ghost-skill", "zip")).toThrow(expect.objectContaining({ code: "skill_not_found" }));
  });
});
