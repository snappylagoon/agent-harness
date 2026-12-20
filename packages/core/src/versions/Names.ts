
export { DOCUMENT_KINDS, VERSION_SOURCES } from "@agent-harness/protocol";
export type { DocumentKind, VersionSource } from "@agent-harness/protocol";
export { diffDocuments } from "@agent-harness/protocol";
export type { DocumentDiff } from "@agent-harness/protocol";

export const VERSION_LIMITS = {
  contentBytes: 256 * 1024,
  skillBytes: 1024 * 1024,
  blobThresholdBytes: 4096,
  noteChars: 500,
} as const;

export const VERSION_RETENTION = { keep: 100, maxAgeDays: 90 } as const;

export const VERSION_CONFIG_KEYS = { keep: "versions.keep", maxAgeDays: "versions.max_age_days" } as const;

export const REDACTED = "<redacted>";

export const MCP_HEADER_ALLOWLIST = ["Accept", "Content-Type", "User-Agent", "Accept-Language", "MCP-Protocol-Version"] as const;
