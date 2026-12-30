import { TOOL_OUTPUT_KEEP_MS } from "./ToolOutput";

/** Host-owned metadata only. Registration never grants filesystem access. */
export const StorageClassification = {
  Transient: "transient", Cache: "cache", Diagnostic: "diagnostic",
  Persistent: "persistent", Sensitive: "sensitive", Unknown: "unknown",
} as const;
export type StorageClassification = typeof StorageClassification[keyof typeof StorageClassification];
export type StorageRetention =
  | { readonly kind: "keep"; readonly reason: string }
  | { readonly kind: "age"; readonly maxAgeMs: number };

export interface StorageProducer {
  readonly id: string;
  readonly label: string;
  /** Logical root id supplied by the host, never an absolute path. */
  readonly rootId: string;
  /** Slash-separated relative directory, or empty for the supplied root. */
  readonly prefix: string;
  readonly classification: Exclude<StorageClassification, "unknown">;
  readonly retention: StorageRetention;
  /** Optional file shape relative to prefix. Nonmatching files remain unknown. */
  readonly fileDepth?: number;
  readonly suffix?: string;
  readonly fileNamePrefix?: string;
}

export function storageRelativePath(value: string, allowEmpty = false): boolean {
  return (allowEmpty && value === "") || (value.length > 0 && !value.includes("\\")
    && !value.includes(":") && !value.includes("\0")
    && value.split("/").every(part => part !== "" && part !== "." && part !== ".."));
}

export interface StorageProducerRegistry {
  readonly producers: readonly StorageProducer[];
  classify(rootId: string, relativePath: string): StorageProducer | undefined;
}

/** Snapshot and validate once; overlapping ownership is rejected, never guessed. */
export function createStorageProducerRegistry(input: readonly StorageProducer[]): StorageProducerRegistry {
  if (input.length > 128) throw new Error("At most 128 storage producers are supported");
  const ids = new Set<string>();
  const producers = input.map(p => {
    if (!/^[a-z][a-z0-9_-]*$/.test(p.id) || !/^[a-z][a-z0-9_-]*$/.test(p.rootId)
      || ids.has(p.id) || !p.label.trim() || !storageRelativePath(p.prefix, true)
      || !Object.values(StorageClassification).includes(p.classification) || p.classification === ("unknown" as StorageClassification)
      || (p.fileNamePrefix !== undefined && !storageRelativePath(p.fileNamePrefix))
      || (p.fileDepth !== undefined && (!Number.isInteger(p.fileDepth) || p.fileDepth < 1 || p.fileDepth > 64))
      || (p.suffix !== undefined && (!p.suffix || p.suffix.includes("/") || p.suffix.includes(String.fromCharCode(92)) || p.suffix.includes(String.fromCharCode(0))))) {
      throw new Error(`Invalid storage producer: ${p.id}`);
    }
    if (p.retention.kind === "age") {
      if (!Number.isSafeInteger(p.retention.maxAgeMs) || p.retention.maxAgeMs < 0) throw new Error(`Invalid retention: ${p.id}`);
    } else if (p.retention.kind !== "keep" || !p.retention.reason.trim()) {
      throw new Error(`Invalid retention: ${p.id}`);
    }
    ids.add(p.id);
    return Object.freeze({ ...p, retention: Object.freeze({ ...p.retention }) });
  });
  for (let i = 0; i < producers.length; i++) {
    for (const other of producers.slice(i + 1)) {
      const p = producers[i]!;
      const prefix = p.prefix.toLowerCase();
      const otherPrefix = other.prefix.toLowerCase();
      if (p.rootId === other.rootId && (prefix === otherPrefix || prefix === "" || otherPrefix === ""
        || prefix.startsWith(`${otherPrefix}/`) || otherPrefix.startsWith(`${prefix}/`))) {
        throw new Error(`Overlapping storage producers: ${p.id}, ${other.id}`);
      }
    }
  }
  return Object.freeze({
    producers: Object.freeze(producers),
    classify(rootId: string, relativePath: string): StorageProducer | undefined {
      if (!storageRelativePath(relativePath)) return undefined;
      return producers.find(p => {
        if (p.rootId !== rootId) return false;
        const local = p.prefix === "" ? relativePath
          : relativePath.startsWith(`${p.prefix}/`) ? relativePath.slice(p.prefix.length + 1) : undefined;
        return local !== undefined && (p.fileDepth === undefined || local.split("/").length === p.fileDepth)
          && (p.suffix === undefined || local.endsWith(p.suffix))
          && (p.fileNamePrefix === undefined || local.split("/").at(-1)!.startsWith(p.fileNamePrefix));
      });
    },
  });
}

/** Explicit opt-in catalogue for a host data root. No roots are discovered. */
export function hostStorageProducers(rootId = "data"): readonly StorageProducer[] {
  return [
    { id: "tool_output", label: "Tool output spills", rootId, prefix: "tool-output",
      classification: StorageClassification.Transient, fileDepth: 2, fileNamePrefix: "bash-", suffix: ".txt",
      retention: { kind: "age", maxAgeMs: TOOL_OUTPUT_KEEP_MS } },
    { id: "speech_models", label: "Speech model library", rootId, prefix: "speech/models",
      classification: StorageClassification.Persistent,
      retention: { kind: "keep", reason: "Managed by the speech model library" } },
  ];
}

/** Root-local descriptors; a host adapter must prove each concrete root and selection. */
export function protectedStorageProducer(
  id: "host_diagnostics" | "session_jsonl" | "provenance" | "checkpoint_cache", rootId: string = id,
): StorageProducer {
  const classification = id === "host_diagnostics" ? StorageClassification.Diagnostic : StorageClassification.Sensitive;
  return { id, label: id, rootId, prefix: "", classification,
    retention: { kind: "keep", reason: "Owner-managed protected data; inventory never authorizes removal" } };
}
