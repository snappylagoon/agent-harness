import type { DocumentKind } from "@agent-harness/core";
import type { DocumentKeySummary, DocumentVersion, DocumentVersionSummary } from "../records";

export type VersionPrunePolicy = {
  readonly keep: number;
  readonly maxAgeMs: number;
  readonly now: Date;
  readonly kind?: DocumentKind;
  readonly key?: string;
};

export type VersionPruneResult = { readonly versions: number; readonly blobs: number };

export interface IDocumentVersionRepository {
  append(v: DocumentVersion, blobs?: Readonly<Record<string, string>>, options?: { readonly maxAttempts?: number }): Promise<DocumentVersion | null>;

  latest(kind: DocumentKind, key: string): Promise<DocumentVersion | null>;

  get(kind: DocumentKind, key: string, version: number): Promise<DocumentVersion | null>;

  list(kind: DocumentKind, key: string, options: { readonly limit: number; readonly cursor?: number }): Promise<readonly DocumentVersionSummary[]>;

  keys(kind: DocumentKind, options: { readonly prefix?: string; readonly limit: number; readonly cursor?: string }): Promise<readonly DocumentKeySummary[]>;

  purgeContent(kind: DocumentKind, key: string, version: number): Promise<boolean>;

  prune(policy: VersionPrunePolicy): Promise<VersionPruneResult>;

  putBlob(hash: string, text: string): Promise<void>;

  getBlobs(hashes: readonly string[]): Promise<Readonly<Record<string, string>>>;
}
