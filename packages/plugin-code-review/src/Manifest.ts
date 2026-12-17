import { ReviewCollection } from "./Names";

/**
 * The manifests of the four collections, pure plain data (docs/BUNDLE_CONTRACT.md): tests and the live proof import them. Table
 * tier, so every property is a declared field (a table keeps only its fields). An absent text is "" and an absent number 0.
 * The API is open for read and write; the `data` row still has to list `code-review/<collection>` in `apiAllow`.
 */

const SCOPES = ["session", "project"] as const;

const str = { type: "string" } as const;
const int = { type: "integer" } as const;
const bool = { type: "boolean" } as const;

export function reviewsManifest() {
  return {
    name: ReviewCollection.Reviews,
    tier: "table",
    scopes: SCOPES,
    schema_version: 2,
    schema: {
      type: "object",
      required: ["state", "mode", "title"],
      properties: { state: str, mode: str, base: str, head: str, title: str, background: str, effort: str, depth: str, failure: str, files_selected: int, files_excluded: int },
    },
    fields: {
      state: { type: "text", index: true },
      mode: { type: "text" },
      base: { type: "text" },
      head: { type: "text" },
      title: { type: "text" },
      background: { type: "text" },
      effort: { type: "text" },
      /** A `ReviewDepth`; "" (a row of version 1) reads as the default depth. Add-only: the table gets the column by itself. */
      depth: { type: "text" },
      failure: { type: "text" },
      files_selected: { type: "int" },
      files_excluded: { type: "int" },
    },
    api: "read_write",
  } as const;
}

export function itemsManifest() {
  return {
    name: ReviewCollection.Items,
    tier: "table",
    scopes: SCOPES,
    schema_version: 2,
    schema: {
      type: "object",
      required: ["review_id", "path", "state"],
      properties: { review_id: str, path: str, state: str, failure_class: str, reason: str, fingerprint: str, diff: str },
    },
    fields: {
      review_id: { type: "text", index: true },
      path: { type: "text", index: true },
      state: { type: "text", index: true },
      failure_class: { type: "text" },
      reason: { type: "text" },
      fingerprint: { type: "text" },
      diff: { type: "text" },
    },
    api: "read_write",
  } as const;
}

export function findingsManifest() {
  return {
    name: ReviewCollection.Findings,
    tier: "table",
    scopes: SCOPES,
    schema_version: 2,
    schema: {
      type: "object",
      required: ["review_id", "path", "state", "severity", "category", "content"],
      properties: {
        review_id: str, path: str, state: str, severity: str, category: str, start_line: int, end_line: int, side: str,
        content: str, existing_code: str, suggestion_code: str, fingerprint: str, round: int, note: str,
        pre_existing: bool, failure_scenario: str, verdict: str, blocking: bool, blocking_reason: str, revises: str,
      },
    },
    fields: {
      review_id: { type: "text", index: true },
      path: { type: "text", index: true },
      state: { type: "text", index: true },
      severity: { type: "text", index: true },
      category: { type: "text" },
      start_line: { type: "int" },
      end_line: { type: "int" },
      side: { type: "text" },
      content: { type: "text" },
      existing_code: { type: "text" },
      suggestion_code: { type: "text" },
      fingerprint: { type: "text", index: true },
      round: { type: "int" },
      note: { type: "text" },
      pre_existing: { type: "bool" },
      failure_scenario: { type: "text" },
      /** A `FindingVerdict`; "" when no verification ran. */
      verdict: { type: "text" },
      blocking: { type: "bool" },
      /** A `BlockingReason`; "" when the finding does not block. */
      blocking_reason: { type: "text" },
      /** The id of the finding this one revises; "" for none. */
      revises: { type: "text", index: true },
    },
    api: "read_write",
  } as const;
}

/** One row per (review id, head sha): the merge gate. `counts` and `blocking_findings` are JSON text. Times are epoch ms. */
export function gatesManifest() {
  return {
    name: ReviewCollection.Gates,
    tier: "table",
    scopes: SCOPES,
    schema_version: 1,
    schema: {
      type: "object",
      required: ["review_id", "head_sha", "state"],
      properties: {
        review_id: str, head_sha: str, state: str, reason: str, counts: str, blocking_findings: str, status_state: str,
        status_description: str, waived_by: str, waived_reason: str, waived_at: int, created_at: int, updated_at: int,
      },
    },
    fields: {
      review_id: { type: "text", index: true },
      head_sha: { type: "text", index: true },
      state: { type: "text", index: true },
      reason: { type: "text" },
      counts: { type: "text" },
      blocking_findings: { type: "text" },
      status_state: { type: "text" },
      status_description: { type: "text" },
      waived_by: { type: "text" },
      waived_reason: { type: "text" },
      waived_at: { type: "int" },
      created_at: { type: "int" },
      updated_at: { type: "int" },
    },
    api: "read_write",
  } as const;
}
