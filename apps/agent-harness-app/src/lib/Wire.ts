import { OPERATIONS, operationPromptId } from "../../../../packages/core/src/operations/Names";

export const SearchMode = { hybrid: "hybrid", semantic: "semantic", keyword: "keyword", grep: "grep", glob: "glob" } as const;
export type SearchModeName = (typeof SearchMode)[keyof typeof SearchMode];
export const SEARCH_MODES: readonly SearchModeName[] = Object.values(SearchMode);

export const HistorySource = { turnEdges: "turn_edges", turnSummaries: "turn_summaries", fileUnits: "file_units" } as const;
export type HistorySourceName = (typeof HistorySource)[keyof typeof HistorySource];
export const HISTORY_SOURCE_LIST: readonly HistorySourceName[] = Object.values(HistorySource);

export const HistoryHitKind = { edge: "edge", turnSummary: "turn_summary", fileUnit: "file_unit" } as const;

export const isSemanticMode = (mode: string): boolean => mode === SearchMode.hybrid || mode === SearchMode.semantic;

const OP = {
  title: OPERATIONS["title.generate"].id,
  summarize: OPERATIONS["summaries.session"].id,
  decide: OPERATIONS["decisions.decide"].id,
  memoryResolve: OPERATIONS["memory.resolve"].id,
} as const;

export const DEMO_PROMPT_ID = operationPromptId(OP.summarize);
export const DEMO_PROMPT_IDS = {
  title: operationPromptId(OP.title),
  summarize: DEMO_PROMPT_ID,
  decide: operationPromptId(OP.decide),
  memoryResolve: operationPromptId(OP.memoryResolve),
} as const;
