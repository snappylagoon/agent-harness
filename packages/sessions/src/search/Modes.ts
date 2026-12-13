/**
 * The five ways to search, for memory and for session history.
 *
 * - `hybrid`: the word channel and the semantic channel, fused. Needs an embedding model.
 * - `semantic`: the semantic channel only. Needs an embedding model.
 * - `keyword`: the word channel only: the query's distinctive terms.
 * - `grep`: a regular expression (`pattern`) over the text.
 * - `glob`: a glob over the virtual path of each candidate (`Glob.ts`).
 *
 * With no embedding model only `keyword`, `grep` and `glob` exist, and asking for another is an explicit refusal naming the
 * ones that do: a mode is never swapped for another silently.
 */

import { SessionRefused } from "../Errors";
import { SearchMode } from "@agent-harness/core/SearchMode";

export { SearchMode };

const ALL_MODES: readonly SearchMode[] = [
  SearchMode.Hybrid,
  SearchMode.Semantic,
  SearchMode.Keyword,
  SearchMode.Grep,
  SearchMode.Glob,
];
const WORD_MODES: readonly SearchMode[] = [SearchMode.Keyword, SearchMode.Grep, SearchMode.Glob];

/** The modes a host offers: all five with an embedding model, `keyword`, `grep` and `glob` with none. */
export function searchModesOf(embedding: object | null | undefined): readonly SearchMode[] {
  return embedding === null || embedding === undefined ? WORD_MODES : ALL_MODES;
}

/** The mode a search runs when none is asked: `hybrid` with an embedding model, `keyword` without. */
export function defaultSearchMode(embedding: object | null | undefined): SearchMode {
  return embedding === null || embedding === undefined ? SearchMode.Keyword : SearchMode.Hybrid;
}

/**
 * `mode` as a `SearchMode` the host allows (the default one when none is given), or `SessionRefused`: `invalid_input` for a
 * word that is no mode, `mode_unavailable` for a mode the host does not offer. Both name the allowed modes in `detail.allowed`.
 */
export function checkedSearchMode(mode: string | null | undefined, embedding: object | null | undefined): SearchMode {
  const allowed = searchModesOf(embedding);
  if (mode === null || mode === undefined) {
    return defaultSearchMode(embedding);
  }
  const known = ALL_MODES.find((one) => one === mode);
  if (known === undefined) {
    throw new SessionRefused("invalid_input", `unknown search mode ${JSON.stringify(mode)}; allowed: ${allowed.join(", ")}`, {
      mode,
      allowed: [...allowed],
    });
  }
  if (!allowed.includes(known)) {
    throw new SessionRefused(
      "mode_unavailable",
      `the search mode ${known} needs an embedding model and none is set; allowed: ${allowed.join(", ")}`,
      { mode: known, allowed: [...allowed] },
    );
  }
  return known;
}
