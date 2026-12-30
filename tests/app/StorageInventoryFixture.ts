import type { StorageInventorySummary } from "@agent-harness/client-sdk";

/** Synthetic observations used only by UI tests; no filesystem or demo backend. */
export function storageSnapshot(overrides: Partial<StorageInventorySummary> = {}): StorageInventorySummary {
  return {
    mode: "preview", generatedAtMs: 1_800_000_000_000, status: "complete", stopReason: null,
    limits: { maxEntries: 10_000, maxDepth: 16, maxDurationMs: 2_000 }, visitedEntries: 1,
    categories: (["transient", "cache", "diagnostic", "persistent", "sensitive", "unknown"] as const).map(classification => ({
      classification, files: classification === "persistent" ? 1 : 0,
      observedBytes: classification === "persistent" ? 4096 : 0, candidateBytes: 0, candidateFiles: 0,
      protectedFiles: classification === "persistent" ? 1 : 0,
      oldestAgeMs: classification === "persistent" ? 1000 : null,
      newestAgeMs: classification === "persistent" ? 1000 : null,
      retention: { keepFiles: classification === "persistent" ? 1 : 0, ageBasedFiles: 0, expiredFiles: 0 },
      protectionReasons: classification === "persistent" ? [{ reason: "protected_classification", files: 1 }] : [],
    })),
    issues: [], excludedAreas: ["session_data", "tenant_data", "unapproved_roots"],
    totals: { observedBytes: 4096, candidateBytes: 0, candidateFiles: 0, protectedFiles: 1 },
    ...overrides,
  };
}

export function storageSourceRows(): NonNullable<StorageInventorySummary["sources"]> {
  return [
    { id: "speech_models", classification: "persistent", status: "protected", reason: "keep_policy", files: 1, observedBytes: 4096 },
    { id: "host_diagnostics", classification: "diagnostic", status: "unavailable", reason: "tenant_isolation", files: null, observedBytes: null },
    { id: "tool_output", classification: "transient", status: "unavailable", reason: "tenant_isolation", files: null, observedBytes: null },
    { id: "session_jsonl", classification: "sensitive", status: "unavailable", reason: "tenant_isolation", files: null, observedBytes: null },
    { id: "provenance", classification: "sensitive", status: "unavailable", reason: "tenant_isolation", files: null, observedBytes: null },
    { id: "checkpoint_cache", classification: "sensitive", status: "unavailable", reason: "tenant_isolation", files: null, observedBytes: null },
  ];
}

/** Current host cannot prove exclusive ownership for the five shared sources. */
export function storageOwnerSnapshot(): StorageInventorySummary {
  const snapshot = storageSnapshot();
  return {
    ...snapshot, status: "partial", sources: storageSourceRows(),
    issues: [{ reason: "excluded", count: 5 }],
    categories: snapshot.categories.map(category => ({
      ...category,
      observedBytes: ["transient", "diagnostic", "sensitive"].includes(category.classification) ? null : category.observedBytes,
      retentionDays: category.classification === "transient" ? [7] : [],
    })),
    totals: { observedBytes: null, candidateBytes: 0, candidateFiles: 0, protectedFiles: 1 },
  };
}
