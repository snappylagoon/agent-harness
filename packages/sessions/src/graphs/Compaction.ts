import { KEEP_RECENT_BATCHES, KEEP_RECENT_TURNS, OVER_RATIO } from "@agent-harness/agent/default/Defaults";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { Afterwards, Alongside, CatalogCheck, Compact, FactExtraction, GENERATE, MemoryRecall, TurnSummary } from "@agent-harness/agent/default/nodes/index";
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

function catalogNode(config: SessionConfig): CatalogCheck | null {
  return operationSettings(config.operations, OPERATIONS["catalogue.select"].id).enabled ? new CatalogCheck() : null;
}

function recallNode(config: SessionConfig): MemoryRecall | null {
  const policy = memoryRecall(config);
  return policy.enabled ? new MemoryRecall({ judge: policy.judge, maxItems: policy.maxItems, maxTokens: policy.maxTokens }) : null;
}

/** The node name of the catalogue check and the recall run together. */
export const BEFORE_THE_MODEL = "before_the_model";

/**
 * The nodes that run before the first model call of a turn, prepended where the entry was.
 *
 *   catalogue.select | memory.recall | the graph gets
 *   on               | on            | one Alongside (join) of the catalogue check and the recall
 *   on               | off           | the catalogue check
 *   off              | on            | the recall
 *   off              | off           | nothing
 *
 * The two nodes are independent (the recall reads the host's candidates, the check reads the user message and the
 * toolset), so they run at the same time. Their records land in the order the nodes ran one after the other:
 * the catalogue check first, then the recall.
 */
export function beforeTheModel(graph: AiGraph, config: SessionConfig): AiGraph {
  const catalogue = catalogNode(config);
  const recall = recallNode(config);
  if (catalogue !== null && recall !== null) {
    return graph.prepend(new Alongside([catalogue, recall], { name: BEFORE_THE_MODEL, join: true }));
  }
  const only = catalogue ?? recall;
  return only === null ? graph : graph.prepend(only);
}

export function recalling(graph: AiGraph, config: SessionConfig): AiGraph {
  const node = recallNode(config);
  return node === null ? graph : graph.prepend(node);
}

export function operationGraph(config: SessionConfig): AiGraph | null {
  const facts = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  const turnSummary = operationSettings(config.operations, OPERATIONS["summaries.turn"].id);
  const factsInTurn = facts.enabled && memoryTimingOf(facts.options) === MEMORY_TIMING.InTurn;
  const turnSummaryInTurn = turnSummary.enabled && memoryTimingOf(turnSummary.options) === MEMORY_TIMING.InTurn;
  const recalls = memoryRecall(config).enabled;
  if (!factsInTurn && !recalls && !turnSummaryInTurn) {
    return compactedGraph(config);
  }
  const graph = afterTheAnswer(defaultGraph(), { facts: factsInTurn, kinds: facts.options.kinds, turnSummary: turnSummaryInTurn });
  return recalling(compacted(graph, config), config).named("agent-kit.operation");
}
