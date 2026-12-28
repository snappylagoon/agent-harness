import { describe, expect, test } from "bun:test";
import { AiAgent } from "@agent-harness/agent/Agent";
import {
  AgentAssignmentRuntime, AssignmentRefused, MAX_SUBAGENT_DEPTH,
  SUBAGENT_CAP_REACHED_CODE, SUBAGENT_TREE_FULL_CODE, checkAssignments, subagentDepthOf,
} from "@agent-harness/agent/AgentAssignments";
import type { AgentAssignment, IAgentAssignmentRunner } from "@agent-harness/agent/AgentAssignments";
import { AiDelegateRuntime, AiDelegateRefused, DELEGATE_CAP_REACHED_CODE, DELEGATE_TREE_FULL_CODE } from "@agent-harness/agent/Delegates";
import type { IAiDelegateRunner } from "@agent-harness/agent/Delegates";
import { AiToolInvocationSchema, aiToolListOf, AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { AiHost } from "@agent-harness/agent/harness/Host";
import { servicesOf } from "./harnessSupport";
import { AiJobs } from "@agent-harness/agent/tools/JobsMemory";
import { AiToolRouter } from "@agent-harness/agent/tools/Router";
import { AiPermissionMode } from "@agent-harness/agent/tools/Permissions";
import { tool } from "@agent-harness/agent/tools/Local";
import { z } from "zod";
import { AGENT_START, AiErrorCode } from "@agent-harness/core";
import { answer, ScriptedGenerator, toolCall } from "./EngineSupport";

const child = () => new AiAgent("child", { model: "test:m", client: new ScriptedGenerator(answer("done")) });
const response = await child().request("fixture");
const assignment = (extra: Partial<AgentAssignment> = {}): AgentAssignment => ({ name: "child", description: "Fixture work", agent: child(), ...extra });
const call = (extra: Record<string, unknown> = {}) => AiToolInvocationSchema.parse({
  tool: "child", callId: "call-1", input: { task: "work" }, enabled: aiToolListOf(["child"]), ...extra,
});
type RunInput = Parameters<IAgentAssignmentRunner["run"]>[0];

// Admission -> running -> terminal; cancellation and refusal never start a second run.
describe("assignment runtime compatibility", () => {
  test("canonical and legacy admission constants use their core contracts", () => {
    expect([SUBAGENT_CAP_REACHED_CODE, SUBAGENT_TREE_FULL_CODE]).toEqual([AiErrorCode.SubagentCapReached, AiErrorCode.SubagentTreeFull]);
    expect([DELEGATE_CAP_REACHED_CODE, DELEGATE_TREE_FULL_CODE]).toEqual([AiErrorCode.DelegateCapReached, AiErrorCode.DelegateTreeFull]);
  });

  test.each([
    { background: false, code: AiErrorCode.DelegateTreeFull, expected: AiErrorCode.SubagentTreeFull },
    { background: true, code: AiErrorCode.DelegateTreeFull, expected: AiErrorCode.SubagentTreeFull },
    { background: false, code: AiErrorCode.SubagentTreeFull, expected: AiErrorCode.SubagentTreeFull },
    { background: true, code: "fixture_refused", expected: "fixture_refused" },
  ])("runner refusal normalizes $code with background=$background", async ({ background, code, expected }) => {
    const jobs = new AiJobs();
    const runtime = new AgentAssignmentRuntime({ approver: () => null }, [assignment({ background })]);
    const result = await runtime.invoke(call({ jobs, delegates: { run: async () => { throw new AiDelegateRefused(code, "unavailable"); } } }));
    expect(result).toMatchObject({ kind: "failed", error: { code: expected } });
  });

  test("legacy constructors retain runtime and refusal identity", () => {
    expect(AiDelegateRuntime).toBe(AgentAssignmentRuntime);
    expect(new AssignmentRefused("fixture", "refused")).toBeInstanceOf(AiDelegateRefused);
  });

  test.each(["assignmentRunner", "delegateRunner"] as const)("AiAgent forwards %s through tool execution", async (key) => {
    const seen: RunInput[] = [];
    const runner = { run: async (input: RunInput) => { seen.push(input); return { response, childSessionId: "session-1" }; } };
    const lead = new AiAgent("lead", {
      model: "test:m", client: new ScriptedGenerator(toolCall("child", { input: { task: "work" } }), answer("finished")),
      assignments: [assignment()],
    });
    await lead.request("start", { [key]: runner });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ assignment: { name: "child" }, delegate: { name: "child" }, task: "work", callId: "tu-1" });
  });

  test("a routed invocation keeps the canonical runner", async () => {
    const seen: RunInput[] = [];
    const runner: IAgentAssignmentRunner = { run: async (input) => { seen.push(input); return { response, childSessionId: null }; } };
    const router = new AiToolRouter([{ name: "work", runtime: new AgentAssignmentRuntime({ approver: () => null }, [assignment()]) }]);
    await router.invoke(call({ tool: "work___child", enabled: aiToolListOf(["work___child"]), assignments: runner }));
    expect(seen).toHaveLength(1);
  });

  test("harness services forward the canonical runner", async () => {
    let starts = 0;
    const runtime = new AgentAssignmentRuntime({ approver: () => null }, [assignment()]);
    const services = await servicesOf({ runtime });
    const host = new AiHost({ cliTool: (name) => name, plain: (name) => name }, {
      ...services, assignments: { run: async () => { starts++; return { response, childSessionId: null }; } },
    });
    try {
      await host.call("child", { task: "work" }, "call-1");
      expect(starts).toBe(1);
    } finally { services.cancellation.cancel("fixture ended"); }
  });

  test("background work binds its child session and settles once", async () => {
    const jobs = new AiJobs();
    let starts = 0;
    let finishes = 0;
    const settled = Promise.withResolvers<string>();
    const unsubscribe = jobs.onSettled((job) => { settled.resolve(job.childSessionId!); });
    const runtime = new AgentAssignmentRuntime({ approver: () => null }, [assignment({ background: true, onFinish: () => { finishes++; } })]);
    try {
      const outcome = await runtime.invoke(call({ jobs, assignments: { run: async (input: RunInput) => {
        starts++;
        input.onSession?.("child-session");
        return { response, childSessionId: "child-session" };
      } } }));
      expect(outcome.kind).toBe("completed");
      expect(await settled.promise).toBe("child-session");
      expect([starts, finishes]).toEqual([1, 1]);
    } finally { unsubscribe(); await jobs.shutdown(); }
  });

  test("grouped starts retain deterministic child call IDs", async () => {
    const seen: string[] = [];
    const runner: IAgentAssignmentRunner = { run: async (input) => { seen.push(input.callId); return { response, childSessionId: null }; } };
    const runtime = new AgentAssignmentRuntime({ approver: () => null }, [assignment({ grouped: true, agentId: "child" })]);
    await runtime.invoke(call({ tool: AGENT_START, input: { agents: [{ agent: "child", task: "a" }, { agent: "child", task: "b" }] }, assignments: runner }));
    expect(seen).toEqual(["call-1#0", "call-1#1"]);
  });

  test.each([
    { configured: undefined, given: undefined, expected: undefined },
    { configured: 10, given: 3, expected: 3 },
    { configured: 3, given: 10, expected: 3 },
  ])("runner receives the capped soft budget: $configured / $given", async ({ configured, given, expected }) => {
    let budget: RunInput["budget"] | undefined;
    const runtime = new AgentAssignmentRuntime({ approver: () => null }, [assignment({ maxSteps: 4, maxSeconds: configured })]);
    await runtime.invoke(call({ input: { task: "work", ...(given === undefined ? {} : { timeout_seconds: given }) }, assignments: {
      run: async (input: RunInput) => { budget = input.budget; return { response, childSessionId: null }; },
    } }));
    expect(budget).toEqual({ maxSteps: 4, ...(expected === undefined ? {} : { maxSeconds: expected, softSeconds: true }) });
  });

  test("an already canceled call does not reach either runner", async () => {
    let starts = 0;
    const runner = { run: async () => { starts++; return { response, childSessionId: null }; } };
    const runtime = new AgentAssignmentRuntime({ approver: () => null }, [assignment()]);
    const result = await runtime.invoke(call({ signal: AbortSignal.abort(), assignments: runner, delegates: runner }));
    expect([result.kind, starts]).toEqual(["failed", 0]);
  });

  test("in-flight cancellation reaches the runner signal", async () => {
    const controller = new AbortController();
    let aborted = false;
    const runner: IAgentAssignmentRunner = { run: async (input) => {
      input.signal!.addEventListener("abort", () => { aborted = true; }, { once: true });
      controller.abort();
      return { response, childSessionId: null };
    } };
    await new AgentAssignmentRuntime({ approver: () => null }, [assignment()]).invoke(call({ signal: controller.signal, assignments: runner }));
    expect(aborted).toBe(true);
  });

  test("a legacy runner refusal is still handled before a background job starts", async () => {
    const jobs = new AiJobs();
    const runner: IAiDelegateRunner = { run: async () => { throw new AiDelegateRefused("fixture_refused", "unavailable"); } };
    const result = await new AgentAssignmentRuntime({ approver: () => null }, [assignment({ background: true })]).invoke(call({ delegates: runner, jobs }));
    expect(result).toMatchObject({ kind: "failed", error: { code: "fixture_refused" } });
    expect(await jobs.running()).toBe(0);
  });
});

describe("assignment admission", () => {
  test.each(["assignments", "delegates"] as const)("%s uses the same pending-job cap", async (key) => {
    const jobs = new AiJobs();
    jobs.running = async () => 21;
    let starts = 0;
    const runtime = new AgentAssignmentRuntime({ approver: () => null }, [assignment({ background: true, maxRunning: 1 })]);
    const result = await runtime.invoke(call({ jobs, [key]: { run: async () => { starts++; return { response, childSessionId: null }; } } }));
    expect(result).toMatchObject({ kind: "failed", error: { code: SUBAGENT_CAP_REACHED_CODE } });
    expect(starts).toBe(0);
  });

  test.each(["assignments", "delegates"] as const)("%s configuration preserves the depth bound", (key) => {
    let agent = child();
    for (let depth = 1; depth <= MAX_SUBAGENT_DEPTH; depth++) {
      agent = new AiAgent(`level-${depth}`, { model: "test:m", [key]: [assignment({ agent })] });
    }
    expect(subagentDepthOf(agent.configuredAssignments)).toBe(MAX_SUBAGENT_DEPTH);
    expect(() => checkAssignments("too-deep", [assignment({ agent })])).toThrow("at most 3");
  });
});

describe("in-memory assignment permissions", () => {
  test.each([
    { mode: AiPermissionMode.Manual, writes: 0 },
    { mode: AiPermissionMode.Bypass, writes: 1 },
  ])("effective parent $mode caps child permissions", async ({ mode, writes }) => {
    let written = 0;
    const write = tool({ name: "write_fixture", description: "Fixture write", input: z.object({}), access: AiToolAccess.Write, run: () => { written++; return "written"; } });
    const agent = new AiAgent("child", {
      model: "test:m", client: new ScriptedGenerator(toolCall("write_fixture"), answer("done")), tools: [write],
      settings: { permissions: { mode: AiPermissionMode.Bypass } },
    });
    const runtime = new AgentAssignmentRuntime({ approver: () => async () => false }, [assignment({ agent })]);
    await runtime.invoke(call({ permissions: { mode } }));
    expect(written).toBe(writes);
  });

  test("child turns retain legacy metadata beside assignment keys", async () => {
    let metadata: Readonly<Record<string, string>> | undefined;
    const runtime = new AgentAssignmentRuntime({ approver: () => null }, [assignment({ onFinish: (finish) => { metadata = finish.response.metadata; } })]);
    await runtime.invoke(call());
    expect(metadata).toEqual({ assignment: "child", assigned_by_call: "call-1", delegate: "child", delegated_by_call: "call-1" });
  });
});
