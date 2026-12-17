import { ReviewCollection } from "./Names";

/**
 * The manifests of the three collections, pure plain data (docs/BUNDLE_CONTRACT.md): tests and the live proof import them. Table
 * tier, so every property is a declared field (a table keeps only its fields). An absent text is "" and an absent number 0.
 * The API is open for read and write; the `data` row still has to list `code-review/<collection>` in `apiAllow`.
 */

const SCOPES = ["session", "project"] as const;

const str = { type: "string" } as const;
const int = { type: "integer" } as const;

export function reviewsManifest() {
  return {
    name: ReviewCollection.Reviews,
    tier: "table",
    scopes: SCOPES,
    schema_version: 1,
    schema: {
      type: "object",
      required: ["state", "mode", "title"],
      properties: { state: str, mode: str, base: str, head: str, title: str, background: str, effort: str, failure: str, files_selected: int, files_excluded: int },
    },
    fields: {
      state: { type: "text", index: true },
      mode: { type: "text" },
      base: { type: "text" },
      head: { type: "text" },
      title: { type: "text" },
      background: { type: "text" },
      effort: { type: "text" },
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
    schema_version: 1,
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
    schema_version: 1,
    schema: {
      type: "object",
      required: ["review_id", "path", "state", "severity", "category", "content"],
      properties: {
        review_id: str, path: str, state: str, severity: str, category: str, start_line: int, end_line: int, side: str,
        content: str, existing_code: str, suggestion_code: str, fingerprint: str, round: int, note: str,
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
    },
    api: "read_write",
  } as const;
}
