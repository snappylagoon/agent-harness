import { describe, expect, test } from "bun:test";

import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { AiEdgeKind, AiGraph } from "@agent-harness/agent/engine/Graph";
import { END } from "@agent-harness/agent/engine/Route";
import { to } from "@agent-harness/agent/engine/Transition";
import { AiGraphRouting } from "@agent-harness/agent/records/Routing";
import { Pick, agentContext, eventsOf, recordingStep } from "./EngineSupport";

// One graph with every kind of way out: a plain rule, a rule that is also an offer, an offer, and the default. Pinned before
// and after the edge kinds became a union: the ids, the order and what `describe()` says of each are the contract.
const A = new Pick("custom.a");
const B = new Pick("custom.b");
const graph = new AiGraph("custom.edges", {
  entry: A,
  closer: CLOSE,
  nodes: [
    A.transitions(
      to(B, { when: () => false, label: "ruled" }),
      to(B, { when: () => true, label: "both", offer: "go to b", rule: true }),
      to(END.completed, { label: "only_offered", offer: "finish", when: () => false }),
      to(END.completed, { label: "fallback" }),
    ),
    B.transitions(to(END.completed)),
  ],
});

describe("the ways out of a node, by kind", () => {
  test("a node with offers lists: engine endings, rule, offer-rule, offer, the assist edge before the default, the default", () => {
    expect(graph.edgesFrom("custom.a").map((edge) => [edge.id, edge.label])).toEqual([
      ["cancel", "cancel"],
      ["custom.a.canceled", "canceled"],
      ["custom.a.failed", "failed"],
      ["custom.a.ruled", "ruled"],
      ["custom.a.both", "both"],
      ["custom.a.only_offered", "only_offered"],
      ["custom.a.assist", "assist"],
      ["custom.a.fallback", "fallback"],
    ]);
  });

  test("the exits of assistant_routing are named for the node being routed", () => {
    expect(graph.edgesFrom("assistant_routing").map((edge) => edge.id)).toEqual([
      "cancel",
      "assistant_routing.canceled",
      "assistant_routing.failed",
      "assistant_routing.custom.a.both",
      "assistant_routing.custom.a.only_offered",
      "assistant_routing.custom.a.default",
    ]);
  });

  test("describe() names each kind", () => {
    const text = graph.describe();
    expect(text).toContain("ruled");
    expect(text).toContain("both: ");
    expect(text).toContain("a rule, and an offer");
    expect(text).toContain("only_offered: an offer");
    expect(text).toContain("assist: under assistant routing");
    expect(text).toContain("after custom.a: both");
    expect(text).toContain("fallback: otherwise");
  });

  test("under rules, an offer that is no rule is never taken, a rule that is also an offer is, and the default is last", async () => {
    const { step, events } = recordingStep();
    const result = await graph.run(agentContext(), { step: { ...step, routing: AiGraphRouting.Rules } });
    expect(result.status).toBe("completed");
    const taken = eventsOf(events, "graph.routed").map((event) => [event.edge, event.by]);
    expect(taken[0]).toEqual(["custom.a.both", "rule"]);
  });
});

describe("every edge is exactly one kind", () => {
  test("the kind of each way out of a node with offers", () => {
    expect(graph.edgesFrom("custom.a").map((edge) => [edge.label, edge.kind])).toEqual([
      ["cancel", AiEdgeKind.Rule],
      ["canceled", AiEdgeKind.Outcome],
      ["failed", AiEdgeKind.Outcome],
      ["ruled", AiEdgeKind.Rule],
      ["both", AiEdgeKind.OfferRule],
      ["only_offered", AiEdgeKind.Offer],
      ["assist", AiEdgeKind.Assist],
      ["fallback", AiEdgeKind.Default],
    ]);
    expect(graph.edgesFrom("assistant_routing").map((edge) => edge.kind)).toEqual([
      AiEdgeKind.Rule,
      AiEdgeKind.Outcome,
      AiEdgeKind.Outcome,
      AiEdgeKind.AssistExit,
      AiEdgeKind.AssistExit,
      AiEdgeKind.AssistExit,
    ]);
  });

  test("the last transition, taken when nothing above it is, is chosen as the default", async () => {
    const { step, events } = recordingStep();
    const plain = new AiGraph("custom.plain", { entry: B, closer: CLOSE, nodes: [B.transitions(to(END.completed))] });
    await plain.run(agentContext(), { step });
    expect(eventsOf(events, "graph.routed").map((event) => event.by)).toEqual(["default"]);
  });
});
