import { conversationGraph } from "@agent-harness/agent/default/graphs/index";
import { type AiGraph, FirstTitle, operationSettings } from "@agent-harness/agent";
import { MEMORY_TIMING, memoryTimingOf, OPERATIONS } from "@agent-harness/core";
import type { SessionConfig } from "../records/Settings";
import { beforeTheModel } from "./Compaction";

export function chatGraph(config: SessionConfig): AiGraph {
  const title = operationSettings(config.operations, OPERATIONS["title.generate"].id);
  const facts = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  const base = conversationGraph({
    // The model title runs as a parallel session job (`SessionTitleJob`) so `AiGraph.end` never waits for it;
    // `FirstTitle` stays in the graph for the instant 0 ms first-sentence fallback.
    title: false,
    titleOnce: false,
    titleGuidance: title.options.guidance ?? null,
    // after_turn: the host runs extraction once the turn is final, so the graph has no post-answer nodes.
    facts: facts.enabled && memoryTimingOf(facts.options) === MEMORY_TIMING.InTurn,
    kinds: facts.options.kinds ?? null,
  });
  return beforeTheModel(title.enabled ? base.prepend(new FirstTitle()) : base, config);
}
