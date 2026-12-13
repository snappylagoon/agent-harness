import { KEEP_RECENT_BATCHES, KEEP_RECENT_TURNS, OVER_RATIO } from "@agent-harness/agent/default/Defaults";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { Afterwards, CatalogCheck, FactExtraction, GENERATE, MemoryRecall, Summarize, TurnSummary } from "@agent-harness/agent/default/nodes/index";
import { isFinalAnswer } from "@agent-harness/agent/default/Rules";
import { operationSettings, type AiGraph, END, to } from "@agent-harness/agent";
import { OPERATIONS } from "@agent-harness/core";
import { HistoryStrategy } from "../records/Settings";
import type { SessionConfig } from "../records/Settings";
import { memoryRecall } from "../SettingsLadder";

/**
 * Compaction inside a turn, for every session graph: `operations.summaries` switched on (`.local/coding-runtime-plan.md` H4).
 *
 *     compactedGraph(config)    // the default loop with a `Summarize` before each model call; none while it is off
 *     operationGraph(config)    // and, as `operations.memory` says, facts recalled first and kept once it answered
 *
 * Past `over_ratio` of the called model's window (its card, less the call's output reserve), the earlier turns, else the
 * middle of the turn in flight's tool loop, are summarised in what the model is sent; the last `keep_recent_turns` turns and
 * `keep_recent_batches` tool batches stay as they are. The transcript is never rewritten (`Summarize`).
 */

/** The `summaries.session` settings of `config`: whether it runs, and the options (the table's values under what the layers say). */
export function summariesOf(config: SessionConfig) {
  return operationSettings(config.operations, OPERATIONS["summaries.session"].id);
}

/** Whether earlier turns are replaced by a summary: `summaries.session` is on with the `summarize` strategy. */
export function summarisesHistory(config: SessionConfig): boolean {
  const summary = summariesOf(config);
  return summary.enabled && summary.options.strategy === HistoryStrategy.Summarize;
}

/** The node `config` asks for, or null while `summaries.session` is not switched on. */
export function compactionNode(config: SessionConfig): Summarize | null {
  const summary = summariesOf(config);
  if (!summary.enabled) {
    return null;
  }
  const options = summary.options;
  return new Summarize({
    overRatio: options.over_ratio ?? OVER_RATIO,
    keepRecentTurns: Math.max(1, options.keep_recent_turns ?? KEEP_RECENT_TURNS),
    keepRecentBatches: options.keep_recent_batches || KEEP_RECENT_BATCHES,
    name: "compaction",
  });
}

/** `graph` with the compaction node before every arrival at `generate`, when it is on. */
export function compacted(graph: AiGraph, config: SessionConfig): AiGraph {
  const node = compactionNode(config);
  return node === null ? graph : graph.before(GENERATE, node);
}

/**
 * The default loop, compacted: the graph of an `evaluation` session; null (the default loop) while compaction is off.
 */
export function compactedGraph(config: SessionConfig): AiGraph | null {
  if (compactionNode(config) === null) {
    return null;
  }
  return compacted(defaultGraph(), config).named("agent-kit.compacted");
}

/**
 * `graph` with what is done once the answer is final: the facts to keep and, when switched on, the turn's summary, run
 * together. Nothing is added when neither is asked for.
 */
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

/** `graph` with the `CatalogCheck` of the lazy catalog first, unless `catalogue.select` is switched off (the check makes no call while nothing is unloaded). */
export function checkingCatalog(graph: AiGraph, config: SessionConfig): AiGraph {
  return operationSettings(config.operations, OPERATIONS["catalogue.select"].id).enabled ? graph.prepend(new CatalogCheck()) : graph;
}

/**
 * `graph` with a `MemoryRecall` first, while `memory.recall` switches recall on: the judge and
 * the budget are the settings'; the candidates come with the turn.
 */
export function recalling(graph: AiGraph, config: SessionConfig): AiGraph {
  const policy = memoryRecall(config);
  if (!policy.enabled) {
    return graph;
  }
  const node = new MemoryRecall({ judge: policy.judge, maxItems: policy.maxItems, maxTokens: policy.maxTokens });
  return graph.prepend(node);
}

/**
 * An `operation` session's loop: the default loop, compacted while `summaries.session` is on, with the facts of the
 * memory `kinds` kept once the answer is final while `memory.extract` is on, and recalled before the first model call
 * while recall is on. null (the default loop) while all three are off.
 */
export function operationGraph(config: SessionConfig): AiGraph | null {
  const facts = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  const summarises = operationSettings(config.operations, OPERATIONS["summaries.turn"].id).enabled;
  const recalls = memoryRecall(config).enabled;
  if (!facts.enabled && !recalls && !summarises) {
    return compactedGraph(config);
  }
  const graph = afterTheAnswer(defaultGraph(), { facts: facts.enabled, kinds: facts.options.kinds, turnSummary: summarises });
  return recalling(compacted(graph, config), config).named("agent-kit.operation");
}
