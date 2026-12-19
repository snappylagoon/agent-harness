import { describe, expect, test } from "bun:test";

import { z } from "zod";

import { AiAgent } from "@agent-harness/agent/Agent";
import { MCP_LOADING } from "@agent-harness/core/CatalogNames";
import type { CatalogServer } from "@agent-harness/agent/Catalog";
import { skillToolsFor } from "@agent-harness/agent/Catalog";
import { AiToolsLoadedExtension, SKILL_LOADED_BY, SkillToolWhy, loadedIn } from "@agent-harness/agent/records/Catalog";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { resolveTools } from "@agent-harness/agent/tools/Toolset";
import { AiToolAccess, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { AiToolRouter } from "@agent-harness/agent/tools/Router";
import { ManualClock } from "@agent-harness/core/Clock";
import { countingIds } from "@agent-harness/core/Ids";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { AiRole, aiMessageExtensions, AiMessageSchema } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { AiAgentEventKind } from "@agent-harness/agent";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { ScriptedGenerator, answer, chatToolNames, eventsOf, toolCall } from "./EngineSupport";
import { AT } from "./support";

// A skill that names tools in `allowed-tools` (docs/specs/2026-12-16-composer-pills-and-skill-loading-plan.md, 11.3): a deferred
// tool is loaded for the turn, the rest is a visible `skill.tools_checked` warning, and nothing is ever granted.

const READ = AiToolAccess.Read;
const runtime = (...names: string[]): LocalRuntime => {
  const one = new LocalRuntime();
  for (const name of names) {
    one.tool({ name, description: `${name}.`, input: z.object({}), access: READ, run: () => `${name} ran` });
  }
  return one;
};
const router = (): AiToolRouter => new AiToolRouter([{ name: "docs", runtime: runtime("read", "secret") }, { name: "notes", runtime: runtime("add") }]);
// `docs___extra` is a tool of the server that no runtime serves: it exists, but is not on offer
const servers = (): CatalogServer[] => [
  { id: "docs", status: "connected", loading: MCP_LOADING.OnDemand, tools: ["read", "secret", "extra"].map((name) => ({ name: `docs___${name}`, access: READ, description: name })) },
  { id: "notes", status: "connected", loading: MCP_LOADING.Always, tools: [{ name: "notes___add", access: READ, description: "add" }] },
];

const skill = (allowedTools: string[]) =>
  AiSkillSchema.parse({ name: "docs-skill", description: "d", template: "t", directory: "skills/docs-skill", loading: "on_demand", allowedTools });
const mention = (): AiMessage =>
  AiMessageSchema.parse({
    id: null,
    role: AiRole.USER,
    content: [
      { kind: "text", text: "go" },
      { kind: "text", text: "[Skill: docs-skill]body[/Skill]", source: { kind: "skill", name: "docs-skill" } },
    ],
  });

function world(allowedTools: string[], ...script: ConstructorParameters<typeof ScriptedGenerator>) {
  const generator = new ScriptedGenerator(...script);
  const agent = new AiAgent("triage", {
    model: "test:m",
    client: generator,
    clock: new ManualClock(AT),
    ids: countingIds("id"),
    tools: router(),
    catalog: { servers },
    skills: [skill(allowedTools)],
  });
  return { agent, generator };
}

const turnOf = (response: { context: { messages: readonly AiMessage[]; turn: { messages: readonly AiMessage[] } } | null }): AiMessage[] => [...(response.context?.turn.messages ?? [])];
const loadedRecords = (messages: readonly AiMessage[]) => messages.flatMap((message) => aiMessageExtensions(message, AiToolsLoadedExtension));
const first = (generator: ScriptedGenerator): string[] => chatToolNames(generator.requests[0] as ChatRequest);

describe("a skill's allowed-tools, on the first pass of the turn", () => {
  test("a deferred tool is offered in the very first request, stored by skill, and told as loaded", async () => {
    const w = world(["docs___read"], answer("ok"));
    const events: AiAgentEvent[] = [];
    const response = await w.agent.request(mention()).onEvent((event) => void events.push(event));
    expect(first(w.generator)).toContain("docs___read");
    expect(loadedRecords(turnOf(response)).map((record) => [record.tools, record.by])).toEqual([[["docs___read"], SKILL_LOADED_BY]]);
    expect(eventsOf(events, AiAgentEventKind.SkillToolsChecked).map((event) => [event.skill, event.loaded, event.unavailable])).toEqual([["docs-skill", ["docs___read"], []]]);
  });

  test.each([
    { name: "a tool the session does not offer is disabled", tool: "docs___extra", why: SkillToolWhy.Disabled },
    { name: "an unknown name is missing", tool: "nope", why: SkillToolWhy.Missing },
  ])("$name: no record, a warning, the turn answers", async ({ tool, why }) => {
    const w = world([tool], answer("ok"));
    const events: AiAgentEvent[] = [];
    const response = await w.agent.request(mention()).onEvent((event) => void events.push(event));
    expect(response.status).toBe("completed");
    expect(first(w.generator)).not.toContain(tool);
    expect(loadedRecords(turnOf(response))).toEqual([]);
    expect(eventsOf(events, AiAgentEventKind.SkillToolsChecked).map((event) => [event.loaded, event.unavailable])).toEqual([[[], [{ name: tool, why }]]]);
  });

  test("a second turn keeps the tool, stores no second record, and offers it again", async () => {
    const w = world(["docs___read"], answer("one"), answer("two"));
    const one = await w.agent.request(mention());
    const two = await w.agent.request(mention(), { previous: one });
    expect(loadedRecords(turnOf(two))).toEqual([]);
    expect([...loadedIn([...(two.context?.messages ?? []), ...turnOf(two)])]).toContain("docs___read");
    expect(chatToolNames(w.generator.requests[1] as ChatRequest)).toContain("docs___read");
  });
});

describe("skillToolsFor: which names an allowed-tools entry means", async () => {
  const toolset = await resolveTools(router(), aiToolListEverything(), {
    canApprove: false,
    catalog: { serverOf: (name) => (name.startsWith("docs___") ? { id: "docs", onDemand: true } : null) },
  });
  test.each([
    { name: "exact registry name", entry: "docs___read", load: ["docs___read"] },
    { name: "bare MCP name", entry: "read", load: ["docs___read"] },
    { name: "glob", entry: "docs___*", load: ["docs___read", "docs___secret"] },
    { name: "an argument spec is stripped", entry: "docs___read(page *)", load: ["docs___read"] },
    { name: "an offered tool needs nothing", entry: "notes___add", load: [] },
  ])("$name", ({ entry, load }) => {
    expect(skillToolsFor(toolset, [{ name: "s", allowedTools: [entry] }])[0]).toEqual({ skill: "s", load, unavailable: [] });
  });
});

describe("mid-turn skill loading and SKILL_TURN_TOOLS on-demand activation", () => {
  test("calling skills op load mid-turn loads deferred allowed-tools on the next pass and reports tool availability", async () => {
    const w = world(
      ["docs___read"],
      toolCall("skills", { id: "c1", input: { skill_name: "docs-skill" } }),
      toolCall("docs___read", { id: "c2", input: {} }),
      answer("done"),
    );
    const events: AiAgentEvent[] = [];
    const response = await w.agent.request("help me").onEvent((event) => void events.push(event));
    expect(response.status).toBe("completed");
    // Pass 1: docs___read is deferred (not offered yet)
    expect(chatToolNames(w.generator.requests[0] as ChatRequest)).not.toContain("docs___read");
    // Pass 2: after skills op load, docs___read is now offered to the model
    expect(chatToolNames(w.generator.requests[1] as ChatRequest)).toContain("docs___read");
    expect(loadedRecords(turnOf(response)).map((record) => [record.tools, record.by])).toEqual([[["docs___read"], SKILL_LOADED_BY]]);
    expect(eventsOf(events, AiAgentEventKind.SkillToolsChecked).map((e) => [e.skill, e.loaded])).toEqual([["docs-skill", ["docs___read"]]]);
    // The skills tool result itself told the model which tools are available
    const skillResultText = JSON.stringify(w.generator.requests[1]);
    expect(skillResultText).toContain("Tools of this skill (available): docs___read");
  });

  test("computer-use skill defers SKILL_TURN_TOOLS until loaded mid-turn, then feeds them to the model without an MCP catalog", async () => {
    const computerSkill = AiSkillSchema.parse({
      name: "computer-use",
      description: "Operate one granted desktop window",
      template: "Use computer_apps then computer_screenshot.",
      directory: "config/skills/computer-use",
      loading: "on_demand",
    });
    const generator = new ScriptedGenerator(
      toolCall("skills", { id: "c1", input: { skill_name: "computer-use" } }),
      toolCall("computer_apps", { id: "c2", input: {} }),
      answer("listed"),
    );
    const agent = new AiAgent("computer-test", {
      model: "test:m",
      client: generator,
      clock: new ManualClock(AT),
      ids: countingIds("id"),
      tools: runtime("computer_apps", "computer_screenshot"),
      skills: [computerSkill],
    });
    const response = await agent.request("list my monitors");
    expect(response.status).toBe("completed");
    // Pass 1: computer_* tools are deferred while computer-use is unloaded
    expect(chatToolNames(generator.requests[0] as ChatRequest)).not.toContain("computer_apps");
    expect(chatToolNames(generator.requests[0] as ChatRequest)).not.toContain("computer_screenshot");
    // Pass 2: loading computer-use unlocks computer_apps and computer_screenshot for the model
    expect(chatToolNames(generator.requests[1] as ChatRequest)).toContain("computer_apps");
    expect(chatToolNames(generator.requests[1] as ChatRequest)).toContain("computer_screenshot");
    // The skills tool result summarizes available vs unavailable tools
    const pass2Payload = JSON.stringify(generator.requests[1]);
    expect(pass2Payload).toContain("Tools of this skill (available): computer_apps, computer_screenshot");
    expect(pass2Payload).toContain("Tools of this skill (unavailable):");
    expect(pass2Payload).toContain("computer_attach (missing)");
  });
});
