import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { conversationGraph } from "@agent-harness/agent/default/graphs/index";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { HookDecisionKind, HookEvent } from "@agent-harness/agent/hooks/index";
import type { HookDecision, HookPayload } from "@agent-harness/agent/hooks/index";
import { aiMessageText } from "@agent-harness/core/Messages";
import { ScriptedGenerator, answer, chatSaid } from "./EngineSupport";

const CONTINUE: HookDecision = { continue: true, reason: "check the sources" };
const ALLOW: HookDecision = { decision: HookDecisionKind.Allow };

function agentWith(generator: ScriptedGenerator, options: { redact?: (text: string) => string; graph?: boolean } = {}): AiAgent {
  return new AiAgent("a", {
    model: "test:m",
    client: generator,
    ...(options.redact === undefined ? {} : { redact: options.redact }),
    ...(options.graph === true ? { graph: conversationGraph({ title: false, facts: false }) } : {}),
  });
}

/** What the model was sent on its call number `at`: the text of every message. */
const sentAt = (generator: ScriptedGenerator, at: number): string[] =>
  (generator.requests[at] === undefined ? [] : chatSaid(generator.requests[at])).map((message) => `${message.role}: ${message.text}`);

const gateIds = (events: readonly AiAgentEvent[]): string[] =>
  events.filter((event) => event.kind === "hook.completed").map((event) => (event as { hookId: string }).hookId);

describe("the stop gate", () => {
  test("allow ends the turn as before, and the payload says what the exit is", async () => {
    const generator = new ScriptedGenerator(answer("the answer"));
    const agent = agentWith(generator);
    const seen: HookPayload[] = [];
    agent.gate(HookEvent.Stop, (payload) => (seen.push(payload), ALLOW));
    const response = await agent.request("hi");
    expect(response.status).toBe("completed");
    expect(generator.calls).toBe(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ event: "stop", step: 1, stop_reason: "end_turn", continues: 0, answer_text: "the answer", turn_id: response.id });
  });

  test("the answer in the payload goes through the turn's screen", async () => {
    const agent = agentWith(new ScriptedGenerator(answer("secret: 1234")), { redact: (text) => text.replace(/\d+/g, "###") });
    const seen: HookPayload[] = [];
    agent.gate(HookEvent.Stop, (payload) => (seen.push(payload), ALLOW));
    await agent.request("hi");
    expect(seen[0]?.["answer_text"]).toBe("secret: ###");
  });

  test("continue keeps the turn going once: the reason is said to the model as a hook's instruction, then allow ends it", async () => {
    const generator = new ScriptedGenerator(answer("first"), answer("second"));
    const agent = agentWith(generator);
    const seen: HookPayload[] = [];
    agent.gate(HookEvent.Stop, (payload) => (seen.push(payload), seen.length === 1 ? CONTINUE : ALLOW), { id: "sources" });
    const events: AiAgentEvent[] = [];
    const response = await agent.request("hi").onEvent((event) => void events.push(event));
    expect(response.status).toBe("completed");
    expect(generator.calls).toBe(2);
    expect(sentAt(generator, 1)).toEqual(["user: hi", "assistant: first", "user: [from hook sources] check the sources"]);
    expect(seen.map((payload) => [payload["step"], payload["continues"], payload["answer_text"]])).toEqual([
      [1, 0, "first"],
      [2, 1, "second"],
    ]);
    expect(events.filter((event) => event.kind === "control.applied")).toHaveLength(1);
  });

  test("block is a continue too, labelled with the hook that blocked", async () => {
    const generator = new ScriptedGenerator(answer("first"), answer("second"));
    const agent = agentWith(generator);
    let asked = 0;
    agent.gate(HookEvent.Stop, () => (asked += 1) === 1 ? { decision: HookDecisionKind.Block, reason: "cite a source" } : ALLOW, { id: "cite" });
    const response = await agent.request("hi");
    expect(response.status).toBe("completed");
    expect(sentAt(generator, 1).at(-1)).toBe("user: [from hook cite] cite a source");
  });

  test("a hook that never lets go is cut off at the cap: the turn ends with its answer, after 3 extra steps", async () => {
    const table: [string, HookDecision][] = [
      ["continue", CONTINUE],
      ["block", { decision: HookDecisionKind.Block, reason: "again" }],
    ];
    for (const [, decision] of table) {
      const generator = new ScriptedGenerator(answer("one"), answer("two"), answer("three"), answer("four"));
      const agent = agentWith(generator);
      agent.gate(HookEvent.Stop, () => decision, { id: "greedy" });
      const events: AiAgentEvent[] = [];
      const response = await agent.request("hi").onEvent((event) => void events.push(event));
      expect(response.status).toBe("completed");
      expect(generator.calls).toBe(4);
      expect(sentAt(generator, 3).filter((line) => line.startsWith("user: [from hook"))).toHaveLength(3);
      // the gate is asked on every answer, the fourth too, and is not followed then
      expect(gateIds(events)).toEqual(["greedy", "greedy", "greedy", "greedy"]);
    }
  });

  test("the budget is never exceeded by a continue: the turn ends exhausted", async () => {
    const generator = new ScriptedGenerator(answer("one"), answer("two"), answer("three"));
    const agent = agentWith(generator);
    agent.gate(HookEvent.Stop, () => CONTINUE);
    const response = await agent.request("hi", { settings: { budget: { maxSteps: 2 } } });
    expect(response.status).toBe("exhausted");
    expect(generator.calls).toBe(2);
  });

  test("a gate that fails: closed keeps the turn going until the cap (the reason says it failed), open lets it end", async () => {
    const closed = new ScriptedGenerator(answer("one"), answer("two"), answer("three"), answer("four"));
    const closedAgent = agentWith(closed);
    closedAgent.gate(HookEvent.Stop, () => { throw new Error("down"); }, { id: "flaky" });
    expect((await closedAgent.request("hi")).status).toBe("completed");
    expect(closed.calls).toBe(4);
    expect(sentAt(closed, 1).at(-1)).toContain("[from hook flaky] hook flaky failed closed: down");

    const open = new ScriptedGenerator(answer("one"), answer("two"));
    const openAgent = agentWith(open);
    openAgent.gate(HookEvent.Stop, () => { throw new Error("down"); }, { failure: "open" });
    expect((await openAgent.request("hi")).status).toBe("completed");
    expect(open.calls).toBe(1);
  });

  test("an observer of stop changes nothing, a gate that defers or asks lets the turn end, and with no hook the node is never entered", async () => {
    for (const decision of [undefined, { decision: HookDecisionKind.Ask }, { decision: HookDecisionKind.Defer }] as const) {
      const generator = new ScriptedGenerator(answer("one"), answer("two"));
      const agent = agentWith(generator);
      const seen: HookPayload[] = [];
      agent.onHook(HookEvent.Stop, (payload) => void seen.push(payload));
      if (decision !== undefined) {
        agent.gate(HookEvent.Stop, () => decision);
      }
      const response = await agent.request("hi");
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(generator.calls).toBe(1);
      expect(response.status).toBe("completed");
      expect(seen).toHaveLength(1);
    }
    const bare = agentWith(new ScriptedGenerator(answer("one")));
    const events: AiAgentEvent[] = [];
    await bare.request("hi").onEvent((event) => void events.push(event));
    expect(events.map((event) => event.kind).filter((kind) => kind.startsWith("hook."))).toEqual([]);
    expect(JSON.stringify(events)).not.toContain("exit_guard");
  });

  test("the conversation graph guards the exit too", async () => {
    const generator = new ScriptedGenerator(answer("first"), answer("second"));
    const agent = agentWith(generator, { graph: true });
    let asked = 0;
    agent.gate(HookEvent.Stop, () => ((asked += 1) === 1 ? CONTINUE : ALLOW));
    const response = await agent.request("hi");
    expect(response.status).toBe("completed");
    expect(generator.calls).toBe(2);
  });
});
