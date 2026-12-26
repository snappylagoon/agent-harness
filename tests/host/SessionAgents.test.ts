import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema, parseAgentYaml } from "@agent-harness/core";
import { catalogDelegates, createHost, toolsOfOverlay } from "@agent-harness/host";
import type { AgentOverlay, IHost } from "@agent-harness/host";
import { quietChat } from "./QuietChat";
import { FILES } from "../support/FileTools";


const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

const AGENTS = {
  reviewer: "version: 1\nagent: reviewer\ndescription: Reviews\ninstructions: REVIEW RULES\nskills: [alpha]\ntools: { enabled: [file_read] }\n",
  writer: "version: 1\nagent: writer\ndescription: Writes\ninstructions: WRITE RULES\nskills:\n  - name: pocket\n    description: A skill that travels in the file\n    body: Pocket body.\n",
  lead: "version: 1\nagent: lead\ndescription: Leads\ninstructions: LEAD\ndelegates: [lead, reviewer, writer, needy]\n",
  loner: "version: 1\nagent: loner\ndescription: Alone\ninstructions: ALONE\n",
  needy: "version: 1\nagent: needy\ndescription: Needs\ninstructions: NEED\nskills: [ghost]\nmcp: [absent]\n",
};

async function open(extra: { readonly catalogDelegates?: boolean; readonly replies?: readonly unknown[] } = {}): Promise<IHost> {
  const { replies = ["ok"], ...hostExtra } = extra;
  const dir = mkdtempSync(join(tmpdir(), "host-session-agents-"));
  dirs.push(dir);
  for (const name of ["alpha", "beta"]) {
    mkdirSync(join(dir, "skills", name), { recursive: true });
    writeFileSync(join(dir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: The ${name} skill\n---\nBody of ${name}.`);
  }
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { root: dir, tools: [...FILES] } },
      { id: "skills", module: "@agent-harness/plugin-skills/Directory", options: { directory: join(dir, "skills") } },
    ] as never,
    agent: { model: "fake:scripted", instructions: "HOST OWN" },
    ...hostExtra,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  const root = host.kernel.root;
  for (const [id, yaml] of Object.entries(AGENTS)) {
    const parsed = parseAgentYaml(yaml);
    if (!parsed.ok) {
      throw new Error(JSON.stringify(parsed.errors));
    }
    root.agents.register(id, { definition: parsed.definition, revision: parsed.revision, origin: "user", canEdit: true, path: `${id}.agent.yaml`, requires: { skills: [], mcp: [], tools: [] } }, root);
  }
  return host;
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

type Sent = { readonly system: string; readonly tools: readonly string[] };

async function ask(host: IHost, sessionId: string): Promise<{ sent: Sent; revision: unknown; definition: unknown }> {
  const binding = (host.kernel.root.providers.get("fake") as unknown as { factory(): { requests: { messages: { role: string; content: string | { text?: string }[] }[]; tools?: { function: { name: string } }[] }[] } }).factory();
  const before = binding.requests.length;
  const out = await host.startTurn({ caller: ann, sessionId, message: "go" });
  const stop = Date.now() + 20_000;
  for (;;) {
    const got = await host.getTurn({ caller: ann, sessionId, turnId: out.turn!.id });
    if (!["pending", "running"].includes(got.turn.state)) {
      const context = binding.requests.slice(before).at(-1)!;
      const head = context.messages.find((message) => message.role === "system")?.content ?? "";
      const system = typeof head === "string" ? head : head.map((part) => part.text ?? "").join("\n");
      return {
        sent: { system, tools: (context.tools ?? []).map((tool) => tool.function.name) },
        revision: got.turn.agentRevision,
        definition: got.turn.snapshot["definition"],
      };
    }
    if (Date.now() > stop) {
      throw new Error("STALE: the turn did not end");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("the catalogue as delegates", () => {
  test.each([
    ["no catalogDelegates option: a bound lead is offered the start tools all the same", false, "lead", ["agent_list", "agent_start"]],
    ["an unbound lead", true, null, []],
    ["a lead with no delegates list", false, "loner", ["agent_list", "agent_start"]],
    ["a lead with an allowlist", true, "lead", ["agent_list", "agent_start"]],
  ])("%s: the model is offered %p", async (_name, catalogDelegates, lead, offered) => {
    const host = await open({ catalogDelegates });
    const sessionId = await sessionOf(host);
    if (lead !== null) {
      await host.bindSessionAgent({ caller: ann, sessionId, agentId: lead });
    }
    const { sent } = await ask(host, sessionId);
    expect(sent.tools.filter((name): boolean => name === "agent_list" || name === "agent_start").sort()).toEqual(offered);
  });

  test("every offered delegate runs in the background", async () => {
    const host = await open({ catalogDelegates: true });
    const root = host.kernel.root;
    const placeholder = {} as never;
    const offered = catalogDelegates(root, placeholder, new Set(), { id: "lead", delegates: ["lead", "reviewer", "writer"] }, undefined, () => ({}));
    expect(offered.map((delegate) => [delegate.name, delegate.background])).toEqual([["agent_reviewer", true], ["agent_writer", true], ["agent_lead", true]]);
  });

  test("a lead with no allowlist can start every agent the host can run, itself included", async () => {
    const host = await open();
    const made = catalogDelegates(host.kernel.root, {} as never, new Set(), { id: "loner", delegates: [] }, undefined, () => ({}));
    expect(made.map((delegate) => delegate.agentId)).toEqual(expect.arrayContaining(["lead", "loner", "reviewer", "writer"]));
  });
});

const sessionOf = async (host: IHost): Promise<string> => (await host.createSession({ caller: ann })).session.id;

describe("agent_start", () => {
  test("starts one child session and one job for each entry, each with its own call id", async () => {
    const input = { agents: [{ agent: "reviewer", task: "a" }, { agent: "writer", task: "b" }] };
    const host = await open({ replies: [{ tools: [{ name: "agent_start", input }] }, "ok"] });
    const sessionId = await sessionOf(host);
    await host.bindSessionAgent({ caller: ann, sessionId, agentId: "lead" });
    await ask(host, sessionId);
    const children = await host.withEnv((env) => env.uow.sessions.childrenOf(sessionId));
    expect(children.map((child) => [child.agentRef, child.parentCallId?.replace(/^.*#/, "#")]).sort()).toEqual([["reviewer", "#0"], ["writer", "#1"]]);
    const stop = Date.now() + 20_000;
    const jobs = async () => await host.withEnv((env) => env.uow.jobs.listBySession(sessionId));
    while ((await jobs()).some((job) => job.state === "running") && Date.now() < stop) await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await jobs()).map((job) => [job.tool, job.state]).sort()).toEqual([["agent_reviewer", "succeeded"], ["agent_writer", "succeeded"]]);
  });
});

describe("a turn of a bound session", () => {
  test("with no binding it runs as the host's one agent: every skill, every tool, no agent instructions", async () => {
    const host = await open();
    const { sent, revision } = await ask(host, await sessionOf(host));
    expect(sent.system).toContain("HOST OWN");
    expect(sent.system).not.toContain("REVIEW RULES");
    expect(["alpha", "beta"].filter((name) => sent.system.includes(`The ${name} skill`))).toEqual(["alpha", "beta"]);
    expect(sent.tools).toContain("grep");
    expect(sent.tools.length).toBeGreaterThan(1);
    expect(revision).toBeNull();
  });

  test("it answers with the agent's instructions after the host's, the skills it selects and the tools it enables, and records the revision", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    const bound = await host.bindSessionAgent({ caller: ann, sessionId, agentId: "reviewer" });
    const { sent, revision, definition } = await ask(host, sessionId);
    expect(sent.system.indexOf("HOST OWN")).toBeLessThan(sent.system.indexOf("REVIEW RULES"));
    expect([sent.system.includes("The alpha skill"), sent.system.includes("The beta skill")]).toEqual([true, false]);
    expect([sent.tools.includes("file_read"), sent.tools.includes("grep")]).toEqual([true, false]);
    expect(revision).toBe(bound.binding.agentRevision);
    expect(definition).toMatchObject({ agent: "reviewer", revision });
  });

  test("a skill that travels in the agent's file is offered, and only it", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    await host.bindSessionAgent({ caller: ann, sessionId, agentId: "writer" });
    const { sent } = await ask(host, sessionId);
    expect([sent.system.includes("A skill that travels in the file"), sent.system.includes("The alpha skill")]).toEqual([true, false]);
  });

  test("switching the agent keeps the history, and unbinding runs as the host's agent again", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    await host.bindSessionAgent({ caller: ann, sessionId, agentId: "reviewer" });
    await host.bindSessionAgent({ caller: ann, sessionId, agentId: "writer" });
    expect((await host.listSessionAgentHistory({ caller: ann, sessionId })).items.map((row) => row.agentId)).toEqual(["writer", "reviewer"]);
    await host.unbindSessionAgent({ caller: ann, sessionId });
    const { sent } = await ask(host, sessionId);
    expect(sent.system).not.toContain("WRITE RULES");
    expect((await host.getSessionAgent({ caller: ann, sessionId })).binding).toBeNull();
  });

  test("a catalog instruction change reaches a bound session only after rebinding, from its next turn", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    const yaml = AGENTS.writer.replace("agent: writer", "agent: snapshot-writer");
    const initial = parseAgentYaml(yaml);
    const changed = parseAgentYaml(yaml.replace("WRITE RULES", "REVISED WRITE RULES"));
    if (!initial.ok || !changed.ok) throw new Error("invalid test agent");
    const root = host.kernel.root;
    const entry = root.agents.require("writer");
    const remove = root.agents.register("snapshot-writer", { ...entry, definition: initial.definition, revision: initial.revision, path: "snapshot-writer.agent.yaml" }, root);
    const original = await host.bindSessionAgent({ caller: ann, sessionId, agentId: "snapshot-writer" });
    remove();
    root.agents.register("snapshot-writer", { ...entry, definition: changed.definition, revision: changed.revision, path: "snapshot-writer.agent.yaml" }, root);

    const retained = await ask(host, sessionId);
    expect(retained.sent.system).not.toContain("REVISED WRITE RULES");
    expect(retained.revision).toBe(original.binding.agentRevision);

    await host.bindSessionAgent({ caller: ann, sessionId, agentId: "snapshot-writer" });
    const rebound = await ask(host, sessionId);
    expect(rebound.sent.system).toContain("REVISED WRITE RULES");
    expect(rebound.revision).toBe(changed.revision);
  });

  test("the settings view says which values the agent decided", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    await host.bindSessionAgent({ caller: ann, sessionId, agentId: "reviewer" });
    expect((await host.getSessionSettings({ caller: ann, sessionId })).sources["agent.tools.enabled"]).toBe("agent");
  });
});

describe("a bind the host cannot satisfy", () => {
  test("lists what is missing and binds nothing", async () => {
    const host = await open();
    const sessionId = await sessionOf(host);
    const refused = await host.bindSessionAgent({ caller: ann, sessionId, agentId: "needy" }).catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: "agent_unresolved", detail: { skills: ["ghost"], mcp: ["absent"], tools: [] } });
    expect((await host.getSessionAgent({ caller: ann, sessionId })).binding).toBeNull();
  });

  test("a session made with an agent the catalogue lacks is not made", async () => {
    const host = await open();
    await expect(host.createSession({ caller: ann, agent: "nobody" })).rejects.toMatchObject({ code: "agent_not_found" });
    expect((await host.listSessions({ caller: ann })).items).toHaveLength(0);
  });
});

describe("the MCP servers an agent names", () => {
  const root = (servers: string[], tools: string[]) =>
    ({ get: () => ({ servers: { list: () => servers.map((id) => ({ id })) } }), tools: { ids: () => tools } }) as never;
  const overlay = (mcp: string[] | null): AgentOverlay => ({ revision: "r", definition: {}, instructions: "", skillNames: null, inlineSkills: [], mcp, extraTools: [] });

  test.each([
    ["no selection: the host agent's own allowlist, none here", null, undefined, undefined],
    ["a server not named loses its tools, the others stay", ["a"], undefined, ["a___x", "plain"]],
    ["no server named: only the tools of no server", [], undefined, ["plain"]],
    ["the host agent's own allowlist narrows further", ["a", "b"], ["b___y", "plain"], ["b___y", "plain"]],
  ])("%s", (_name, named, base, expected) => {
    expect(toolsOfOverlay(root(["a", "b"], ["a___x", "b___y", "plain"]), overlay(named), base)).toEqual(expected);
  });
});
