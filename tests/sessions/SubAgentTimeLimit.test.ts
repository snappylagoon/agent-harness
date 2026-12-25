import { describe, expect, test } from "bun:test";

import { delegateOutcomeOf } from "@agent-harness/agent/Delegates";
import { SessionDelegateRunner } from "@agent-harness/sessions/services/SessionSubAgents";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { ScriptedGenerator, answer, delegateAgent, subAgentWorld } from "./SubAgentSupport";

describe("a sub-agent past its time limit", () => {
  test("is asked to sum up, completes, and the lead is told it was cut short", async () => {
    const world = await subAgentWorld([], () => []);
    const generator = new ScriptedGenerator(answer("half done"));
    const runner = new SessionDelegateRunner(world.env, { startTurn, executeTurn }, world.session.id, "turn");

    const ran = await runner.run({
      delegate: { name: "researcher", description: "Finds.", agent: delegateAgent("researcher", generator) },
      task: "find",
      callId: "call",
      caller: null,
      approver: null,
      signal: undefined,
      instructions: undefined,
      budget: { maxSeconds: 0.000001 },
    });

    expect(JSON.stringify(generator.requests[0])).toContain("reached your time limit");
    const outcome = delegateOutcomeOf("researcher", ran.response);
    expect(outcome.kind === "completed" ? outcome.output : outcome.kind).toBe("(stopped at its time limit; this is its summary)\nhalf done");
  });
});
