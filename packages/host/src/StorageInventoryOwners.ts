import { join } from "node:path";

import { hostLogPath } from "@agent-harness/core/HostLog";
import type { AiCaller } from "@agent-harness/core";
import type { HostOptions, IHost } from "./Host";
import { inventoryStorage } from "./StorageInventory";
import type { StorageInventoryOptions, StorageInventoryRoot } from "./StorageInventory";
import { summarizeStorageInventory } from "./StorageInventorySettings";
import type { StorageInventorySummary } from "./StorageInventorySettings";
import { createStorageProducerRegistry, hostStorageProducers, protectedStorageProducer } from "./StorageProducers";
import type { StorageClassification, StorageProducer } from "./StorageProducers";

export type StorageSourceId = "speech_models" | "host_diagnostics" | "tool_output" | "session_jsonl" | "provenance" | "checkpoint_cache";
type StorageSourceIdentity = {
  readonly id: StorageSourceId;
  readonly classification: StorageClassification;
};
export type StorageInventorySource = StorageSourceIdentity & (
  | { readonly status: "unavailable"; reason: "not_configured" | "tenant_isolation" | "owner_unavailable"; readonly files: null; readonly observedBytes: null }
  | { readonly status: "partial"; readonly reason: "selection_limit" | "scan_incomplete" | "unattributed_excluded"; readonly files: number; readonly observedBytes: null }
  | { readonly status: "protected"; readonly reason: "keep_policy"; readonly files: number; readonly observedBytes: number | null }
  | { readonly status: "complete"; readonly reason: null; readonly files: number; readonly observedBytes: number | null }
);
type InventoryHost = Pick<IHost, "kernel" | "seams">;
type InventoryOwners = Pick<HostOptions, "speech" | "toolOutputDir" | "snapshotsDir">;

// There is no bounded/cancellable, case-folded ownership authority covering every
// tenant, page and retained/deleted identity. A visible-page snapshot cannot prove
// exclusive ownership of an identity-shaped filesystem path. Start no DB work.
/** One shared scan budget for proven host-owned roots; ambiguous tenant namespaces stay unavailable. */
export async function readHostStorageInventory(host: InventoryHost, owners: InventoryOwners, _caller: AiCaller, signal?: AbortSignal): Promise<StorageInventorySummary> {
  const sources: StorageInventorySource[] = [];
  const roots: StorageInventoryRoot[] = [];
  const targets: NonNullable<StorageInventoryOptions["targets"]>[number][] = [];
  const producers: StorageProducer[] = [];
  const builtin = hostStorageProducers();
  const seed = (id: StorageSourceId): Extract<StorageInventorySource, { status: "unavailable" }> => {
    const producer = id === "speech_models" || id === "tool_output"
      ? builtin.find(item => item.id === id)! : protectedStorageProducer(id);
    const source: Extract<StorageInventorySource, { status: "unavailable" }> = { id, classification: producer.classification, status: "unavailable", reason: "not_configured", files: null, observedBytes: null };
    sources.push(source); return source;
  };
  const speech = seed("speech_models");
  const diagnostics = seed("host_diagnostics");
  const output = seed("tool_output");
  const traces = seed("session_jsonl");
  const provenance = seed("provenance");
  const checkpoints = seed("checkpoint_cache");
  const add = (source: StorageInventorySource, path: string, selected: readonly string[], producer: StorageProducer): void => {
    roots.push({ id: source.id, path });
    producers.push({ ...producer, rootId: source.id, prefix: "" });
    targets.push(...selected.map(path => ({ rootId: source.id, path })));
    sources[sources.indexOf(source)] = { id: source.id, classification: source.classification,
      status: "protected", reason: "keep_policy", files: 0, observedBytes: 0 };
  };
  if (owners.speech?.dataDir) add(speech, join(owners.speech.dataDir, "speech", "models"), [""], builtin.find(item => item.id === speech.id)!);
  if (hostLogPath() !== undefined) diagnostics.reason = "tenant_isolation";
  if (owners.toolOutputDir !== undefined) output.reason = "tenant_isolation";
  // Service presence is sufficient for a refusal. Provider classes and paths
  // cannot establish exclusive tenant ownership and are never inspected here.
  const archiveConfigured = host.kernel.root.get("traceArchive" as never) !== undefined;
  if (host.seams.trace(host.kernel.root) !== null) traces.reason = "tenant_isolation";
  if (archiveConfigured) provenance.reason = "tenant_isolation";
  if (owners.snapshotsDir !== undefined) checkpoints.reason = "tenant_isolation";
  const result = await inventoryStorage({ roots, targets, registry: createStorageProducerRegistry(producers), signal });
  const observedSources = sources.map((source): StorageInventorySource => {
    if (source.status === "unavailable") return source;
    const rows = result.files.filter(file => file.rootId === source.id);
    const files = rows.length;
    const observedBytes = rows.reduce<number | null>((sum, row) => sum !== null && row.sizeBytes !== null && Number.isSafeInteger(sum + row.sizeBytes) ? sum + row.sizeBytes : null, 0);
    if (result.stopReason !== null || result.issues.some(issue => issue.rootId === source.id)) {
      return { ...source, status: "partial", reason: "scan_incomplete", files, observedBytes: null };
    }
    if (source.status === "partial") return { ...source, files, observedBytes: null };
    return { ...source, files, observedBytes };
  });
  const configuredPolicies = owners.toolOutputDir === undefined ? producers
    : [...producers, builtin.find(producer => producer.id === "tool_output")!];
  const summary = summarizeStorageInventory(result, true, configuredPolicies);
  const incomplete = observedSources.filter(source => source.status === "unavailable" || source.status === "partial");
  const issues = summary.issues.map(issue => ({ ...issue }));
  for (const source of incomplete) {
    const reason = source.reason === "not_configured" ? "not_configured" : "excluded";
    const existing = issues.find(issue => issue.reason === reason);
    if (existing === undefined) issues.push({ reason, count: 1 }); else existing.count++;
  }
  return { ...summary, status: incomplete.length > 0 ? "partial" : summary.status, sources: observedSources, issues,
    categories: summary.categories.map(category => incomplete.some(source => source.classification === category.classification)
      ? { ...category, observedBytes: null } : category),
    totals: { ...summary.totals, observedBytes: incomplete.length > 0 ? null : summary.totals.observedBytes } };
}
