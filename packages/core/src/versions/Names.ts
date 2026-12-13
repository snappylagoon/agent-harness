// Version history: the shared names and limits. The kinds and sources are the protocol's; the limits, the retention default, the config keys and the
// redaction marker have one home here.

export { DOCUMENT_KINDS, VERSION_SOURCES } from "@agent-harness/protocol";
export type { DocumentKind, VersionSource } from "@agent-harness/protocol";
export { diffDocuments } from "@agent-harness/protocol";
export type { DocumentDiff } from "@agent-harness/protocol";

export const VERSION_LIMITS = {
  /** The most a stored document may weigh. */
  contentBytes: 256 * 1024,
  /** The most a skill (its files together) may weigh. */
  skillBytes: 1024 * 1024,
  /** A file at or over this size is kept as a blob, the document holds its hash. */
  blobThresholdBytes: 4096,
  /** The longest note a version may carry. */
  noteChars: 500,
} as const;

export const VERSION_RETENTION = { keep: 100, maxAgeDays: 90 } as const;

export const VERSION_CONFIG_KEYS = { keep: "versions.keep", maxAgeDays: "versions.max_age_days" } as const;

/** What stands where a secret value was. */
export const REDACTED = "<redacted>";

/** The only MCP headers whose value is stored as written (compared in lower case). */
export const MCP_HEADER_ALLOWLIST = ["Accept", "Content-Type", "User-Agent", "Accept-Language", "MCP-Protocol-Version"] as const;
