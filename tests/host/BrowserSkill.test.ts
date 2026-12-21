import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema, DEFAULT_PROJECT_AGENT, SKILL_TURN_TOOLS, SkillReferenceSource } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { browserToolDescriptions } from "@agent-harness/plugin-browser-tools";
import { readSkillText } from "@agent-harness/plugin-skills/Directory";
import { INTERNAL_SKILLS } from "@agent-harness/plugin-skills/Internal";
import { quietChat } from "./QuietChat";


const SKILL = "browser-requests";
const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-browser-skill-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["ok"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "skills-internal", module: "@agent-harness/plugin-skills/Internal" },
      { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { shipped: true } },
    ] as never,
    projects: join(dir, "projects"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    agent: { model: "fake:scripted" },
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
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

async function systemOf(host: IHost, sessionId: string): Promise<string> {
  const binding = (host.kernel.root.providers.get("fake") as unknown as { factory(): { requests: { messages: { role: string; content: string | { text?: string }[] }[] }[] } }).factory();
  const before = binding.requests.length;
  const out = await host.startTurn({ caller: ann, sessionId, message: "go" });
  const stop = Date.now() + 20_000;
  for (;;) {
    const got = await host.getTurn({ caller: ann, sessionId, turnId: out.turn!.id });
    if (!["pending", "running"].includes(got.turn.state)) {
      const head = binding.requests.slice(before).at(-1)!.messages.find((message) => message.role === "system")?.content ?? "";
      return typeof head === "string" ? head : head.map((part) => part.text ?? "").join("\n");
    }
    if (Date.now() > stop) throw new Error("STALE: the turn did not end");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("the browser-requests skill", () => {
  const text = readFileSync(join(import.meta.dir, "../../config/skills", SKILL, "SKILL.md"), "utf8");
  const loaded = readSkillText(text, `config/skills/${SKILL}/SKILL.md`, `internal/${SKILL}`, {});

  test("loads with its name, an on-demand listing and the caps of the listing", () => {
    expect(loaded.skill.name).toBe(SKILL);
    expect(loaded.skill.loading).toBe("on_demand");
    expect(loaded.warnings ?? []).toEqual([]);
    expect(`${loaded.skill.description} ${loaded.skill.whenToUse ?? ""}`.length).toBeLessThanOrEqual(1536);
  });

  test("is embedded for the desktop engine with the text of its folder", () => {
    expect(INTERNAL_SKILLS[SKILL]).toBe(text);
  });

  test.each(Object.keys(browserToolDescriptions))("names the tool %s", (tool) => {
    expect(text).toContain(tool);
  });

  test.each(["tool call is the consent", "no extra permission", "Never guess credentials", "stale", "irreversible", "explicit yes", "cite"])("teaches %s", (phrase) => {
    expect(text.toLowerCase()).toContain(phrase.toLowerCase());
  });

});

describe("the browser-requests skill in a session", () => {
  test("the skill inspector lists every tool the runtime associates with the skill", async () => {
    const host = await open();
    const skill = await host.getSkill(SKILL, { caller: ann });
    const declared = skill.references.tools.filter((tool) => tool.source === SkillReferenceSource.Declared);
    expect(declared.map((tool) => tool.name)).toEqual(expect.arrayContaining([...SKILL_TURN_TOOLS[SKILL]!]));
  });

  test("is in the skills registry and Assistant is in the catalogue, with nothing missing", async () => {
    const host = await open();
    const root = host.kernel.root;
    expect(root.skills.get(SKILL)?.description).not.toBe("");
    expect(root.agents.get(DEFAULT_PROJECT_AGENT)).toBeDefined();
    const agent = host.getAgent(DEFAULT_PROJECT_AGENT);
    expect(agent.missing).toEqual({ skills: [], mcp: [], tools: [] });
  });

  test.each([
    ["a /chat session", false],
    ["a /projects session", true],
  ])("%s defaults to Agha with the browser skill available", async (_name, inProject) => {
    const host = await open();
    const project = inProject ? (await host.createProject({ caller: ann, name: "Shop" })).project.id : undefined;
    const { session } = await host.createSession({ caller: ann, ...(project === undefined ? {} : { project }) });
    expect((await host.getSessionAgent({ caller: ann, sessionId: session.id })).binding?.agentId).toBe(DEFAULT_PROJECT_AGENT);
    const system = await systemOf(host, session.id);
    expect(system).toContain(SKILL);
    expect(system).toContain("agha-research");
  });
});
