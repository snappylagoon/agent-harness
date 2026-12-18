/** Wire strings of the code-review plugin (docs/CODE_REVIEW.md), spelled once. The values are snake_case: they are stored and sent. */

export const CODE_REVIEW_PLUGIN = "code-review";

/** The four collections of the plugin. */
export const ReviewCollection = {
  Reviews: "reviews",
  Items: "items",
  Findings: "findings",
  Gates: "gates",
} as const;
export type ReviewCollection = (typeof ReviewCollection)[keyof typeof ReviewCollection];

/** The lifecycle of one review. `Complete`, `Partial`, `Failed`, `Skipped` and `Cancelled` are final. */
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

/** The state of one file of a review (an item of the coverage manifest). */
export const ItemState = {
  Excluded: "excluded",
  Selected: "selected",
  Completed: "completed",
  Reused: "reused",
  Failed: "failed",
} as const;
export type ItemState = (typeof ItemState)[keyof typeof ItemState];

/** Why a file or a run failed. */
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

/** Where a finding stands. `Removed` and `Applied` are final. */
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

/** Most serious first. */
export const FindingSeverity = {
  Critical: "critical",
  High: "high",
  Medium: "medium",
  Low: "low",
} as const;
export type FindingSeverity = (typeof FindingSeverity)[keyof typeof FindingSeverity];
export const SEVERITY_ORDER: readonly FindingSeverity[] = [FindingSeverity.Critical, FindingSeverity.High, FindingSeverity.Medium, FindingSeverity.Low];

/** What a caller says a diff is: a range of commits, one commit, or the working tree. */
export const ReviewMode = {
  Range: "range",
  Commit: "commit",
  Workspace: "workspace",
} as const;
export type ReviewMode = (typeof ReviewMode)[keyof typeof ReviewMode];

/** The change of a file in the diff. */
export const FileStatus = {
  Added: "added",
  Modified: "modified",
  Deleted: "deleted",
  Renamed: "renamed",
} as const;
export type FileStatus = (typeof FileStatus)[keyof typeof FileStatus];

/** Why a file is not reviewed. */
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

/** The ops of the tool `review`. */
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

/** The state a file is settled with, as the reviewing agent says it (`task_done` of ocr). */
export const DoneState = { Done: "DONE", Failed: "FAILED" } as const;
export type DoneState = (typeof DoneState)[keyof typeof DoneState];

/** The most findings a review keeps as "confirmed" in the next round's prompt (ocr: 30). */
export const CONFIRMED_CAP = 30;

/** How deep a review looks: `Quick` is one pass, `Standard` (the default) adds verification, `Deep` adds more passes. */
export const ReviewDepth = { Quick: "quick", Standard: "standard", Deep: "deep" } as const;
export type ReviewDepth = (typeof ReviewDepth)[keyof typeof ReviewDepth];
export const DEFAULT_REVIEW_DEPTH: ReviewDepth = ReviewDepth.Standard;

/** The verdict of the verification pass on one finding. */
export const FindingVerdict = { Confirmed: "confirmed", Plausible: "plausible", Refuted: "refuted" } as const;
export type FindingVerdict = (typeof FindingVerdict)[keyof typeof FindingVerdict];

/** The state of the merge gate of one review head. `Passed`, `Blocked`, `Waived` and `Error` are settled until a new head or a rerun. */
export const GateState = {
  Pending: "pending",
  Evaluating: "evaluating",
  Passed: "passed",
  Blocked: "blocked",
  Waived: "waived",
  Error: "error",
} as const;
export type GateState = (typeof GateState)[keyof typeof GateState];

/** The events that move the gate. */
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

/** Why a gate blocks. */
export const BlockingReason = {
  Finding: "finding",
  CiFailed: "ci_failed",
  RiskyPathUnreviewed: "risky_path_unreviewed",
  OversizeIncomplete: "oversize_incomplete",
  LedgerFailed: "ledger_failed",
} as const;
export type BlockingReason = (typeof BlockingReason)[keyof typeof BlockingReason];

/** The state of a commit status, as the code host spells it. */
export const CommitStatusState = { Success: "success", Failure: "failure", Error: "error", Pending: "pending" } as const;
export type CommitStatusState = (typeof CommitStatusState)[keyof typeof CommitStatusState];
