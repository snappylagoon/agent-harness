import { conversationGraph } from "@agent-harness/agent/default/graphs/index";
import type { ConversationGraphOptions } from "@agent-harness/agent/default/graphs/index";
import { type AiGraph, operationSettings } from "@agent-harness/agent";
import { KEEP_RECENT_TURNS } from "@agent-harness/agent/default/Defaults";
import { OPERATIONS } from "@agent-harness/core";
import type { SessionConfig } from "../records/Settings";
import { checkingCatalog, compacted, recalling, summariesOf, summarisesHistory } from "./Compaction";

/**
 * The `chat` session graph's loop: the conversation graph, built from the settings of a session.
 *
 * The loop with the operation nodes around it, as far as the settings switch them on: earlier turns are summarised only
 * under the `summarize` strategy of `operations.summaries` (past `summarize_over_tokens`, the graph's own default when it
 * names none), the title and the facts only when their aspects are on (the title fitted to its `guidance`), and the facts of
 * the kinds `memory` names (the operation's own four when it names none). With `summaries` on and no `summarize` strategy,
 * a turn is compacted by the model's window instead; the `summarize` strategy already cuts inside a long turn, so it is not
 * doubled. While recall is on (`memory.recall`), `MemoryRecall` runs first; before it, unless `catalogue` is off, the
 * `CatalogCheck` of the lazy catalog.
 */
export function chatGraph(config: SessionConfig): AiGraph {
  const summarize = summarisesHistory(config);
  const summary = summariesOf(config).options;
  const title = operationSettings(config.operations, OPERATIONS["title.generate"].id);
  const facts = operationSettings(config.operations, OPERATIONS["memory.extract"].id);
  const turnSummary = operationSettings(config.operations, OPERATIONS["summaries.turn"].id);
  // off, unless the strategy asks for it
  const options: ConversationGraphOptions = {
    summarizeOver: summarize ? (summary.summarize_over_tokens || undefined) : null,
    keepRecentTurns: summary.keep_recent_turns ?? KEEP_RECENT_TURNS,
    title: title.enabled,
    titleGuidance: title.options.guidance ?? null,
    facts: facts.enabled,
    kinds: facts.options.kinds ?? null,
    turnSummary: turnSummary.enabled,
  };
  const graph = conversationGraph(options);
  const recalled = recalling(summarize ? graph : compacted(graph, config), config);
  // the check of the lazy catalog runs once per turn, first; with nothing unloaded it makes no call
  return checkingCatalog(recalled, config);
}
