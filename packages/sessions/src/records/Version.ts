import { newId } from "@agent-harness/core";
import type { DocumentKind, VersionSource } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * One version of a file-backed document (an agent, a prompt, a skill, an MCP server): its full content, kept beside the file as
 * history (`document_versions`). Host-wide: there is no tenant. `content` is null for a tombstone (the document was deleted) and
 * after a purge; text over 4 KiB inside it is held once by hash in `document_blobs`.
 */
export type DocumentVersion = {
  id: string;
  kind: DocumentKind;
  /** The document's key within its kind (`user:reviewer`, `op_summarize`, a skill name, a server id). */
  key: string;
  /** 1.. per (kind, key): the revision number in this host's history. */
  version: number;
  content: Record<string, unknown> | null;
  /** The hash of the fully inlined content: equal to the latest's, an append is a no-op. */
  contentHash: string;
  /** The version this was edited from. */
  parentVersion: number | null;
  /** The version a restore copied. */
  restoredFrom: number | null;
  /** The old key after a slug rename. */
  renamedFrom: string | null;
  /** The content holds a redacted value: it cannot be restored. */
  redacted: boolean;
  /** The content was hard-deleted. */
  purged: boolean;
  author: string | null;
  source: VersionSource;
  note: string | null;
  createdAt: Date | null;
};

/** A version without its content: what a list returns. */
export type DocumentVersionSummary = Omit<DocumentVersion, "content">;

/** A key of a kind, as a key list shows it. */
export type DocumentKeySummary = {
  key: string;
  latestVersion: number;
  /** The latest version is a tombstone. */
  deleted: boolean;
  updatedAt: Date;
};

/** A text kept once by its hash (`document_blobs`). */
export type DocumentBlob = {
  hash: string;
  text: string;
  createdAt: Date | null;
};

export function newDocumentVersion(
  init: Init<DocumentVersion, "kind" | "key" | "contentHash" | "source">,
): DocumentVersion {
  return {
    id: newId(),
    version: 0,
    content: null,
    parentVersion: null,
    restoredFrom: null,
    renamedFrom: null,
    redacted: false,
    purged: false,
    author: null,
    note: null,
    createdAt: null,
    ...init,
  };
}

export function newDocumentBlob(init: Init<DocumentBlob, "hash" | "text">): DocumentBlob {
  return { createdAt: null, ...init };
}
