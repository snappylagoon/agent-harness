import { lstat, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";

import { StorageClassification, storageRelativePath } from "./StorageProducers";
import type { StorageProducerRegistry, StorageRetention } from "./StorageProducers";

export interface StorageInventoryRoot { readonly id: string; readonly path: string }
export interface StorageInventoryExclusion { readonly rootId: string; readonly path: string; readonly reason: string }
export interface StorageInventoryLimits {
  readonly maxEntries: number;
  readonly maxDepth: number;
  readonly maxDurationMs: number;
}
export const STORAGE_INVENTORY_LIMITS: StorageInventoryLimits = Object.freeze({
  maxEntries: 10_000, maxDepth: 16, maxDurationMs: 2_000,
});
export type StoragePreviewDecision =
  | { readonly kind: "candidate"; readonly reason: "retention_expired" }
  | { readonly kind: "protected"; readonly reason: "unknown_producer" | "protected_classification" | "keep_policy" | "within_retention" | "invalid_metadata" };
export interface StorageInventoryFile {
  readonly rootId: string;
  readonly path: string;
  readonly producerId: string | null;
  readonly classification: StorageClassification;
  /** Logical file length, not allocated disk space. Null means unavailable. */
  readonly sizeBytes: number | null;
  readonly modifiedAtMs: number | null;
  readonly ageMs: number | null;
  readonly retention: StorageRetention | null;
  readonly decision: StoragePreviewDecision;
}
export type StorageInventoryIssueReason = "unsafe_root" | "missing_root" | "linked_path" | "unreadable"
  | "unsupported_type" | "excluded" | "depth_limit";
export interface StorageInventoryIssue {
  readonly rootId: string;
  readonly path: string;
  readonly reason: StorageInventoryIssueReason;
  readonly detail?: string;
}
export interface StorageInventoryResult {
  readonly mode: "preview";
  readonly generatedAtMs: number;
  readonly status: "complete" | "partial";
  readonly stopReason: "entry_limit" | "time_limit" | "cancelled" | null;
  readonly limits: StorageInventoryLimits;
  readonly visitedEntries: number;
  readonly files: readonly StorageInventoryFile[];
  readonly issues: readonly StorageInventoryIssue[];
  readonly totals: {
    readonly observedBytes: number | null;
    readonly candidateBytes: number;
    readonly candidateFiles: number;
    readonly protectedFiles: number;
  };
}
export interface StorageInventoryOptions {
  /** Trusted host configuration only. Never accept arbitrary API-provided paths. */
  readonly roots: readonly StorageInventoryRoot[];
  readonly registry: StorageProducerRegistry;
  /** Trusted exact paths only. When present, parent directories are never enumerated. */
  readonly targets?: readonly { readonly rootId: string; readonly path: string }[];
  readonly exclusions?: readonly StorageInventoryExclusion[];
  /** Callers may lower limits, never increase the hard caps. */
  readonly limits?: Partial<StorageInventoryLimits>;
  readonly nowMs?: number;
  readonly signal?: AbortSignal;
}

function boundedLimits(input: Partial<StorageInventoryLimits> = {}): StorageInventoryLimits {
  const result = { ...STORAGE_INVENTORY_LIMITS, ...input };
  for (const key of Object.keys(STORAGE_INVENTORY_LIMITS) as (keyof StorageInventoryLimits)[]) {
    if (!Number.isInteger(result[key]) || result[key] < 1 || result[key] > STORAGE_INVENTORY_LIMITS[key]) {
      throw new Error(`Invalid storage inventory limit: ${key}`);
    }
  }
  return Object.freeze(result);
}

function contains(parent: string, child: string): boolean {
  const local = relative(parent, child);
  return local === "" || (!isAbsolute(local) && local !== ".." && !local.startsWith(`..${sep}`));
}

/** Check every component, including ancestors above the configured root. */
async function unlinkedPath(path: string, stopped: () => boolean, filesystem: StorageInventoryFilesystem): Promise<boolean | null> {
  const absolute = resolve(path);
  const base = parse(absolute).root;
  let current = base;
  for (const component of absolute.slice(base.length).split(sep).filter(Boolean)) {
    if (stopped()) return null;
    current = join(current, component);
    if ((await filesystem.lstat(current)).isSymbolicLink()) return false;
  }
  // Detect junctions/reparse redirects exposed by the filesystem's canonical path.
  if (stopped()) return null;
  // Native relative() may ignore casing. Require exact canonical spelling so
  // short-name aliases, casing aliases and redirects all fail closed.
  return absolute === await filesystem.realpath(absolute);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
}

export type StorageInventoryFilesystem = Readonly<Pick<typeof import("node:fs/promises"), "lstat" | "realpath" | "opendir">>;
export const STORAGE_INVENTORY_MAX_ACTIVE_SCANS = 1;
const StorageScanPhase = { Running: "running", Draining: "draining" } as const;
type StorageScanLease = { phase: typeof StorageScanPhase[keyof typeof StorageScanPhase] };

/** Isolated filesystem adapter for tests. Production uses the singleton below. */
export function createStorageInventoryReader(filesystem: StorageInventoryFilesystem) {
  // Only occupancy is shared. No request options, rows, results or pending queue.
  let active: StorageScanLease | null = null;
  return async function readStorageInventory(options: StorageInventoryOptions): Promise<StorageInventoryResult> {
    if (options.roots.length > 32 || (options.exclusions?.length ?? 0) > 128 || (options.targets?.length ?? 0) > 128) throw new Error("Storage inventory configuration exceeds bounds");
    const limits = boundedLimits(options.limits);
    const nowMs = options.nowMs ?? Date.now();
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error("Invalid storage inventory timestamp");
    const roots = options.roots.map(root => ({ ...root }));
    const exclusions = (options.exclusions ?? []).map(item => ({ ...item }));
    const targets = options.targets?.map(target => ({ ...target }));
    const ids = new Set<string>();
    for (const root of roots) {
      if (!/^[a-z][a-z0-9_-]*$/.test(root.id) || ids.has(root.id)) throw new Error("Invalid or duplicate storage root id");
      ids.add(root.id);
    }
    for (const item of exclusions) {
      if (!ids.has(item.rootId) || !storageRelativePath(item.path, true) || !item.reason.trim()) throw new Error("Invalid storage inventory exclusion");
    }
    if (targets !== undefined) {
      for (const target of targets) {
        if (!ids.has(target.rootId) || !storageRelativePath(target.path, true)) throw new Error("Invalid storage inventory target");
      }
      for (let i = 0; i < targets.length; i++) {
        for (const other of targets.slice(i + 1)) {
          const target = targets[i]!;
          const path = target.path.toLowerCase();
          const otherPath = other.path.toLowerCase();
          if (target.rootId === other.rootId && (path === otherPath || path === "" || otherPath === ""
            || path.startsWith(`${otherPath}/`) || otherPath.startsWith(`${path}/`))) {
            throw new Error("Overlapping storage inventory targets");
          }
        }
      }
    }
    const files: StorageInventoryFile[] = [];
    const issues: StorageInventoryIssue[] = [];
    const totals: { observedBytes: number | null; candidateBytes: number; candidateFiles: number; protectedFiles: number }
      = { observedBytes: 0, candidateBytes: 0, candidateFiles: 0, protectedFiles: 0 };
    const started = performance.now();
    let visitedEntries = 0;
    let stopReason: StorageInventoryResult["stopReason"] = null;
    const stop = (): boolean => {
      if (options.signal?.aborted) stopReason = "cancelled";
      if (stopReason !== null) return true;
      if (performance.now() - started >= limits.maxDurationMs) stopReason = "time_limit";
      return stopReason !== null;
    };
    const snapshot = (): StorageInventoryResult => {
      // Also cover cancellation/deadline during the final operation or EOF/close.
      stop();
      return { mode: "preview", generatedAtMs: nowMs,
        status: stopReason !== null || issues.length > 0 ? "partial" : "complete", stopReason,
        limits, visitedEntries,
        files: files.map(file => ({ ...file, decision: { ...file.decision }, retention: file.retention === null ? null : { ...file.retention } })),
        issues: issues.map(issue => ({ ...issue })), totals: { ...totals } };
    };
    if (stop() || roots.length === 0 || targets?.length === 0) return snapshot();
    if (active !== null) {
      for (const root of roots) issues.push({ rootId: root.id, path: "", reason: "excluded", detail: "scan_capacity" });
      return snapshot();
    }
    const lease: StorageScanLease = { phase: StorageScanPhase.Running };
    active = lease;
    const issue = (rootId: string, path: string, reason: StorageInventoryIssueReason, detail?: string): void => {
      issues.push({ rootId, path, reason, ...(detail === undefined ? {} : { detail }) });
    };
    const excluded = (rootId: string, path: string): boolean => {
      const match = exclusions.find(e => e.rootId === rootId && (e.path === "" || path === e.path || path.startsWith(`${e.path}/`)));
      if (match === undefined) return false;
      issue(rootId, path, "excluded", match.reason);
      return true;
    };
    const visit = async (root: StorageInventoryRoot, path: string, depth: number): Promise<void> => {
      if (stop() || excluded(root.id, path)) return;
      const absolute = path === "" ? root.path : join(root.path, ...path.split("/"));
      try {
        if (!contains(root.path, absolute)) { issue(root.id, path, "linked_path"); return; }
        const safe = await unlinkedPath(absolute, stop, filesystem);
        if (safe === null) return;
        if (!safe) { issue(root.id, path, "linked_path"); return; }
        if (stop()) return;
        const stat = await filesystem.lstat(absolute);
        if (stop()) return;
        if (stat.isSymbolicLink()) { issue(root.id, path, "linked_path"); return; }
        if (stat.isDirectory()) {
          if (depth >= limits.maxDepth) { issue(root.id, path, "depth_limit"); return; }
          // Streaming iteration avoids allocating an unbounded directory listing.
          const directory = await filesystem.opendir(absolute);
          if (stop()) { await directory.close(); return; }
          for await (const entry of directory) {
            if (stop()) break;
            if (visitedEntries >= limits.maxEntries) { stopReason = "entry_limit"; break; }
            visitedEntries++;
            const child = path === "" ? entry.name : `${path}/${entry.name}`;
            if (!storageRelativePath(child)) { issue(root.id, path, "unsupported_type"); continue; }
            await visit(root, child, depth + 1);
          }
          return;
        }
        if (!stat.isFile()) { issue(root.id, path, "unsupported_type"); return; }
        // Links can point at another tenant's data even under a protected producer.
        // Reject before recording size, timestamps, classification or any totals.
        if (stat.nlink !== 1) { issue(root.id, path, "linked_path"); return; }
        const producer = options.registry.classify(root.id, path);
        const classification = producer?.classification ?? StorageClassification.Unknown;
        const sizeBytes = Number.isSafeInteger(stat.size) && stat.size >= 0 ? stat.size : null;
        const modifiedAtMs = Number.isFinite(stat.mtimeMs) && stat.mtimeMs >= 0 && stat.mtimeMs <= nowMs ? stat.mtimeMs : null;
        const ageMs = modifiedAtMs === null ? null : nowMs - modifiedAtMs;
        let decision: StoragePreviewDecision;
        if (producer === undefined) decision = { kind: "protected", reason: "unknown_producer" };
        else if (classification === StorageClassification.Persistent || classification === StorageClassification.Sensitive) {
          decision = { kind: "protected", reason: "protected_classification" };
        } else if (producer.retention.kind === "keep") decision = { kind: "protected", reason: "keep_policy" };
        else if (sizeBytes === null || ageMs === null
          || !Number.isSafeInteger(totals.candidateBytes + sizeBytes)) decision = { kind: "protected", reason: "invalid_metadata" };
        else if (ageMs > producer.retention.maxAgeMs) decision = { kind: "candidate", reason: "retention_expired" };
        else decision = { kind: "protected", reason: "within_retention" };
        files.push({ rootId: root.id, path, producerId: producer?.id ?? null, classification, sizeBytes, modifiedAtMs, ageMs,
          retention: producer?.retention ?? null, decision });
        if (totals.observedBytes !== null) {
          totals.observedBytes = sizeBytes !== null && Number.isSafeInteger(totals.observedBytes + sizeBytes)
            ? totals.observedBytes + sizeBytes : null;
        }
        if (decision.kind === "candidate") { totals.candidateFiles++; totals.candidateBytes += sizeBytes!; }
        else totals.protectedFiles++;
      } catch (error) {
        issue(root.id, path, path === "" && errorCode(error) === "ENOENT" ? "missing_root" : "unreadable");
      }
    };
    const walk = async (): Promise<void> => {
      stop();
      for (const root of roots) {
        if (stop()) break;
        const selected = targets?.filter(target => target.rootId === root.id);
        if (selected !== undefined && selected.length === 0) continue;
        const absolute = resolve(root.path);
        const overlaps = roots.some(other => {
          if (other.id === root.id) return false;
          if (targets === undefined) return contains(resolve(other.path).toLowerCase(), absolute.toLowerCase())
            || contains(absolute.toLowerCase(), resolve(other.path).toLowerCase());
          const otherTargets = targets.filter(target => target.rootId === other.id);
          return selected!.some(target => otherTargets.some(otherTarget => {
            const region = resolve(absolute, ...target.path.split("/"));
            const otherRegion = resolve(other.path, ...otherTarget.path.split("/"));
            return contains(region.toLowerCase(), otherRegion.toLowerCase()) || contains(otherRegion.toLowerCase(), region.toLowerCase());
          }));
        });
        // Reject drive/filesystem roots, network shares, relative roots and overlaps.
        if (!isAbsolute(root.path) || absolute === parse(absolute).root
          || root.path.split(String.fromCharCode(92)).join("/").startsWith("//")
          || root.path.includes(String.fromCharCode(0)) || overlaps) {
          issue(root.id, "", "unsafe_root"); continue;
        }
        try {
          const safe = await unlinkedPath(absolute, stop, filesystem);
          if (safe === null) break;
          if (!safe) { issue(root.id, "", "linked_path"); continue; }
          if (!(await filesystem.lstat(absolute)).isDirectory()) { issue(root.id, "", "unsafe_root"); continue; }
        } catch (error) {
          issue(root.id, "", errorCode(error) === "ENOENT" ? "missing_root" : "unreadable"); continue;
        }
        const validated = { id: root.id, path: absolute };
        if (selected === undefined) await visit(validated, "", 0);
        else for (const target of selected) {
          if (stop()) break;
          if (visitedEntries >= limits.maxEntries) { stopReason = "entry_limit"; break; }
          visitedEntries++;
          await visit(validated, target.path, target.path === "" ? 0 : target.path.split("/").length);
        }
      }
    };
    let interrupt: (reason: "time_limit" | "cancelled") => void = () => undefined;
    const interrupted = new Promise<void>(resolve => {
      interrupt = reason => {
        if (reason === "cancelled" || stopReason === null) stopReason = reason;
        lease.phase = StorageScanPhase.Draining;
        resolve();
      };
    });
    const onAbort = (): void => interrupt("cancelled");
    const timer = setTimeout(() => interrupt("time_limit"), Math.max(0, limits.maxDurationMs - (performance.now() - started)));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    // A caller timeout never frees capacity early. Late failure is handled by the
    // race, while the slot remains held through all pending I/O and iterator close.
    const worker = walk().finally(() => { if (active === lease) active = null; });
    try { await Promise.race([worker, interrupted]); }
    finally { clearTimeout(timer); options.signal?.removeEventListener("abort", onAbort); }
    return snapshot();
  };
}

/** Process-wide production reader: metadata only, bounded concurrency, no result reuse. */
export const inventoryStorage = createStorageInventoryReader({ lstat, realpath, opendir });
