import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { MemoryRecall } from "@agent-harness/agent/default/nodes/Operations";
import { defaultGraph } from "@agent-harness/agent/default/graphs/Default";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { AiAgentEventKind } from "@agent-harness/agent";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { ContextKind } from "@agent-harness/core";
import { ScriptedGenerator, answer, eventsOf, toolCall } from "./EngineSupport";
import { USER, runtimeWithRuns } from "./harnessSupport";

// Every model call announces what its request is made of, each part named: the engine's side of the context accounting.

const skill = AiSkillSchema.parse({ name: "style", description: "House style", template: "Be terse.", directory: "skills/style" });

describe("model.requested carries the composition of the request", () => {
  test("system prompt, skill, instructions, memory recall, tools, calls and results are each named", async () => {
    const { runtime } = runtimeWithRuns();
    const agent = new AiAgent("support", {
      model: "test:m",
      client: new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Saved.")),
      instructions: "Be kind and brief.",
      skills: [skill],
      tools: runtime,
      approver: async () => true,
      graph: defaultGraph().prepend(new MemoryRecall({ judge: false })),
    });
    const events: AiAgentEvent[] = [];
    await agent.request("note it", {
      caller: USER,
      recall: { candidates: [{ id: "f1", kind: "fact", statement: "Billing runs on Fly.", relevance: null }], error: null },
    }).onEvent((event) => void events.push(event));
    const asked = eventsOf(events, AiAgentEventKind.ModelRequested);
    expect(asked).toHaveLength(2);
    const named = (index: number) => (asked[index]!.composition ?? []).map((part) => [part.kind, part.name].join(":"));
    // the first request: no call or result yet
    expect(named(0)).toEqual(expect.arrayContaining([`${ContextKind.System}:`, `${ContextKind.Skill}:style`, `${ContextKind.MemoryRecall}:`, `${ContextKind.User}:`, `${ContextKind.ToolDefinition}:note`]));
    expect(named(0).some((part) => part.startsWith(ContextKind.ToolCall))).toBe(false);
    // the second one carries the call and its result by tool
    expect(named(1)).toEqual(expect.arrayContaining([`${ContextKind.ToolCall}:note`, `${ContextKind.ToolResult}:note`]));
    // the parts are the request's whole: no part has no tokens
    expect((asked[1]!.composition ?? []).every((part) => part.tokens > 0)).toBe(true);
  });
});
