/** The five ways to search, spelled once; `sessions/search/Modes.ts` says what each does and re-exports this. */
export const SearchMode = {
  Hybrid: "hybrid",
  Semantic: "semantic",
  Keyword: "keyword",
  Grep: "grep",
  Glob: "glob",
} as const;
export type SearchMode = (typeof SearchMode)[keyof typeof SearchMode];

/** Every mode, in the order a schema lists them. */
export const SEARCH_MODES = [SearchMode.Hybrid, SearchMode.Semantic, SearchMode.Keyword, SearchMode.Grep, SearchMode.Glob] as const;
