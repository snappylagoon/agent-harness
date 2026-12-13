import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { AiGraph } from "@agent-harness/agent/engine/Graph";
import { AiNode, AiNodeOutput } from "@agent-harness/agent/engine/Node";
import type { AiNodeInput } from "@agent-harness/agent/engine/Node";
import { END } from "@agent-harness/agent/engine/Route";
import type { AiGraphStep } from "@agent-harness/agent/engine/Step";
import { to } from "@agent-harness/agent/engine/Transition";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { HookDecisionKind, HookDispatcher, HookEvent } from "@agent-harness/agent/hooks/index";
import type { HookPayload } from "@agent-harness/agent/hooks/index";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import { ScriptedGenerator, answer } from "./EngineSupport";

const down = aiCallError({ kind: AiCallErrorKind.Request, code: "invalid_request", message: "no such model", retryable: false });

/** An agent whose model fails, so its turn ends `failed` and `stop_failure` fires. */
const failing = (): AiAgent => new AiAgent("a", { model: "test:m", client: new ScriptedGenerator(down) });

const settle = async (ms = 30): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms));

/** A node that asks the gates of `pre_tool_use` and says what they decided: the loop point an event agent will build. */
class Probe extends AiNode {
  verdicts: Awaited<ReturnType<AiGraphStep["hooks"]["gate"]>>[] = [];

  async run(_input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const verdict = await step.hooks.gate(HookEvent.PreToolUse, {
      tool_name: "bash",
      tool_use_id: "tu-1",
      tool_input: { command: "rm -rf /" },
      step: 1,
      access: "write",
    });
    this.verdicts.push(verdict);
    return AiNodeOutput.success([answer(`${verdict.decision}: ${verdict.reason ?? ""}`).message]);
  }
}

function probed(): { agent: AiAgent; probe: Probe } {
  const probe = new Probe();
  const graph = new AiGraph("probe", { entry: probe, closer: CLOSE, nodes: [probe.transitions(to(END.completed))] });
  return { agent: new AiAgent("a", { model: "test:m", client: new ScriptedGenerator(answer("unused")), graph }), probe };
}

describe("an agent's own hooks", () => {
  test("onHook reacts to an event in every run, by its PascalCase name too, with the payload of a bare agent", async () => {
    const agent = failing();
    const seen: HookPayload[] = [];
    agent.onHook("StopFailure", (payload) => void seen.push(payload));
    const response = await agent.request("hi");
    await settle();
    expect(response.status).toBe("failed");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ event: "stop_failure", session_id: null, tenant: "default", turn_id: response.id, state: "failed" });
  });

  test("offHook stops a hook", async () => {
    const agent = failing();
    const seen: HookPayload[] = [];
    const id = agent.onHook(HookEvent.StopFailure, (payload) => void seen.push(payload));
    expect(agent.offHook(id)).toBe(true);
    expect(agent.offHook(id)).toBe(false);
    await agent.request("hi");
    await settle();
    expect(seen).toEqual([]);
  });

  test("a hook on a run is that run's only, and cannot be added once the run started", async () => {
    const agent = failing();
    const seen: string[] = [];
    const run = agent.request("hi").onHook(HookEvent.StopFailure, () => void seen.push("run"));
    await run;
    await agent.request("again");
    await settle();
    expect(seen).toEqual(["run"]);
    expect(() => run.onHook(HookEvent.StopFailure, () => undefined)).toThrow("before the run starts");
  });

  test("the turn records each invocation as hook.started then hook.completed (or hook.failed) in its own events", async () => {
    const agent = failing();
    agent.onHook(HookEvent.StopFailure, () => undefined, { id: "fine" });
    agent.onHook(HookEvent.StopFailure, () => { throw new Error("boom"); }, { id: "breaks" });
    const events: AiAgentEvent[] = [];
    await agent.request("hi").onEvent((event) => void events.push(event));
    const hooks = events.filter((event) => event.kind.startsWith("hook."));
    // observe hooks run side by side, so only each hook's own lines keep their order
    const linesOf = (id: string): string[] => hooks.filter((event) => (event as { hookId: string }).hookId === id).map((event) => event.kind);
    expect(linesOf("fine")).toEqual(["hook.started", "hook.completed"]);
    expect(linesOf("breaks")).toEqual(["hook.started", "hook.failed"]);
    // the turn went on, and the numbers are one run
    expect(events.map((event) => event.seq)).toEqual(events.map((_event, at) => at + 1));
  });
});

describe("a gate called from the loop", () => {
  test("the agent's gate decides, and the verdict and the record say so", async () => {
    const { agent, probe } = probed();
    agent.gate(HookEvent.PreToolUse, () => ({ decision: HookDecisionKind.Block, reason: "no rm" }), { id: "guard", matcher: "bash" });
    const events: AiAgentEvent[] = [];
    await agent.request("hi").onEvent((event) => void events.push(event));
    expect(probe.verdicts[0]).toMatchObject({ decision: "block", reason: "no rm", blockedBy: "guard" });
    expect(events.filter((event) => event.kind === "hook.completed")).toMatchObject([{ hookId: "guard", hookKind: "gate", decision: "block" }]);
  });

  test("a matcher that does not match leaves the gate unasked, and with no gate the verdict is defer", async () => {
    const { agent, probe } = probed();
    agent.gate(HookEvent.PreToolUse, () => ({ decision: HookDecisionKind.Block }), { matcher: "read_*" });
    await agent.request("hi");
    expect(probe.verdicts[0]?.decision).toBe("defer");
  });

  test("a gate that throws fails closed, and the run's gate comes after the agent's", async () => {
    const { agent, probe } = probed();
    const order: string[] = [];
    agent.gate(HookEvent.PreToolUse, () => (order.push("agent"), { decision: HookDecisionKind.Allow }));
    await agent.request("hi").gate(HookEvent.PreToolUse, () => (order.push("run"), { decision: HookDecisionKind.Allow }));
    expect(order).toEqual(["agent", "run"]);
    const broken = probed();
    broken.agent.gate(HookEvent.PreToolUse, () => { throw new Error("down"); }, { id: "down" });
    await broken.agent.request("hi");
    expect(broken.probe.verdicts[0]).toMatchObject({ decision: "block", blockedBy: "down" });
    expect(probe.verdicts[0]?.decision).toBe("allow");
  });
});

describe("a shared dispatcher", () => {
  test("useHooks runs the shared hooks before the agent's own, in every agent that uses it", async () => {
    const shared = new HookDispatcher();
    const order: string[] = [];
    shared.register({ id: "shared", event: HookEvent.StopFailure, handler: () => void order.push("shared") });
    const one = failing();
    const two = failing();
    one.useHooks(shared);
    two.useHooks(shared);
    one.onHook(HookEvent.StopFailure, () => void order.push("one"));
    await one.request("hi");
    await two.request("hi");
    await settle();
    expect(order).toEqual(["shared", "one", "shared"]);
    one.useHooks(null);
    await one.request("hi");
    await settle();
    expect(order).toEqual(["shared", "one", "shared", "one"]);
  });

  test("a shared gate is asked from the loop like the agent's own", async () => {
    const shared = new HookDispatcher();
    shared.register({ id: "policy", event: HookEvent.PreToolUse, kind: "gate", handler: () => ({ decision: HookDecisionKind.Ask, reason: "ask first" }) });
    const { agent, probe } = probed();
    agent.useHooks(shared);
    await agent.request("hi");
    expect(probe.verdicts[0]).toMatchObject({ decision: "ask", reason: "ask first" });
  });
});
