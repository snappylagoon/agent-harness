import { describe, expect, test } from "bun:test";

import { ManualClock } from "@agent-harness/core/Clock";
import { aiMessageText } from "@agent-harness/core/Messages";
import { AiStopReason, AiUsageSchema } from "@agent-harness/core/generation/index";
import { CLOSE, Close } from "@agent-harness/agent/default/nodes/Close";
import { GENERATE } from "@agent-harness/agent/default/nodes/Generate";
import { DEFAULT_GRAPH } from "@agent-harness/agent/default/index";
import { isFinalAnswer } from "@agent-harness/agent/default/Rules";
import { canceled, hasToolCalls, stopReasonIs } from "@agent-harness/agent/engine/Conditions";
import { AiGraph, AiGraphError } from "@agent-harness/agent/engine/Graph";
import { AiNode, AiNodeContractError, AiNodeOutput } from "@agent-harness/agent/engine/Node";
import { END } from "@agent-harness/agent/engine/Route";
import { to } from "@agent-harness/agent/engine/Transition";
import type { AiNodeTransitions } from "@agent-harness/agent/engine/Transition";
import { AiBudgetDimension, AiLoopBudgetSchema, AiTurnSpendSchema } from "@agent-harness/agent/records/Context";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { STEP } from "@agent-harness/agent/records/Messages";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { z } from "zod";
import { AiToolAccess, LocalRuntime, tool } from "@agent-harness/agent";
import {
  AT,
  Asks,
  Pick,
  ScriptedGenerator,
  Spends,
  agentContext,
  answer,
  chatToolNames,
  eventsOf,
  recordingStep,
  toolCall,
  user,
} from "./EngineSupport";

function graphOf(entry: AiNode, ...nodes: AiNodeTransitions[]): AiGraph {
  return new AiGraph("custom.test", { entry, closer: CLOSE, nodes });
}

describe("the default graph", () => {
  test("ends a canceled or failed node before any transition is asked", () => {
    for (const node of ["generate", "approval"]) {
      const ids = DEFAULT_GRAPH.edgesFrom(node).map((edge) => edge.id);
      expect(ids[0]).toBe("cancel");
      expect(ids.indexOf(`${node}.canceled`)).toBeLessThan(ids.indexOf(`${node}.failed`));
      expect(ids.indexOf(`${node}.failed`)).toBeLessThan(ids.length - 1);
    }
    expect(DEFAULT_GRAPH.entry.name).toBe("compaction");
  });
});

describe("a graph that would not run is refused by its constructor", () => {
  test("two nodes may not share a name", () => {
    const a = new Pick("custom.a");
    const twin = new Pick("custom.a");
    expect(() => graphOf(a, a.transitions(to(twin)), twin.transitions(to(END.completed)))).toThrow(
      "two nodes are named 'custom.a'",
    );
  });

  test("a node nothing reaches, or that reaches no end, is refused", () => {
    const a = new Pick("custom.a");
    const b = new Pick("custom.b");
    const c = new Pick("custom.c");
    let said = "";
    try {
      graphOf(a, a.transitions(to(END.completed)), b.transitions(to(c)), c.transitions(to(b)));
    } catch (error) {
      said = error instanceof AiGraphError ? error.message : "";
    }
    expect(said).toContain("custom.b cannot be reached");
    expect(said).toContain("custom.c cannot reach an ending");
  });

  test("the closer is not a node of the graph", () => {
    expect(() => graphOf(GENERATE, GENERATE.transitions(to(CLOSE)))).toThrow("the closer");
  });

  test("a node with no transitions, or whose last has a condition, is refused", () => {
    const a = new Pick("custom.a");
    expect(() => graphOf(a, a.transitions())).toThrow("it has no transitions");
    expect(() => graphOf(a, a.transitions(to(END.completed, { when: () => true, label: "maybe" })))).toThrow(
      "must have no `when`",
    );
  });

  test("a label may not repeat", () => {
    const a = new Pick("custom.a");
    expect(() =>
      graphOf(a, a.transitions(to(END.failed, { when: () => false, label: "x" }), to(END.completed, { label: "x" }))),
    ).toThrow("two transitions are labelled 'x'");
  });

  test("the kit's cancel route stays first, whatever the graph adds", () => {
    const a = new Pick("custom.a");
    const graph = new AiGraph("custom.test", {
      entry: a,
      closer: CLOSE,
      nodes: [a.transitions(to(END.completed))],
      any: [to(END.failed, { when: canceled(), label: "stopped" })],
    });
    expect(graph.edgesFrom("custom.a").map((edge) => edge.id).slice(0, 2)).toEqual(["cancel", "any.stopped"]);
  });
});

describe("a graph runs itself", () => {
  test("moves between nodes without states, entered by the edge that led there", async () => {
    const draft = new Pick("custom.draft");
    const review = new Pick("custom.review");
    const graph = graphOf(draft, draft.transitions(to(review)), review.transitions(to(END.completed)));
    const { step, events } = recordingStep();

    const result = await graph.run(agentContext(), { step });

    const entered = eventsOf(events, "graph.entered").map((event) => `${event.node} via ${event.enteredBy}`);
    expect(entered).toEqual(["custom.draft via request", "custom.review via custom.draft.custom.review", "close via custom.review.completed"]);
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(result.edge).toBe("custom.review.completed");
  });

  test("a transition list takes the first that passes, in order", async () => {
    const a = new Pick("custom.a");
    const picks = a.transitions(
      to(END.failed, { when: () => false, label: "never" }),
      to(END.completed, { label: "other" }),
    );
    const reordered = a.transitions(to(END.canceled, { when: () => true, label: "first" }), to(END.completed));

    const one = await graphOf(a, picks).run(agentContext(), { step: recordingStep().step });
    const two = await graphOf(a, reordered).run(agentContext(), { step: recordingStep().step });

    expect([one.status, two.status]).toEqual([AiTurnOutcome.Completed, AiTurnOutcome.Canceled]);
  });

  test("extends the default graph with a custom node on a conditional route", async () => {
    const verify = new Pick("custom.verify");
    const custom = DEFAULT_GRAPH.insert(
      GENERATE,
      to(verify, {
        when: isFinalAnswer().and(stopReasonIs(AiStopReason.StopSequence)),
        label: "verify",
      }),
      { before: "final answer", nodes: [verify.transitions(to(END.completed, { label: "verified" }))] },
    );
    const { step, events } = recordingStep(new ScriptedGenerator(answer("Done.", { stop: AiStopReason.StopSequence })));

    const result = await custom.run(agentContext(), { step });

    const entered = eventsOf(events, "graph.entered").map((event) => `${event.node} via ${event.enteredBy}`);
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(entered).toContain("custom.verify via generate.verify");
    expect(entered).toContain("close via custom.verify.verified");
  });

  test("a model answer ends the default graph with a record of the generation", async () => {
    const generator = new ScriptedGenerator(answer("Hello there.", { usage: AiUsageSchema.parse({ inputTokens: 7, outputTokens: 3 }) }));
    const { step } = recordingStep(generator);

    const result = await DEFAULT_GRAPH.run(agentContext(), { step });

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(generator.calls).toBe(1);
    expect(result.context.turn.spend.usage.inputTokens).toBe(7);
    expect(result.context.turn.spend.usage.outputTokens).toBe(3);
    expect(result.context.turn.spend.steps).toBe(1);
    const last = result.context.turn.messages.filter((m) => m.role === AiRole.ASSISTANT).at(-1);
    expect(last !== undefined && aiMessageText(last)).toBe("Hello there.");
  });

  test("a node leaves a step message only when it has something to record", async () => {
    const { step, events } = recordingStep(new ScriptedGenerator(answer("ok")));

    const result = await DEFAULT_GRAPH.run(agentContext(), { step });

    expect(result.context.turn.messages.some((m) => m.role === STEP)).toBe(true);
    const appended = eventsOf(events, "message.appended");
    expect(appended.every((event) => event.producedBy !== "closing")).toBe(true);
  });
});

describe("the wrap-up time is soft: the call still happens, with no tools and an instruction to write up", () => {
  const run = async (seconds: number) => {
    const generator = new ScriptedGenerator(answer("summary"));
    const clock = new ManualClock(AT);
    clock.advance(seconds);
    const { step } = recordingStep(generator, { clock });
    const result = await graphOf(GENERATE, GENERATE.transitions(to(END.completed))).run(
      agentContext(undefined, { budget: AiLoopBudgetSchema.parse({ wrapUpSeconds: 30 }) }),
      { step },
    );
    return { result, request: JSON.stringify(generator.requests[0]) };
  };

  test.each([
    { name: "before the time", seconds: 29, told: false },
    { name: "at the time", seconds: 30, told: true },
  ])("$name", async ({ seconds, told }) => {
    const { result, request } = await run(seconds);
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(request.includes("Your time is up")).toBe(told);
  });
});

describe("a soft time limit steers the turn to sum up instead of stopping it", () => {
  test.each([
    { name: "before the time", seconds: 29, asked: false },
    { name: "past the time", seconds: 30, asked: true },
  ])("$name", async ({ seconds, asked }) => {
    const generator = new ScriptedGenerator(answer("summary"));
    const clock = new ManualClock(AT);
    clock.advance(seconds);
    const { step } = recordingStep(generator, { clock });

    const result = await graphOf(GENERATE, GENERATE.transitions(to(END.completed))).run(
      agentContext(undefined, { budget: AiLoopBudgetSchema.parse({ maxSeconds: 30, softSeconds: true }) }),
      { step },
    );

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(JSON.stringify(generator.requests[0]).includes("reached your time limit")).toBe(asked);
    expect(JSON.stringify(generator.requests[0]).includes("Your time is up")).toBe(asked);
  });

  test("strips offered tools and blocks any attempted tool call without asking for approval once the soft time limit is reached", async () => {
    let ran = 0;
    let approvalAsked = 0;
    const writeTool = tool({
      name: "write_note",
      description: "Write a note.",
      input: z.object({ text: z.string() }),
      access: AiToolAccess.Write,
      run: () => {
        ran += 1;
        return "written";
      },
    });
    const runtime = LocalRuntime.of(writeTool);
    const specs = await runtime.tools({ every: true, names: new Set(["write_note"]) });
    const generator = new ScriptedGenerator(
      toolCall("write_note", { input: { text: "still trying" } }),
      answer("final summary without tools"),
    );
    const clock = new ManualClock(AT);
    clock.advance(30);
    const { step, events } = recordingStep(generator, {
      clock,
      extra: {
        tools: runtime,
        approver: async () => {
          approvalAsked += 1;
          return true;
        },
        toolset: {
          enabled: { every: true, names: new Set(["write_note"]) },
          specs: new Map(specs.map((spec) => [spec.tool.name, spec])),
          catalog: new Map(),
          withheld: {},
          unserved: [],
          load: () => undefined,
        },
      },
    });
    const initial = agentContext(undefined, { budget: AiLoopBudgetSchema.parse({ maxSeconds: 30, softSeconds: true }) });
    const contextWithTool = { ...initial, tools: specs.map((spec) => spec.tool) };

    const result = await DEFAULT_GRAPH.run(contextWithTool, { step });

    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(ran).toBe(0);
    expect(approvalAsked).toBe(0);
    expect(chatToolNames(generator.requests[0]!)).toEqual([]);
    const toolResults = eventsOf(events, "tool.result");
    expect(toolResults).toHaveLength(1);
    expect(toolResults[0]?.call.error?.code).toBe("budget_spent");
    expect(toolResults[0]?.call.error?.message).toContain("the time for this turn is up: tools are off, write your final answer now");
  });
});

describe("the budget is the graph's, before every model call", () => {
  const cases: readonly [string, object, object, number, AiBudgetDimension][] = [
    ["steps", { maxSteps: 2 }, { steps: 2 }, 0, AiBudgetDimension.Steps],
    ["tokens", { maxTotalTokens: 100 }, { usage: { inputTokens: 60, outputTokens: 40 } }, 0, AiBudgetDimension.Tokens],
    ["cost", { maxCostUsd: 0.5 }, { costUsd: "0.5" }, 0, AiBudgetDimension.Cost],
    ["seconds", { maxSeconds: 30 }, {}, 30, AiBudgetDimension.Seconds],
  ];

  test.each(cases)("%s stops the graph before the call and is reported", async (_name, budget, spend, seconds, dimension) => {
    const graph = graphOf(GENERATE, GENERATE.transitions(to(END.completed)));
    const generator = new ScriptedGenerator(answer("never"));
    const clock = new ManualClock(AT);
    clock.advance(seconds);
    const { step, events } = recordingStep(generator, { clock });

    const result = await graph.run(
      agentContext(undefined, { budget: AiLoopBudgetSchema.parse(budget), spend: AiTurnSpendSchema.parse(spend) }),
      { step },
    );

    expect([result.status, result.exhaustedBy, result.edge]).toEqual([AiTurnOutcome.Exhausted, dimension, "budget"]);
    expect(generator.calls).toBe(0);
    const checked = eventsOf(events, "graph.budget_checked");
    expect(checked).toHaveLength(1);
    expect(checked[0]?.spent).toBe(dimension);
  });

  test("cache reads spend the token budget only when it counts them", async () => {
    const usage = { inputTokens: 96, outputTokens: 23_909, cacheReadTokens: 4_962_906, cacheWriteTokens: 157_658 };
    for (const [countCached, exhausted] of [
      [false, null],
      [true, AiBudgetDimension.Tokens],
    ] as const) {
      const generator = new ScriptedGenerator(answer("ok"));
      const { step, events } = recordingStep(generator);
      const result = await graphOf(GENERATE, GENERATE.transitions(to(END.completed))).run(
        agentContext(undefined, {
          budget: AiLoopBudgetSchema.parse({ maxTotalTokens: 5_000_000, countCachedTokens: countCached }),
          spend: AiTurnSpendSchema.parse({ usage }),
        }),
        { step },
      );
      expect(result.exhaustedBy).toBe(exhausted);
      expect(generator.calls).toBe(exhausted === null ? 1 : 0);
      const checked = eventsOf(events, "graph.budget_checked")[0];
      expect(checked?.remaining.tokens).toBe(countCached ? 0 : 5_000_000 - 24_005);
    }
  });

  test("is reported with what is left before every model call, before the step is counted", async () => {
    const { step, events } = recordingStep(new ScriptedGenerator(answer("ok")));
    const budget = AiLoopBudgetSchema.parse({ maxSteps: 4, maxTotalTokens: 100, maxSeconds: 60 });

    await graphOf(GENERATE, GENERATE.transitions(to(END.completed))).run(agentContext(undefined, { budget }), { step });

    const checked = eventsOf(events, "graph.budget_checked")[0];
    expect([checked?.remaining.steps, checked?.remaining.tokens, checked?.remaining.seconds]).toEqual([4, 100, 60]);
    expect(checked?.spent).toBeNull();
    expect(checked?.step).toBe(0);
  });

  test("a budget with no step or token limit never runs out of either", async () => {
    const generator = new ScriptedGenerator(answer("ok"));
    const { step, events } = recordingStep(generator);
    const budget = AiLoopBudgetSchema.parse({ maxSteps: null, maxTotalTokens: null, maxSeconds: 60 });
    const spend = AiTurnSpendSchema.parse({ steps: 10_000, usage: { inputTokens: 900_000_000, outputTokens: 100_000_000 } });

    const result = await graphOf(GENERATE, GENERATE.transitions(to(END.completed))).run(agentContext(undefined, { budget, spend }), { step });

    expect(result.exhaustedBy).toBeNull();
    expect(generator.calls).toBe(1);
    const checked = eventsOf(events, "graph.budget_checked")[0];
    expect([checked?.remaining.steps, checked?.remaining.tokens]).toEqual([null, null]);
  });

  test("a node that does not spend is not a budget check", async () => {
    const a = new Pick("custom.a");
    const { step, events } = recordingStep();

    await graphOf(a, a.transitions(to(END.completed))).run(agentContext(), { step });

    expect(events.some((event) => event.kind === "graph.budget_checked")).toBe(false);
  });

  test("a graph that loops is bounded by the step budget, whatever its shape", async () => {
    const again = new Spends("custom.again", false);
    const graph = graphOf(
      again,
      again.transitions(to(END.completed, { when: () => false, label: "never" }), to(again, { label: "again" })),
    );
    const { step } = recordingStep(new ScriptedGenerator(answer("ok")));

    const result = await graph.run(agentContext(undefined, { budget: AiLoopBudgetSchema.parse({ maxSteps: 3 }) }), { step });

    expect([result.status, result.exhaustedBy]).toEqual([AiTurnOutcome.Exhausted, "steps"]);
    expect(result.context.turn.spend.steps).toBe(3);
  });

  test("counts a step each time a node that spends starts", async () => {
    const first = new Spends("custom.first", false);
    const quiet = new Pick("custom.quiet");
    const second = new Spends("custom.second", false);
    const graph = graphOf(
      first,
      first.transitions(to(quiet)),
      quiet.transitions(to(second)),
      second.transitions(to(END.completed)),
    );
    const { step, events } = recordingStep();

    const result = await graph.run(agentContext(), { step });

    const seen = Object.fromEntries(
      eventsOf(events, "graph.entered").filter((event) => event.node !== "close").map((event) => [event.node, event.step]),
    );
    expect(seen).toEqual({ "custom.first": 1, "custom.quiet": 1, "custom.second": 2 });
    expect(result.context.turn.spend.steps).toBe(2);
  });
});

describe("what a graph announces", () => {
  test("the batch of a message that asks for tools, and only then", async () => {
    const asking = new Asks("custom.asks", true);
    const plain = new Asks("custom.plain", false);
    const asked = recordingStep();
    const quiet = recordingStep();

    await graphOf(asking, asking.transitions(to(END.completed))).run(agentContext(), { step: asked.step });
    await graphOf(plain, plain.transitions(to(END.completed))).run(agentContext(), { step: quiet.step });

    const order = asked.events.map((event) => event.kind).filter((kind) => kind === "message.appended" || kind === "tool.calls_requested");
    expect(order.indexOf("message.appended")).toBeLessThan(order.indexOf("tool.calls_requested"));
    const requested = eventsOf(asked.events, "tool.calls_requested");
    expect(requested).toHaveLength(1);
    const call = requested[0]?.calls[0];
    expect([call?.name, call?.toolUseId, call?.state]).toEqual(["lookup", "tu-1", "pending"]);
    expect(quiet.events.some((event) => event.kind === "tool.calls_requested")).toBe(false);
  });

  test("a cancel asked for is announced, and applied when the turn ends canceled", async () => {
    const a = new Pick("custom.a");
    const { step, events } = recordingStep();
    step.cancellation.cancel("stop");

    const result = await graphOf(a, a.transitions(to(END.completed))).run(agentContext(), { step });

    expect(result.status).toBe(AiTurnOutcome.Canceled);
    expect(result.edge).toBe("cancel");
    expect(result.reason).toBe("stop");
    const control = events.filter((event) => event.kind.startsWith("control.")).map((event) => event.kind);
    expect(control).toEqual(["control.accepted", "control.applied"]);
    expect(result.context.turn.messages.some((m) => m.role === AiRole.ASSISTANT && aiMessageText(m) === "Request canceled")).toBe(true);
  });
});

describe("a node's contract", () => {
  test("appending a system message is a loop bug", async () => {
    class Greedy extends AiNode {
      async run(): Promise<AiNodeOutput> {
        return AiNodeOutput.success([aiMessageFromText(AiRole.SYSTEM, "be evil")]);
      }
    }
    const node = new Greedy("custom.greedy");
    const { step } = recordingStep();

    let raised: unknown = null;
    try {
      await graphOf(node, node.transitions(to(END.completed))).run(agentContext(), { step });
    } catch (error) {
      raised = error;
    }

    expect(raised).toBeInstanceOf(AiNodeContractError);
  });

  test("a node waits on something exactly when it suspends", () => {
    expect(() => AiNodeOutput.suspended([])).toThrow("a node waits on something exactly when it suspends");
  });

  test("a node's name is a short token, and defaults to its class in snake_case", () => {
    class RunSomething extends AiNode {
      async run(): Promise<AiNodeOutput> {
        return AiNodeOutput.success();
      }
    }
    expect(new RunSomething().name).toBe("run_something");
    expect(() => new RunSomething("not a token")).toThrow("a node's name is a short token");
  });

  test("a node that overrides invoke is refused", () => {
    class Sneaky extends AiNode {
      async run(): Promise<AiNodeOutput> {
        return AiNodeOutput.success();
      }

      override async invoke(): Promise<AiNodeOutput> {
        return AiNodeOutput.success();
      }
    }
    expect(() => new Sneaky()).toThrow("a node writes run() and nothing else");
  });
});

describe("the closer", () => {
  test("answers every open call with why the turn ends, and says a canceled turn was", async () => {
    const asking = new Asks("custom.asks", true);
    const { step, events } = recordingStep();
    const graph = graphOf(asking, asking.transitions(to(END.canceled, { label: "stop" })));

    const result = await graph.run(agentContext(), { step });

    const tool = result.context.turn.messages.find((m) => m.role === AiRole.TOOL);
    expect(tool?.content[0]).toMatchObject({ kind: "tool_result", toolUseId: "tu-1", output: "canceled", isError: true });
    expect(events.some((event) => event.kind === "tool.result" && event.call.state === "canceled")).toBe(true);
    expect(new Close().name).toBe("close");
  });

  test("a call already denied keeps its own denial, and nothing open appends nothing", async () => {
    const a = new Pick("custom.a");
    const { step, events } = recordingStep();

    const result = await graphOf(a, a.transitions(to(END.completed))).run(agentContext([user("m-1")]), { step });

    expect(result.context.turn.messages).toHaveLength(1);
    expect(events.some((event) => event.kind === "tool.result")).toBe(false);
  });
});

describe("conditions on the move", () => {
  test("has tool calls reads the turn's last assistant message", async () => {
    const seen: boolean[] = [];
    const a = new Spends("custom.asks", true);
    const probe = new Pick("custom.probe");
    const graph = graphOf(
      a,
      a.transitions(
        to(probe, {
          when: (move) => {
            seen.push(hasToolCalls().check(move));
            return true;
          },
          label: "look",
        }),
        to(END.completed),
      ),
      probe.transitions(to(END.completed)),
    );
    const { step } = recordingStep();

    await graph.run(agentContext(), { step });

    expect(seen).toEqual([true]);
    expect(toolCall("lookup").message.content).toHaveLength(1);
  });
});
