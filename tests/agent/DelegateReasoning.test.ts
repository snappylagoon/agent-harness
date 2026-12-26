import { describe, expect, test } from "bun:test";
import { AiDelegateRuntime } from "@agent-harness/agent/Delegates";
import type { IAiDelegateRunner } from "@agent-harness/agent/Delegates";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import { AiAgent } from "@agent-harness/agent/Agent";
import { AGENT_START, AiErrorCode, AiReasoningEffort } from "@agent-harness/core";
import { LOCAL_REASONING_CHOICES } from "@agent-harness/core/ModelSelection";
import type { JsonValue } from "@agent-harness/core";
import { scriptedCapabilities } from "../support/ScriptedModel";
import { ScriptedGenerator, answer } from "./EngineSupport";

function fixture(grouped = false) {
  const generator = new ScriptedGenerator(answer("done"));
  generator.capabilities = async () => {
    const caps = scriptedCapabilities();
    return { ...caps, input: { ...caps.input, reasoning: { ...caps.input.reasoning, supportedEfforts: new Set(LOCAL_REASONING_CHOICES) } } };
  };
  const child = new AiAgent("worker", { model: "test:m", client: generator });
  const delegate = { name: "agent_worker", agentId: "worker", description: "Works.", agent: child, grouped, validateModel: async (_address: string) => null };
  const runtime = new AiDelegateRuntime({ approver: () => null }, [delegate]);
  const enabled = aiToolListOf([delegate.name, AGENT_START]);
  const invoke = (input: Record<string, JsonValue>, delegates?: IAiDelegateRunner) => runtime.invoke(AiToolInvocationSchema.parse({
    callId: "call", tool: grouped ? AGENT_START : delegate.name, input, enabled, ...(delegates === undefined ? {} : { delegates }),
  }));
  return { runtime, enabled, invoke, generator, child };
}

describe("delegate reasoning overrides", () => {
  test.each([false, true])("reasoning is optional and uses shared choices (grouped=%s)", async (grouped) => {
    const { runtime, enabled } = fixture(grouped);
    const spec = (await runtime.tools(enabled)).find((spec) => spec.tool.name === (grouped ? AGENT_START : "agent_worker"))!;
    const schema = spec.tool.inputSchema as { properties: Record<string, unknown>; required: string[] };
    const entry = grouped
      ? (schema.properties["agents"] as { items: typeof schema }).items
      : schema;
    expect(entry.properties["reasoning"]).toEqual({ type: "string", enum: LOCAL_REASONING_CHOICES });
    expect(entry.required).not.toContain("reasoning");
    if (grouped) expect(schema.properties).not.toHaveProperty("reasoning");
  });

  for (const grouped of [false, true]) {
    test.each([undefined, ...LOCAL_REASONING_CHOICES])(`forwards %s to the existing runner (grouped=${grouped})`, async (reasoning) => {
      const { invoke, child } = fixture(grouped);
      const seen: Parameters<IAiDelegateRunner["run"]>[0][] = [];
      const delegates: IAiDelegateRunner = { run: async (input) => {
        seen.push(input);
        return { response: await child.request(input.task), childSessionId: "child" };
      } };
      const task = { task: "work", ...(reasoning === undefined ? {} : { reasoning }) };
      const result = await invoke(grouped ? { agents: [{ agent: "worker", ...task }] } : task, delegates);
      expect(result.kind).toBe("completed");
      expect(seen).toHaveLength(1);
      expect(seen[0]!.reasoning).toBe(reasoning);
      expect(Object.hasOwn(seen[0]!, "reasoning")).toBe(reasoning !== undefined);
    });
  }

  test.each([null, "", "unknown", AiReasoningEffort.Minimal, AiReasoningEffort.Max, 1, true, {}])("refuses invalid reasoning %j before starting", async (reasoning) => {
    const { invoke, generator } = fixture();
    let starts = 0;
    const delegates: IAiDelegateRunner = { run: async () => { starts++; throw new Error("must not run"); } };
    const result = await invoke({ task: "work", reasoning }, delegates);
    expect(result).toMatchObject({ kind: "failed", error: { code: AiErrorCode.InvalidInput } });
    expect(starts).toBe(0);
    expect(generator.requests).toHaveLength(0);
  });

  test("an unknown harness cannot silently run on the lead's harness", async () => {
    const { invoke } = fixture(true);
    const result = await invoke({ agents: [{ agent: "worker", task: "work", harness: "unknown" }] });
    expect(result).toMatchObject({ kind: "failed", error: { code: AiErrorCode.InvalidInput } });
  });

  test("batch entries keep independent overrides and a bad entry does not block the rest", async () => {
    const { invoke, child } = fixture(true);
    const seen: Parameters<IAiDelegateRunner["run"]>[0][] = [];
    const response = await child.request("fixture");
    const delegates: IAiDelegateRunner = { run: async (input) => {
      seen.push(input);
      return { response, childSessionId: input.callId };
    } };
    const result = await invoke({ agents: [
      { agent: "worker", task: "first", reasoning: AiReasoningEffort.High },
      { agent: "worker", task: "bad", reasoning: "unknown" },
      { agent: "worker", task: "default" },
      { agent: "worker", task: "off", reasoning: AiReasoningEffort.Off },
    ] }, delegates);
    expect(result.kind).toBe("completed");
    expect(seen.map(({ task, reasoning, callId }) => ({ task, reasoning, callId }))).toEqual([
      { task: "first", reasoning: AiReasoningEffort.High, callId: "call#0" },
      { task: "default", reasoning: undefined, callId: "call#2" },
      { task: "off", reasoning: AiReasoningEffort.Off, callId: "call#3" },
    ]);
  });

  test.each([undefined, AiReasoningEffort.Off, AiReasoningEffort.Medium])("in-process model switch keeps model and explicit effort %s together", async (reasoning) => {
    const { invoke, child, generator } = fixture();
    const targets: (string | undefined)[] = [];
    generator.capabilities = async (target?: string) => {
      targets.push(target);
      const caps = scriptedCapabilities();
      return { ...caps, input: { ...caps.input, reasoning: { ...caps.input.reasoning, supportedEfforts: new Set([AiReasoningEffort.Off, AiReasoningEffort.High]) } } };
    };
    expect((await invoke({ task: "work", model: "test:switched", ...(reasoning === undefined ? {} : { reasoning }) })).kind).toBe("completed");
    expect(generator.requests[0]!.model).toBe("test:switched");
    expect(generator.requests[0]!.reasoning).toEqual(reasoning === undefined ? undefined : { effort: reasoning === AiReasoningEffort.Off ? "none" : reasoning });
    if (reasoning !== undefined) expect(targets[0]).toBe("test:switched");
    expect(child.defaults.model).toBe("test:m");
  });

  test.each([undefined, "test:unsupported"])("in-process unsupported effort is refused before child request (model=%s)", async (model) => {
    const { invoke, child, generator } = fixture();
    const targets: (string | undefined)[] = [];
    generator.capabilities = async (target?: string) => {
      targets.push(target);
      return scriptedCapabilities();
    };
    let starts = 0;
    const request = child.request.bind(child);
    child.request = (...args) => { starts++; return request(...args); };
    const result = await invoke({ task: "work", reasoning: AiReasoningEffort.High, ...(model === undefined ? {} : { model }) });
    expect(result).toMatchObject({ kind: "failed", error: { code: AiErrorCode.UnsupportedSetting } });
    expect(targets).toEqual([model ?? "test:m"]);
    expect(starts).toBe(0);
    expect(generator.requests).toHaveLength(0);
  });

  test.each([undefined, AiReasoningEffort.Off, AiReasoningEffort.High])("in-process children receive %s without changing their defaults", async (reasoning) => {
    const { invoke, child, generator } = fixture();
    expect((await invoke({ task: "work", ...(reasoning === undefined ? {} : { reasoning }) })).kind).toBe("completed");
    expect(generator.requests[0]!.reasoning).toEqual(reasoning === undefined ? undefined : { effort: reasoning === AiReasoningEffort.Off ? "none" : reasoning });
    expect(child.settings.generation?.text?.reasoning).toBeUndefined();
  });
});
