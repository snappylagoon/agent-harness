import { HISTORY_STRATEGY } from "@agent-harness/core";


type Dict = Record<string, unknown>;

const isDict = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);

function pick(from: Dict, ...keys: readonly string[]): unknown {
  for (const key of keys) {
    if (from[key] !== undefined && from[key] !== null) {
      return from[key];
    }
  }
  return undefined;
}

function put(into: Dict, key: string, value: unknown): void {
  if (value !== undefined && value !== null) {
    into[key] = value;
  }
}

function child(into: Dict, key: string): Dict {
  const existing = into[key];
  if (isDict(existing)) {
    return existing;
  }
  const made: Dict = {};
  into[key] = made;
  return made;
}

function pruned(value: Dict): Dict {
  const out: Dict = {};
  for (const [key, inner] of Object.entries(value)) {
    if (isDict(inner)) {
      const cleaned = pruned(inner);
      if (Object.keys(cleaned).length > 0) {
        out[key] = cleaned;
      }
    } else {
      out[key] = inner;
    }
  }
  return out;
}

function laid(base: Dict, over: Dict): Dict {
  const out: Dict = { ...base };
  for (const [key, value] of Object.entries(over)) {
    const below = out[key];
    out[key] = isDict(below) && isDict(value) ? laid(below, value) : value;
  }
  return out;
}

function operationsOf(graph: Dict): Dict {
  const operations: Dict = {};

  const title = graph["title"];
  if (isDict(title)) {
    const group = child(operations, "title");
    put(group, "enabled", title["enabled"]);
    put(child(group, "options"), "guidance", title["guidance"]);
  }

  const history = graph["history"];
  const compaction = graph["compaction"];
  if (isDict(history) || isDict(compaction)) {
    const group = child(operations, "summaries");
    const options = child(child(operations, "compaction"), "options");
    if (isDict(history)) {
      put(options, "strategy", history["strategy"]);
      put(options, "window_tokens", pick(history, "windowTokens", "window_tokens"));
      put(options, "summarize_over_tokens", pick(history, "summarizeOverTokens", "summarize_over_tokens"));
      put(options, "keep_recent_turns", pick(history, "keepRecentTurns", "keep_recent_turns"));
      if (history["strategy"] === HISTORY_STRATEGY.Summarize) {
        group["enabled"] = true;
      }
    }
    if (isDict(compaction)) {
      put(group, "enabled", compaction["enabled"]);
      put(options, "over_ratio", pick(compaction, "overRatio", "over_ratio"));
      put(options, "keep_recent_batches", pick(compaction, "keepRecentBatches", "keep_recent_batches"));
      put(options, "keep_recent_turns", pick(compaction, "keepRecentTurns", "keep_recent_turns"));
    }
  }

  const turnSummary = graph["turnSummary"] ?? graph["turn_summary"];
  if (isDict(turnSummary)) {
    put(child(child(child(operations, "summaries"), "operations"), "turn"), "enabled", turnSummary["enabled"]);
  }

  const catalogCheck = pick(graph, "catalogCheck", "catalog_check");
  if (typeof catalogCheck === "string") {
    child(operations, "catalogue")["enabled"] = catalogCheck !== "off";
  }

  const memory = graph["memory"];
  if (isDict(memory)) {
    const group = child(operations, "memory");
    put(group, "enabled", memory["enabled"]);
    const options = child(group, "options");
    put(options, "kinds", memory["kinds"]);
    put(options, "max_items", pick(memory, "maxItems", "max_items"));
    put(options, "visibility", memory["visibility"]);
    const labels = memory["labels"];
    if (isDict(labels)) {
      put(child(options, "labels"), "mode", labels["mode"]);
    }
    const injected = memory["inject"] === true;
    const recall = isDict(memory["recall"]) ? memory["recall"] : {};
    const recalling = child(child(group, "operations"), "recall");
    put(recalling, "enabled", recall["enabled"] ?? (injected ? true : undefined));
    const recallOptions = child(recalling, "options");
    put(recallOptions, "sources", recall["sources"] ?? (injected ? "session" : undefined));
    put(recallOptions, "candidates", recall["candidates"]);
    put(recallOptions, "min_relevance", pick(recall, "minRelevance", "min_relevance"));
    put(recallOptions, "max_items", pick(recall, "maxItems", "max_items"));
    put(recallOptions, "max_tokens", pick(recall, "maxTokens", "max_tokens"));
    put(recallOptions, "judge", recall["judge"]);
    const resolve = memory["resolve"];
    if (isDict(resolve)) {
      const resolving = child(child(group, "operations"), "resolve");
      put(resolving, "enabled", resolve["enabled"]);
      const resolveOptions = child(resolving, "options");
      put(resolveOptions, "same_above", pick(resolve, "sameAbove", "same_above"));
      put(resolveOptions, "ask_above", pick(resolve, "askAbove", "ask_above"));
      put(resolveOptions, "candidates", resolve["candidates"]);
    }
  }

  return pruned(operations);
}

export function upgradeLegacySessionConfig(raw: unknown): unknown {
  if (!isDict(raw)) {
    return raw;
  }
  const graph = raw["graph"];
  if (!isDict(graph) || Object.keys(graph).length === 0) {
    return raw;
  }
  const { graph: _legacy, ...rest } = raw;
  const mapped = operationsOf(graph);
  const existing = isDict(rest["operations"]) ? rest["operations"] : {};
  const operations = laid(mapped, existing);
  return Object.keys(operations).length === 0 ? rest : { ...rest, operations };
}
