import type { MethodParams, MethodResult } from "@agent-harness/client-sdk";
import { HISTORY_SOURCE_LIST, HistoryHitKind, SEARCH_MODES, SearchMode } from "../../lib/Wire";
import type { HistorySourceName, SearchModeName } from "../../lib/Wire";

// The pure part of the search screen: the five modes, how a form becomes the params of `history.search` and `memory.search`, and what a
// hit cites. Mode names are the protocol's (`SearchMode`).

export const MODES = SEARCH_MODES;
export type Mode = SearchModeName;

export const MODE_HELP: Readonly<Record<Mode, string>> = {
  hybrid: "Meaning and words together (needs an embedding model; otherwise words only)",
  semantic: "Meaning only (needs an embedding model)",
  keyword: "Every word, as written",
  grep: "A case-insensitive regular expression",
  glob: "A path pattern, such as sessions/*/files/*/0",
};

export const HISTORY_SOURCES = HISTORY_SOURCE_LIST;
export type HistorySource = HistorySourceName;

export const SOURCE_LABEL: Readonly<Record<HistorySource, string>> = { turn_edges: "Messages", turn_summaries: "Turn summaries", file_units: "Files" };

/** What the one text box means in a mode. */
export const fieldOf = (mode: Mode): "text" | "pattern" | "glob" => (mode === SearchMode.grep ? "pattern" : mode === SearchMode.glob ? "glob" : "text");

export const FIELD_LABEL = { text: "Query", pattern: "Pattern", glob: "Glob" } as const;

export type SearchForm = { readonly mode: Mode; readonly text: string; readonly sources: readonly HistorySource[]; readonly limit: number };

export type HistoryParams = MethodParams<"history.search">;
export type MemoryParams = MethodParams<"memory.search">;

/** The text box goes in the one field the mode reads; all three sources are the host default, so they are sent only when narrowed. */
export function historyParams(form: SearchForm): HistoryParams {
  const field = fieldOf(form.mode);
  const text = form.text.trim();
  return {
    mode: form.mode,
    ...(field === "text" ? { query: text } : field === "pattern" ? { pattern: text } : { glob: text }),
    ...(form.sources.length === 0 || form.sources.length === HISTORY_SOURCES.length ? {} : { sources: [...form.sources] }),
    limit: form.limit,
  };
}

export function memoryParams(form: SearchForm): MemoryParams {
  const field = fieldOf(form.mode);
  const text = form.text.trim();
  return { mode: form.mode, ...(field === "text" ? { text } : field === "pattern" ? { pattern: text } : { glob: text }), limit: form.limit };
}

export const canSearch = (form: SearchForm): boolean => form.text.trim() !== "";

export type HistoryHit = MethodResult<"history.search">["hits"][number];

export type HitTarget =
  | { readonly kind: "turn"; readonly sessionId: string; readonly turnId: string; readonly label: string }
  | { readonly kind: "file"; readonly fileId: string; readonly unitIndex: number | null; readonly fileName: string | null; readonly unitLabel: string | null; readonly label: string };

/** What a history hit cites: a turn (with its position and which edge) or a file at a page, slide or sheet. */
export function hitTarget(hit: HistoryHit): HitTarget {
  if (hit.kind === HistoryHitKind.fileUnit && hit.fileId !== null) {
    const label = [hit.fileName ?? "file", hit.unitLabel].filter((part): part is string => part !== null).join(", ");
    return { kind: "file", fileId: hit.fileId, unitIndex: hit.unitIndex, fileName: hit.fileName, unitLabel: hit.unitLabel, label };
  }
  const where = hit.position === null ? "turn" : `turn ${hit.position}`;
  const part = hit.kind === HistoryHitKind.turnSummary ? "summary" : hit.edge === "last" ? "last message" : "first message";
  return { kind: "turn", sessionId: hit.sessionId, turnId: hit.turnId ?? "", label: `${where}, ${part}` };
}

export const percent = (relevance: number | null): string => (relevance === null ? "-" : `${Math.round(relevance * 100)}%`);
