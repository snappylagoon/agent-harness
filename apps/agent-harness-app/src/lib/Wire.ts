// Wire strings of the search, spelled once for the UI (it imports the protocol package nowhere). The protocol owns them
// (`SearchMode`, `HistorySource` and the history hit kinds of `wire/Views.ts`); `tests/app/ScreensLogic.test.ts` checks each table against it,
// and the literal guard in `tests/guards` names this file as a home next to `app/src/feed/Kinds.ts`.
import { OPERATIONS, operationPromptId } from "../../../../packages/core/src/operations/Names";

export const SearchMode = { hybrid: "hybrid", semantic: "semantic", keyword: "keyword", grep: "grep", glob: "glob" } as const;
export type SearchModeName = (typeof SearchMode)[keyof typeof SearchMode];
export const SEARCH_MODES: readonly SearchModeName[] = Object.values(SearchMode);

export const HistorySource = { turnEdges: "turn_edges", turnSummaries: "turn_summaries", fileUnits: "file_units" } as const;
export type HistorySourceName = (typeof HistorySource)[keyof typeof HistorySource];
export const HISTORY_SOURCE_LIST: readonly HistorySourceName[] = Object.values(HistorySource);

/** What a history hit is: a message edge, the summary of a turn, or a unit (page, slide, sheet) of a file. */
export const HistoryHitKind = { edge: "edge", turnSummary: "turn_summary", fileUnit: "file_unit" } as const;

/** The modes whose meaning needs an embedding (the host answers a word-only search when it has none). */
export const isSemanticMode = (mode: string): boolean => mode === SearchMode.hybrid || mode === SearchMode.semantic;

// The prompt ids the demo world names, typed against the core's table: a renamed or removed operation is a type error here. The app keeps no other copy of the
// operations' table: ids, aspects, endpoints and option schemas come from `operations.catalogue` (features/operations).
const OP = {
  title: OPERATIONS["title.generate"].id,
  summarize: OPERATIONS["summaries.session"].id,
  decide: OPERATIONS["decisions.decide"].id,
  memoryResolve: OPERATIONS["memory.resolve"].id,
} as const;

/** A prompt id of the host's report, for the demo world. */
export const DEMO_PROMPT_ID = operationPromptId(OP.summarize);
/** The prompts of the demo world (`demo/Prompts.ts`). */
export const DEMO_PROMPT_IDS = {
  title: operationPromptId(OP.title),
  summarize: DEMO_PROMPT_ID,
  decide: operationPromptId(OP.decide),
  memoryResolve: operationPromptId(OP.memoryResolve),
} as const;
