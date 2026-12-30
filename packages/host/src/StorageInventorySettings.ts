import { join } from "node:path";
import type { StorageInventorySource } from "./StorageInventoryOwners";

import { inventoryStorage } from "./StorageInventory";
import type { StorageInventoryIssueReason, StorageInventoryResult, StoragePreviewDecision } from "./StorageInventory";
import { createStorageProducerRegistry, hostStorageProducers, StorageClassification } from "./StorageProducers";
import type { StorageProducer, StorageRetention } from "./StorageProducers";

export type StorageProtectionReason = Extract<StoragePreviewDecision, { kind: "protected" }>["reason"];
export interface StorageInventoryCategory {
  readonly classification: StorageClassification;
  /** Distinct configured age durations; absent on older servers, empty for no applicable age policy. */
  readonly retentionDays?: number[];
  files: number;
  observedBytes: number | null;
  candidateBytes: number;
  candidateFiles: number;
  protectedFiles: number;
  oldestAgeMs: number | null;
  newestAgeMs: number | null;
  readonly retention: { keepFiles: number; ageBasedFiles: number; expiredFiles: number };
  readonly protectionReasons: { reason: StorageProtectionReason; files: number }[];
}
export interface StorageInventorySummary {
  readonly sources?: readonly StorageInventorySource[];
  readonly mode: "preview";
  readonly generatedAtMs: number;
  readonly status: "complete" | "partial";
  readonly stopReason: StorageInventoryResult["stopReason"];
  readonly limits: StorageInventoryResult["limits"];
  readonly visitedEntries: number;
  readonly categories: readonly StorageInventoryCategory[];
  readonly issues: readonly { readonly reason: StorageInventoryIssueReason | "not_configured"; readonly count: number }[];
  readonly excludedAreas: readonly ("session_data" | "tenant_data" | "unapproved_roots")[];
  readonly totals: StorageInventoryResult["totals"];
}

/** Deliberately reconstruct every response field: never forward rows, paths or policy text. */
export function summarizeStorageInventory(result: StorageInventoryResult, configured = true, producers: readonly StorageProducer[] = []): StorageInventorySummary {
  const categories: StorageInventoryCategory[] = Object.values(StorageClassification).map(classification => ({
    classification, retentionDays: [], files: 0, observedBytes: 0, candidateBytes: 0, candidateFiles: 0, protectedFiles: 0,
    oldestAgeMs: null, newestAgeMs: null, retention: { keepFiles: 0, ageBasedFiles: 0, expiredFiles: 0 }, protectionReasons: [],
  }));
  const addAgePolicy = (classification: StorageClassification, retention: StorageRetention | null): void => {
    if (classification !== StorageClassification.Transient && classification !== StorageClassification.Cache
      && classification !== StorageClassification.Diagnostic) return;
    if (retention?.kind !== "age" || !Number.isSafeInteger(retention.maxAgeMs) || retention.maxAgeMs < 0) return;
    const days = retention.maxAgeMs / 86_400_000;
    const values = categories.find(category => category.classification === classification)!.retentionDays!;
    if (!values.includes(days)) values.push(days);
  };
  for (const producer of producers) addAgePolicy(producer.classification, producer.retention);
  for (const file of result.files) {
    addAgePolicy(file.classification, file.retention);
    const category = categories.find(item => item.classification === file.classification)!;
    category.files++;
    category.observedBytes = category.observedBytes !== null && file.sizeBytes !== null
      && Number.isSafeInteger(category.observedBytes + file.sizeBytes) ? category.observedBytes + file.sizeBytes : null;
    if (file.ageMs !== null) {
      category.oldestAgeMs = Math.max(category.oldestAgeMs ?? file.ageMs, file.ageMs);
      category.newestAgeMs = Math.min(category.newestAgeMs ?? file.ageMs, file.ageMs);
    }
    if (file.retention?.kind === "keep") category.retention.keepFiles++;
    if (file.retention?.kind === "age") {
      category.retention.ageBasedFiles++;
      if (file.decision.kind === "candidate") category.retention.expiredFiles++;
    }
    if (file.decision.kind === "candidate") {
      category.candidateFiles++;
      category.candidateBytes += file.sizeBytes!;
    } else {
      category.protectedFiles++;
      const existing = category.protectionReasons.find(item => item.reason === file.decision.reason);
      if (existing === undefined) category.protectionReasons.push({ reason: file.decision.reason, files: 1 });
      else existing.files++;
    }
  }
  for (const category of categories) category.retentionDays!.sort((a, b) => a - b);
  const issues: { reason: StorageInventoryIssueReason | "not_configured"; count: number }[] = [];
  for (const issue of result.issues) {
    const existing = issues.find(item => item.reason === issue.reason);
    if (existing === undefined) issues.push({ reason: issue.reason, count: 1 });
    else existing.count++;
  }
  if (!configured) issues.push({ reason: "not_configured", count: 1 });
  return {
    mode: "preview", generatedAtMs: result.generatedAtMs,
    status: !configured || result.status === "partial" ? "partial" : "complete", stopReason: result.stopReason,
    limits: { maxEntries: result.limits.maxEntries, maxDepth: result.limits.maxDepth, maxDurationMs: result.limits.maxDurationMs },
    visitedEntries: result.visitedEntries, categories, issues,
    excludedAreas: ["session_data", "tenant_data", "unapproved_roots"],
    totals: { observedBytes: result.totals.observedBytes, candidateBytes: result.totals.candidateBytes,
      candidateFiles: result.totals.candidateFiles, protectedFiles: result.totals.protectedFiles },
  };
}

/** Only this host-owned cache is approved. No caller roots, cwd fallback or tenant directories. */
export async function readSettingsStorageInventory(dataDir: string | undefined, signal?: AbortSignal): Promise<StorageInventorySummary> {
  const configured = dataDir !== undefined && dataDir !== "";
  const producer = hostStorageProducers("speech_models").find(item => item.id === "speech_models")!;
  const registry = createStorageProducerRegistry([{ ...producer, prefix: "" }]);
  const result = await inventoryStorage({
    roots: configured ? [{ id: "speech_models", path: join(dataDir, "speech", "models") }] : [], registry, signal,
  });
  return summarizeStorageInventory(result, configured, registry.producers);
}
