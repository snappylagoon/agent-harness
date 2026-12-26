import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { AiDelegateRuntime } from "@agent-harness/agent/Delegates";
import type { AiDelegate, IAiDelegateRunner } from "@agent-harness/agent/Delegates";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import { AGENT_START, CATALOG_DELEGATE_PREFIX } from "@agent-harness/core";
import { AI_REASONING_EFFORTS, AiReasoningEffort } from "@agent-harness/core/ModelSelection";

import { answer, ScriptedGenerator } from "./EngineSupport";

const workerId = "worker";
const workerTool = `${CATALOG_DELEGATE_PREFIX}${workerId}`;
const surfaces = [
  { name: AGENT_START, grouped: true },
  { name: workerTool, grouped: false },
] as const;

type RunInput = Parameters<IAiDelegateRunner["run"]>[0];

function fixture(grouped: boolean) {
  const child = new AiAgent(workerId, { model: "test:m", client: new ScriptedGenerator(answer("done")) });
  const delegate: AiDelegate = { name: workerTool, agentId: workerId, grouped, description: "Does the task.", agent: child };
  const runtime = new AiDelegateRuntime({ approver: () => null }, [delegate]);
  const enabled = aiToolListOf([AGENT_START, workerTool]);
  const seen: RunInput[] = [];
  const runner: IAiDelegateRunner = {
    run: async (input) => {
      seen.push(input);
      return { response: await child.request(input.task), childSessionId: null };
    },
  };
  const invoke = (tool: string, input: Record<string, unknown>) => runtime.invoke(AiToolInvocationSchema.parse({
    tool, input, enabled, callId: "reasoning-call", delegates: runner,
  }));
  return { runtime, enabled, seen, invoke };
}

describe("public delegation reasoning overrides", () => {
  test.each(surfaces)("$name offers optional reasoning at the child input", async ({ name, grouped }) => {
    const { runtime, enabled } = fixture(grouped);
    const tools = await runtime.tools(enabled);
    const schema = tools.find((spec) => spec.tool.name === name)!.tool.inputSchema;
    const childSchema = (grouped
      ? (schema.properties as Record<string, { items: unknown }>)["agents"]!.items
      : schema) as { properties: Record<string, unknown>; required: string[] };
    expect(childSchema.properties["reasoning"]).toMatchObject({ type: "string", enum: AI_REASONING_EFFORTS });
    expect(childSchema.required).not.toContain("reasoning");
    if (grouped) expect(schema.properties).not.toHaveProperty("reasoning");
  });

  for (const { name, grouped } of surfaces) {
    test.each([
      { label: "omitted", reasoning: undefined },
      { label: "explicit off", reasoning: AiReasoningEffort.Off },
      { label: "explicit high", reasoning: AiReasoningEffort.High },
    ])(`${name} forwards $label reasoning to the session runner`, async ({ reasoning }) => {
      const { invoke, seen } = fixture(grouped);
      const task = { task: "inspect the change", ...(reasoning === undefined ? {} : { reasoning }) };
      const outcome = await invoke(name, grouped ? { agents: [{ agent: workerId, ...task }] } : task);
      expect(outcome.kind).toBe("completed");
      expect(seen).toHaveLength(1);
      expect(seen[0]!.reasoning).toBe(reasoning);
      if (reasoning === undefined) expect(seen[0]).not.toHaveProperty("reasoning");
    });
  }

  test("agent_start keeps reasoning independent for repeated agents in one batch", async () => {
    const { invoke, seen } = fixture(true);
    const agents = [
      { agent: workerId, task: "deep review", reasoning: AiReasoningEffort.High },
      { agent: workerId, task: "quick check", reasoning: AiReasoningEffort.Off },
      { agent: workerId, task: "use defaults" },
    ];
    expect((await invoke(AGENT_START, { agents })).kind).toBe("completed");
    expect(seen.map(({ task, reasoning }) => ({ task, reasoning }))).toEqual([
      { task: "deep review", reasoning: AiReasoningEffort.High },
      { task: "quick check", reasoning: AiReasoningEffort.Off },
      { task: "use defaults", reasoning: undefined },
    ]);
  });
});
