import { describe, expect, test } from "bun:test";
import { z } from "zod";

import { AiToolAccess, aiAgentResponseOutputText, tool } from "@agent-harness/agent";
import { delegateOutcomeOf } from "@agent-harness/agent/Delegates";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import {
  SUBAGENT_TIME_LIMIT_REACHED_LABEL,
  SessionDelegateRunner,
} from "@agent-harness/sessions/services/SessionSubAgents";
import { executeTurn, startTurn } from "@agent-harness/sessions/services/SessionTurns";
import { chatToolNames } from "../agent/EngineSupport";
import { ScriptedGenerator, ann, answer, delegateAgent, noteTool, subAgentWorld, toolCall } from "./SubAgentSupport";

describe("a sub-agent past its time limit", () => {
  test("is steered to sum up, disables tool calls without asking approval, completes, and keeps tool calls disabled on follow-up turns", async () => {
    const world = await subAgentWorld([], () => []);
    const saved: string[] = [];
    let lookups = 0;
    const slowLookup = tool({
      name: "slow_lookup",
      description: "Slow lookup.",
      input: z.object({}),
      access: AiToolAccess.Read,
      run: () => {
        lookups += 1;
        world.clock.advance(30);
        return "found";
      },
    });
    const generator = new ScriptedGenerator(
      // Pass 1 (before limit, t=0 < 30s): calls slow_lookup, advancing clock by 30s
      toolCall("slow_lookup", { id: "tu-1" }),
      // Pass 2 (after limit, t=30s >= 30s): steered with TIME_LIMIT_TEXT; tries to call write tool save_note -> refused without asking approval
      toolCall("save_note", { id: "tu-2", input: { text: "blocked write" } }),
      // Pass 3: writes summary
      answer("half done"),
      // Follow-up turn (e.g. via agent_message): tries to call slow_lookup -> tools stay disabled for the session
      toolCall("slow_lookup", { id: "tu-3" }),
      answer("follow-up summary without tools"),
    );
    const childAgent = delegateAgent("researcher", generator, {
      clock: world.clock,
      tools: [slowLookup, noteTool(saved)],
    });
    const runner = new SessionDelegateRunner(
      world.env,
      { startTurn, executeTurn },
      world.session.id,
      "turn",
      async () => {
        world.asked.count += 1;
        return true;
      },
    );

    const ran = await runner.run({
      delegate: { name: "researcher", description: "Finds.", agent: childAgent },
      task: "find",
      callId: "call",
      caller: ann,
      approver: null,
      signal: undefined,
      instructions: undefined,
      budget: { maxSeconds: 30 },
    });

    // Only the initial tool call before expiry ran; the post-limit write tool never ran and never asked for approval.
    expect(lookups).toBe(1);
    expect(saved).toEqual([]);
    expect(world.asked.count).toBe(0);
    expect(JSON.stringify(generator.requests[1])).toContain("reached your time limit");
    expect(JSON.stringify(generator.requests[1])).toContain("Tool calls are now disabled");
    expect(JSON.stringify(generator.requests[2])).toContain(
      "the time for this turn is up: tools are off, write your final answer now",
    );

    const outcome = delegateOutcomeOf("researcher", ran.response);
    expect(outcome.kind === "completed" ? outcome.output : outcome.kind).toBe(
      "(stopped at its time limit; this is its summary)\nhalf done",
    );

    // Verify child session recorded the time-limit-reached flag so follow-up turns in that session still have tools disabled.
    const childSessionId = ran.childSessionId!;
    const childSession = await world.uow.sessions.get(childSessionId);
    expect(childSession?.labels[SUBAGENT_TIME_LIMIT_REACHED_LABEL]).toBe("true");

    // Follow-up turn using the child agent as the host's agent source (matching how catalog sub-agents resume on agent_message).
    const childEnv = {
      ...world.env,
      agents: new StaticAgentSource((_session, _config, commit) => childAgent.withCommit(commit)),
    };
    const followUp = await startTurn(childEnv, {
      caller: ann,
      sessionId: childSessionId,
      message: "can you clarify what remained unfinished?",
    });
    await childEnv.uow.commit();
    const followUpDone = await executeTurn(childEnv, { turnId: followUp.turn.id });
    expect(aiAgentResponseOutputText(followUpDone.response)).toBe("follow-up summary without tools");
    expect(lookups).toBe(1);
    expect(chatToolNames(generator.requests[3]!)).toEqual([]);
    expect(JSON.stringify(generator.requests[4])).toContain(
      "the time for this turn is up: tools are off, write your final answer now",
    );
  });
});
