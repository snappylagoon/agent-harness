export const CODE_GRAPH_PLUGIN = "code-graph";
export const CODE_GRAPH_TOOL = "code_graph";

export const CodeGraphOp = {
  Explore: "explore",
  Impact: "impact",
  Outline: "outline",
  Status: "status",
} as const;
export type CodeGraphOp = (typeof CodeGraphOp)[keyof typeof CodeGraphOp];

export const CODE_GRAPH_OPS: readonly CodeGraphOp[] = [
  CodeGraphOp.Explore,
  CodeGraphOp.Impact,
  CodeGraphOp.Outline,
  CodeGraphOp.Status,
];

export const DiffScope = {
  Unstaged: "unstaged",
  Staged: "staged",
  Head: "head",
} as const;
export type DiffScope = (typeof DiffScope)[keyof typeof DiffScope];

export const RepoIndexPhase = {
  Unindexed: "unindexed",
  Building: "building",
  Ready: "ready",
  Refreshing: "refreshing",
  Rebuilding: "rebuilding",
  Contended: "contended",
  Failed: "failed",
} as const;
export type RepoIndexPhase = (typeof RepoIndexPhase)[keyof typeof RepoIndexPhase];

export const RepoIndexEventKind = {
  BuildRequested: "build_requested",
  BuildProgress: "build_progress",
  BuildSucceeded: "build_succeeded",
  BuildFailed: "build_failed",
  LockContended: "lock_contended",
  DirtyDetected: "dirty_detected",
  RefreshSucceeded: "refresh_succeeded",
  RefreshFailed: "refresh_failed",
  CorruptionDetected: "corruption_detected",
} as const;
export type RepoIndexEventKind = (typeof RepoIndexEventKind)[keyof typeof RepoIndexEventKind];

export const FileFreshnessKind = {
  Fresh: "fresh",
  DriftedOnDisk: "drifted_on_disk",
  DeletedOnDisk: "deleted_on_disk",
  ExcludedSecret: "excluded_secret",
  Unindexed: "unindexed",
} as const;
export type FileFreshnessKind = (typeof FileFreshnessKind)[keyof typeof FileFreshnessKind];

export const EpistemicTier = {
  ExactZero: "exact_zero",
  Exact: "exact",
  LowerBound: "lower_bound",
  Unverified: "unverified",
} as const;
export type EpistemicTier = (typeof EpistemicTier)[keyof typeof EpistemicTier];

export const ImpactRisk = {
  Low: "low",
  Medium: "medium",
  High: "high",
  Critical: "critical",
  Unknown: "unknown",
} as const;
export type ImpactRisk = (typeof ImpactRisk)[keyof typeof ImpactRisk];

export const SymbolKind = {
  Function: "function",
  Method: "method",
  Class: "class",
  Interface: "interface",
  TypeAlias: "type_alias",
  Enum: "enum",
  Constant: "constant",
  Variable: "variable",
  Route: "route",
  Heading: "heading",
  SqlTable: "sql_table",
  Module: "module",
} as const;
export type SymbolKind = (typeof SymbolKind)[keyof typeof SymbolKind];

export const CONTAINER_SYMBOL_KINDS: ReadonlySet<SymbolKind> = new Set([
  SymbolKind.Class,
  SymbolKind.Interface,
  SymbolKind.Enum,
  SymbolKind.Module,
]);

export const EdgeKind = {
  Calls: "calls",
  Imports: "imports",
  ReExports: "re_exports",
  Extends: "extends",
  Implements: "implements",
  References: "references",
  RoutesTo: "routes_to",
  ReadsTable: "reads_table",
  WritesTable: "writes_table",
  Mentions: "mentions",
  Contains: "contains",
} as const;
export type EdgeKind = (typeof EdgeKind)[keyof typeof EdgeKind];

export const EdgeProvenance = {
  Scip: "scip",
  Ast: "ast",
  Framework: "framework",
  Heuristic: "heuristic",
} as const;
export type EdgeProvenance = (typeof EdgeProvenance)[keyof typeof EdgeProvenance];

export const ParseStatus = {
  Ok: "ok",
  Partial: "partial",
  SkippedLarge: "skipped_large",
  Unsupported: "unsupported",
} as const;
export type ParseStatus = (typeof ParseStatus)[keyof typeof ParseStatus];

export const MissedReason = {
  ParseError: "parse_error",
  TooLarge: "too_large",
  Binary: "binary",
  UnsupportedLanguage: "unsupported_language",
  DynamicEval: "dynamic_eval",
} as const;
export type MissedReason = (typeof MissedReason)[keyof typeof MissedReason];

export const DynamicBoundaryForm = {
  ComputedCall: "computed_call",
  DynamicImport: "dynamic_import",
  Reflection: "reflection",
  EventBus: "event_bus",
  RegistryLookup: "registry_lookup",
} as const;
export type DynamicBoundaryForm = (typeof DynamicBoundaryForm)[keyof typeof DynamicBoundaryForm];

export const MAX_EXPLORE_OUTPUT_CHARS = 22_000;
export const MAX_UNCERTAINTY_NOTE_CHARS = 140;
export const DEFAULT_MAX_FILE_BYTES = 1_048_576;
