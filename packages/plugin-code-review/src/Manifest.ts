import { ReviewCollection } from "./Names";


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
      verdict: { type: "text" },
      blocking: { type: "bool" },
      blocking_reason: { type: "text" },
      revises: { type: "text", index: true },
    },
    api: "read_write",
  } as const;
}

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
        status_description: str, waived_by: str, waived_reason: str, waived_at: int,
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
    },
    api: "read_write",
  } as const;
}
