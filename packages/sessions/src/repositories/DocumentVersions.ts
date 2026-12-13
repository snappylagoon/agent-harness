import type { DocumentKind } from "@agent-harness/core";
import type { DocumentKeySummary, DocumentVersion, DocumentVersionSummary } from "../records";

/** What `prune` keeps (decision 18): per key the newest `keep` and anything younger than `maxAgeMs`, and always the latest. */
export type VersionPrunePolicy = {
  readonly keep: number;
  readonly maxAgeMs: number;
  readonly now: Date;
  /** Only this key (the inline prune after an append); both or none. */
  readonly kind?: DocumentKind;
  readonly key?: string;
};

export type VersionPruneResult = { readonly versions: number; readonly blobs: number };

/**
 * `IDocumentVersionRepository`: the append-only history of the file-backed documents (`records/Version.ts`), and the blobs that
 * hold their large texts once by hash. Host-wide: no tenant. The unique index `(kind, key, version)` holds one row per version.
 */
export interface IDocumentVersionRepository {
  /**
   * Append `v` as the next version of its (kind, key), in the caller's unit: the blobs are stored (idempotent), the latest is read,
   * and the row is inserted as `latest + 1` with `parentVersion` set to the latest (the caller's `version` is ignored). Returns the
   * stored row, or null when the latest has the same `contentHash` (nothing is written). An insert that loses a race for the
   * version number (the unique index) is not an error: the latest is read again and the append retried, at most `maxAttempts`
   * times (default 5), then it throws.
   */
  append(v: DocumentVersion, blobs?: Readonly<Record<string, string>>, options?: { readonly maxAttempts?: number }): Promise<DocumentVersion | null>;

  /** The newest version of the document, content included, or null. */
  latest(kind: DocumentKind, key: string): Promise<DocumentVersion | null>;

  get(kind: DocumentKind, key: string, version: number): Promise<DocumentVersion | null>;

  /** Versions newest first, without `content`; `cursor` is the last version of the previous page (the next page is older). */
  list(kind: DocumentKind, key: string, options: { readonly limit: number; readonly cursor?: number }): Promise<readonly DocumentVersionSummary[]>;

  /** The keys of a kind in key order, with their latest version; `cursor` is the last key of the previous page. */
  keys(kind: DocumentKind, options: { readonly prefix?: string; readonly limit: number; readonly cursor?: string }): Promise<readonly DocumentKeySummary[]>;

  /** Delete a version's content (null, `purged` true). False when it does not exist or is the latest (never purged). */
  purgeContent(kind: DocumentKind, key: string, version: number): Promise<boolean>;

  /** Apply the retention policy, then delete the blobs no remaining version references. */
  prune(policy: VersionPrunePolicy): Promise<VersionPruneResult>;

  /** Store a text by its hash; a hash already stored is left as it is. */
  putBlob(hash: string, text: string): Promise<void>;

  /** The texts of the hashes that exist, by hash. */
  getBlobs(hashes: readonly string[]): Promise<Readonly<Record<string, string>>>;
}
