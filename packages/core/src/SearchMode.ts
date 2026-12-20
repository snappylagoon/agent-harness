export const SearchMode = {
  Hybrid: "hybrid",
  Semantic: "semantic",
  Keyword: "keyword",
  Grep: "grep",
  Glob: "glob",
} as const;
export type SearchMode = (typeof SearchMode)[keyof typeof SearchMode];

export const SEARCH_MODES = [SearchMode.Hybrid, SearchMode.Semantic, SearchMode.Keyword, SearchMode.Grep, SearchMode.Glob] as const;
