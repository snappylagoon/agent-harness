import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { MemoryRecall } from "@agent-harness/agent/default/nodes/Operations";
import { defaultGraph } from "@agent-harness/agent/default/graphs/Default";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { AiAgentEventKind } from "@agent-harness/agent";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiMessageSchema, AiRole, ContextKind, storedFileTextPart } from "@agent-harness/core";
import { ScriptedGenerator, answer, eventsOf, toolCall } from "./EngineSupport";
import { USER, runtimeWithRuns } from "./harnessSupport";


const skill = AiSkillSchema.parse({ name: "style", description: "House style", template: "Be terse.", directory: "skills/style" });

describe("model.requested carries the composition of the request", () => {
  test("inlined text affects request size while the event retains the stored file reference", async () => {
    const agent = new AiAgent("reader", { model: "test:m", client: new ScriptedGenerator(answer("ok")) });
    agent.resolveFilesWith({
      async resolve(ref, caps) {
        return storedFileTextPart({ name: "note.txt", mediaType: ref.mediaType }, " a".repeat(2000), caps);
      },
    });
    const events: AiAgentEvent[] = [];
    await agent.request(AiMessageSchema.parse({
      role: AiRole.USER,
      content: [{ kind: "file", name: "note", mediaType: "text/plain", source: { kind: "stored_file", fileId: "file", sha256: "a".repeat(64) } }],
    }), { caller: USER }).onEvent(event => void events.push(event));
    const [asked] = eventsOf(events, AiAgentEventKind.ModelRequested);
    expect(asked?.composition?.find(part => part.kind === ContextKind.User)?.tokens).toBeGreaterThan(2000);
    expect(asked?.context.messages[0]?.content[0]).toMatchObject({ kind: "file", source: { kind: "stored_file" } });
  });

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
    expect(named(0)).toEqual(expect.arrayContaining([`${ContextKind.System}:`, `${ContextKind.Skill}:style`, `${ContextKind.MemoryRecall}:`, `${ContextKind.User}:`, `${ContextKind.ToolDefinition}:note`]));
    expect(named(0).some((part) => part.startsWith(ContextKind.ToolCall))).toBe(false);
    expect(named(1)).toEqual(expect.arrayContaining([`${ContextKind.ToolCall}:note`, `${ContextKind.ToolResult}:note`]));
    expect((asked[1]!.composition ?? []).every((part) => part.tokens > 0)).toBe(true);
  });
});
