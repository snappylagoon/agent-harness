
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

export function searchModesOf(embedding: object | null | undefined): readonly SearchMode[] {
  return embedding === null || embedding === undefined ? WORD_MODES : ALL_MODES;
}

export function defaultSearchMode(embedding: object | null | undefined): SearchMode {
  return embedding === null || embedding === undefined ? SearchMode.Keyword : SearchMode.Hybrid;
}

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
