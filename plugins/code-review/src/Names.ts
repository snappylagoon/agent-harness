
export const CODE_REVIEW_PLUGIN = "code-review";

export const ReviewCollection = {
  Reviews: "reviews",
  Items: "items",
  Findings: "findings",
  Gates: "gates",
} as const;
export type ReviewCollection = (typeof ReviewCollection)[keyof typeof ReviewCollection];

export const ReviewState = {
  Selecting: "selecting",
  Running: "running",
  Complete: "complete",
  Partial: "partial",
  Failed: "failed",
  Skipped: "skipped",
  Cancelled: "cancelled",
} as const;
export type ReviewState = (typeof ReviewState)[keyof typeof ReviewState];

export const ItemState = {
  Excluded: "excluded",
  Selected: "selected",
  Completed: "completed",
  Reused: "reused",
  Failed: "failed",
} as const;
export type ItemState = (typeof ItemState)[keyof typeof ItemState];

export const FailureClass = {
  Provider: "provider",
  Timeout: "timeout",
  Cancelled: "cancelled",
  Configuration: "configuration",
  Input: "input",
  Budget: "budget",
  Panic: "panic",
  Unknown: "unknown",
} as const;
export type FailureClass = (typeof FailureClass)[keyof typeof FailureClass];

export const FindingState = {
  Pending: "pending",
  Confirmed: "confirmed",
  Dismissed: "dismissed",
  FalsePositive: "false_positive",
  Removed: "removed",
  Applied: "applied",
} as const;
export type FindingState = (typeof FindingState)[keyof typeof FindingState];

export const FindingCategory = {
  Bug: "bug",
  Security: "security",
  Performance: "performance",
  Maintainability: "maintainability",
  Test: "test",
  Style: "style",
  Documentation: "documentation",
  Other: "other",
} as const;
export type FindingCategory = (typeof FindingCategory)[keyof typeof FindingCategory];

export const FindingSeverity = {
  Critical: "critical",
  High: "high",
  Medium: "medium",
  Low: "low",
} as const;
export type FindingSeverity = (typeof FindingSeverity)[keyof typeof FindingSeverity];
export const SEVERITY_ORDER: readonly FindingSeverity[] = [FindingSeverity.Critical, FindingSeverity.High, FindingSeverity.Medium, FindingSeverity.Low];

export const ReviewMode = {
  Range: "range",
  Commit: "commit",
  Workspace: "workspace",
} as const;
export type ReviewMode = (typeof ReviewMode)[keyof typeof ReviewMode];

export const FileStatus = {
  Added: "added",
  Modified: "modified",
  Deleted: "deleted",
  Renamed: "renamed",
} as const;
export type FileStatus = (typeof FileStatus)[keyof typeof FileStatus];

export const ExcludeReason = {
  Binary: "binary",
  SecretPath: "secret_path",
  UserExclude: "user_exclude",
  UnsupportedExtension: "unsupported_extension",
  DefaultPath: "default_path",
  Deleted: "deleted",
  TooLarge: "too_large",
} as const;
export type ExcludeReason = (typeof ExcludeReason)[keyof typeof ExcludeReason];

export const ReviewOp = {
  Start: "start",
  Read: "read",
  File: "file",
  Done: "done",
  Triage: "triage",
  Finish: "finish",
} as const;
export type ReviewOp = (typeof ReviewOp)[keyof typeof ReviewOp];

export const REVIEW_TOOL = "review";

export const DoneState = { Done: "DONE", Failed: "FAILED" } as const;
export type DoneState = (typeof DoneState)[keyof typeof DoneState];

export const CONFIRMED_CAP = 30;

export const ReviewDepth = { Quick: "quick", Standard: "standard", Deep: "deep" } as const;
export type ReviewDepth = (typeof ReviewDepth)[keyof typeof ReviewDepth];
export const DEFAULT_REVIEW_DEPTH: ReviewDepth = ReviewDepth.Standard;

export const FindingVerdict = { Confirmed: "confirmed", Plausible: "plausible", Refuted: "refuted" } as const;
export type FindingVerdict = (typeof FindingVerdict)[keyof typeof FindingVerdict];

export const GateState = {
  Pending: "pending",
  Evaluating: "evaluating",
  Passed: "passed",
  Blocked: "blocked",
  Waived: "waived",
  Error: "error",
} as const;
export type GateState = (typeof GateState)[keyof typeof GateState];

export const GateEvent = {
  ReviewFinalOk: "review_final_ok",
  ReviewFinalFailed: "review_final_failed",
  ReviewFinalSkipped: "review_final_skipped",
  RulesPass: "rules_pass",
  RulesBlock: "rules_block",
  RulesError: "rules_error",
  Waive: "waive",
  NewHead: "new_head",
  Rerun: "rerun",
} as const;
export type GateEvent = (typeof GateEvent)[keyof typeof GateEvent];

export const BlockingReason = {
  Finding: "finding",
  CiFailed: "ci_failed",
  RiskyPathUnreviewed: "risky_path_unreviewed",
  OversizeIncomplete: "oversize_incomplete",
  LedgerFailed: "ledger_failed",
} as const;
export type BlockingReason = (typeof BlockingReason)[keyof typeof BlockingReason];

export const CommitStatusState = { Success: "success", Failure: "failure", Error: "error", Pending: "pending" } as const;
export type CommitStatusState = (typeof CommitStatusState)[keyof typeof CommitStatusState];
