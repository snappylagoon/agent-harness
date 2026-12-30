import { z } from "zod";

const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Age = z.number().min(0).max(Number.MAX_SAFE_INTEGER).nullable();
const Classification = z.enum(["transient", "cache", "diagnostic", "persistent", "sensitive", "unknown"]);
const ProtectionReason = z.enum(["unknown_producer", "protected_classification", "keep_policy", "within_retention", "invalid_metadata"]);
const IssueReason = z.enum(["unsafe_root", "missing_root", "linked_path", "unreadable", "unsupported_type", "excluded", "depth_limit", "not_configured"]);

/** Public aggregate only. No path, filename, producer identity, tenant or free-form detail. */
export const StorageInventorySummaryView = z.strictObject({
  sources: z.array(z.strictObject({
    id: z.enum(["speech_models", "host_diagnostics", "tool_output", "session_jsonl", "provenance", "checkpoint_cache"]),
    classification: Classification,
    status: z.enum(["complete", "partial", "protected", "unavailable"]),
    reason: z.enum(["not_configured", "tenant_isolation", "owner_unavailable", "selection_limit", "scan_incomplete", "keep_policy", "unattributed_excluded"]).nullable(),
    files: Count.nullable(), observed_bytes: Count.nullable(),
  })).max(6).optional(),
  mode: z.literal("preview"),
  generated_at_ms: Count,
  status: z.enum(["complete", "partial"]),
  stop_reason: z.enum(["entry_limit", "time_limit", "cancelled"]).nullable(),
  limits: z.strictObject({ max_entries: Count.max(10_000), max_depth: Count.max(16), max_duration_ms: Count.max(2_000) }),
  visited_entries: Count.max(10_000),
  categories: z.array(z.strictObject({
    classification: Classification,
    retention_days: z.array(z.number().min(0).max(Number.MAX_SAFE_INTEGER / 86_400_000)).max(128).optional(),
    files: Count,
    observed_bytes: Count.nullable(),
    candidate_bytes: Count,
    candidate_files: Count,
    protected_files: Count,
    oldest_age_ms: Age,
    newest_age_ms: Age,
    retention: z.strictObject({ keep_files: Count, age_based_files: Count, expired_files: Count }),
    protection_reasons: z.array(z.strictObject({ reason: ProtectionReason, files: Count })).max(5),
  })).length(6),
  issues: z.array(z.strictObject({ reason: IssueReason, count: Count })).max(8),
  excluded_areas: z.array(z.enum(["session_data", "tenant_data", "unapproved_roots"])).max(3),
  totals: z.strictObject({ observed_bytes: Count.nullable(), candidate_bytes: Count, candidate_files: Count, protected_files: Count }),
});
