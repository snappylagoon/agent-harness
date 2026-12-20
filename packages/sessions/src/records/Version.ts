import { newId } from "@agent-harness/core";
import type { DocumentKind, VersionSource } from "@agent-harness/core";
import type { Init } from "./Init";

export type DocumentVersion = {
  id: string;
  kind: DocumentKind;
  key: string;
  version: number;
  content: Record<string, unknown> | null;
  contentHash: string;
  parentVersion: number | null;
  restoredFrom: number | null;
  renamedFrom: string | null;
  redacted: boolean;
  purged: boolean;
  author: string | null;
  source: VersionSource;
  note: string | null;
  createdAt: Date | null;
};

export type DocumentVersionSummary = Omit<DocumentVersion, "content">;

export type DocumentKeySummary = {
  key: string;
  latestVersion: number;
  deleted: boolean;
  updatedAt: Date;
};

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
