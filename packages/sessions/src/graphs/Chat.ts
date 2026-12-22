import { conversationGraph } from "@agent-harness/agent/default/graphs/index";
import type { ConversationGraphOptions } from "@agent-harness/agent/default/graphs/index";
import { type AiGraph, operationSettings } from "@agent-harness/agent";
import { KEEP_RECENT_BATCHES, KEEP_RECENT_TURNS } from "@agent-harness/agent/default/Defaults";
import { MEMORY_TIMING, memoryTimingOf, OPERATIONS } from "@agent-harness/core";
import type { SessionConfig } from "../records/Settings";
import { checkingCatalog, compacted, recalling, compactionOf, summarisesHistory } from "./Compaction";

export function chatGraph(config: SessionConfig): AiGraph {
  const summarize = summarisesHistory(config);
  const summary = compactionOf(config).options;
  const title = operationSettings(config.operations, OPERATIONS["title.generate"].id);
  const facts = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  const turnSummary = operationSettings(config.operations, OPERATIONS["summaries.turn"].id);
  const options: ConversationGraphOptions = {
    summarizeOver: summarize ? summary.summarize_over_tokens : null,
    summarizeOverRatio: summarize ? summary.over_ratio : null,
    keepRecentTurns: Math.max(1, summary.keep_recent_turns ?? KEEP_RECENT_TURNS),
    keepRecentBatches: summary.keep_recent_batches || KEEP_RECENT_BATCHES,
    title: title.enabled,
    // Managed turns gate title generation on the saved title, not a graph message.
    titleOnce: false,
    titleGuidance: title.options.guidance ?? null,
    // after_turn: the host runs the extraction once the turn is final, so the graph has no FactExtraction node.
    facts: facts.enabled && memoryTimingOf(facts.options) === MEMORY_TIMING.InTurn,
    kinds: facts.options.kinds ?? null,
    turnSummary: turnSummary.enabled,
  };
  const graph = conversationGraph(options);
  const recalled = recalling(summarize ? graph : compacted(graph, config), config);
  return checkingCatalog(recalled, config);
}
