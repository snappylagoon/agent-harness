import { KEEP_RECENT_BATCHES, KEEP_RECENT_TURNS, OVER_RATIO } from "@agent-harness/agent/default/Defaults";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { Afterwards, CatalogCheck, Compact, FactExtraction, GENERATE, MemoryRecall, TurnSummary } from "@agent-harness/agent/default/nodes/index";
import { isFinalAnswer } from "@agent-harness/agent/default/Rules";
import { operationSettings, type AiGraph, END, to } from "@agent-harness/agent";
import { APPLY_CHECKPOINTS, MEMORY_TIMING, memoryTimingOf, OPERATIONS } from "@agent-harness/core";
import { HistoryStrategy } from "../records/Settings";
import type { SessionConfig } from "../records/Settings";
import { memoryRecall } from "../SettingsLadder";


export function summariesOf(config: SessionConfig) {
  return operationSettings(config.operations, OPERATIONS["summaries.session"].id);
}

export function compactionOf(config: SessionConfig) {
  return operationSettings(config.operations, OPERATIONS["compaction.context"].id);
}

export function summarisesHistory(config: SessionConfig): boolean {
  return summariesOf(config).enabled && compactionOf(config).options.strategy === HistoryStrategy.Summarize;
}

export function compactionNode(config: SessionConfig): Compact | null {
  const summary = summariesOf(config);
  if (!summary.enabled) {
    return null;
  }
  const options = compactionOf(config).options;
  return new Compact({
    over: options.summarize_over_tokens ?? null,
    overRatio: options.over_ratio ?? OVER_RATIO,
    keepRecentTurns: Math.max(1, options.keep_recent_turns ?? KEEP_RECENT_TURNS),
    keepRecentBatches: options.keep_recent_batches || KEEP_RECENT_BATCHES,
    pruneToolOutputs: options.prune_tool_outputs ?? false,
    applyCheckpoints: options.apply_checkpoints ?? APPLY_CHECKPOINTS.OnThreshold,
    name: "compaction",
  });
}

export function compacted(graph: AiGraph, config: SessionConfig): AiGraph {
  const node = compactionNode(config);
  return node === null ? graph : graph.before(GENERATE, node);
}

export function compactedGraph(config: SessionConfig): AiGraph | null {
  if (compactionNode(config) === null) {
    return null;
  }
  return compacted(defaultGraph(), config).named("agent-kit.compacted");
}

export function afterTheAnswer(
  graph: AiGraph,
  what: { readonly facts: boolean; readonly kinds?: Iterable<string> | null; readonly turnSummary: boolean },
): AiGraph {
  const nodes = [
    ...(what.facts ? [new FactExtraction({ kinds: what.kinds ?? null })] : []),
    ...(what.turnSummary ? [new TurnSummary()] : []),
  ];
  if (nodes.length === 0) {
    return graph;
  }
  const afterwards = new Afterwards(nodes);
  return graph.replace(GENERATE, "final answer", to(afterwards, { when: isFinalAnswer(), label: "final answer" }), {
    nodes: [afterwards.transitions(to(END.completed))],
  });
}

export function checkingCatalog(graph: AiGraph, config: SessionConfig): AiGraph {
  return operationSettings(config.operations, OPERATIONS["catalogue.select"].id).enabled ? graph.prepend(new CatalogCheck()) : graph;
}

export function recalling(graph: AiGraph, config: SessionConfig): AiGraph {
  const policy = memoryRecall(config);
  if (!policy.enabled) {
    return graph;
  }
  const node = new MemoryRecall({ judge: policy.judge, maxItems: policy.maxItems, maxTokens: policy.maxTokens });
  return graph.prepend(node);
}

export function operationGraph(config: SessionConfig): AiGraph | null {
  const facts = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  const summarises = operationSettings(config.operations, OPERATIONS["summaries.turn"].id).enabled;
  const recalls = memoryRecall(config).enabled;
  if (!facts.enabled && !recalls && !summarises) {
    return compactedGraph(config);
  }
  const graph = afterTheAnswer(defaultGraph(), { facts: facts.enabled && memoryTimingOf(facts.options) === MEMORY_TIMING.InTurn, kinds: facts.options.kinds, turnSummary: summarises });
  return recalling(compacted(graph, config), config).named("agent-kit.operation");
}
