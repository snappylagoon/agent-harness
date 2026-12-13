import type { FileIngestState, SessionFile, SessionFileBlob } from "../records";
import type { ClaimLease } from "./Embeddings";

/** What a write of a file's ingestion state sets; a field left out is not touched. */
export type IngestPatch = Partial<
  Pick<SessionFile, "ingestState" | "ingestAttempts" | "ingestError" | "ingestedAt" | "extractor" | "extractorVersion" | "unitCount" | "ingestClaimedBy" | "ingestClaimedUntil">
>;

/** The files of a tenant by ingestion state, and the failed or unsupported ones by their error code. */
export type IngestCounts = {
  readonly byState: Readonly<Record<FileIngestState, number>>;
  readonly byError: Readonly<Record<string, number>>;
};

/**
 * `ISessionFiles`: the metadata of the attachments of a session (`SessionFile`), one row each.
 *
 * It only stores. Whether the caller may see the session is the service's check, made first; nothing here filters by
 * owner. The blobs are the file store's: a method that may leave one unreferenced returns its handle, so the caller deletes
 * the blob after the commit.
 */
export interface ISessionFiles {
  add(file: SessionFile): Promise<void>;

  get(id: string): Promise<SessionFile | null>;

  /** The session's files, oldest first (ties by id). Removed ones only with `includeDeleted`. */
  listBySession(sessionId: string, options?: { readonly includeDeleted?: boolean }): Promise<SessionFile[]>;

  /** The live files of the session. */
  countBySession(sessionId: string): Promise<number>;

  /** A message now references the file. */
  setMessage(id: string, messageId: string): Promise<void>;

  /** Remove the file: the row stays, with `deletedAt`, and no longer counts as a reference. */
  markDeleted(id: string, at: Date): Promise<void>;

  /** The live rows of the tenant that reference the blob with this hash: 0 means nothing needs it. */
  countRefs(tenant: string, sha256: string): Promise<number>;

  /**
   * Remove every row of the session, and return the blobs that no live row of their tenant references any more (each
   * once), for the caller to delete after the commit.
   */
  deleteForSession(sessionId: string): Promise<SessionFileBlob[]>;

  /** At most `limit` blobs that no live row references (every row of them is removed): for a garbage collector. */
  unreferenced(limit: number): Promise<SessionFileBlob[]>;

  /**
   * Remove the rows (removed ones, whatever the session) of the blob `storeKey` of the tenant, once the blob itself is gone from
   * the file store; refused (0) while a live row of the tenant still references the blob. How many rows it removed.
   */
  purgeByBlob(tenant: string, storeKey: string): Promise<number>;

  // ── the extraction job (docs/FILES.md, "Ingestion"): the embedder's pattern, on the file's own row ────────────────────────

  /**
   * Take the oldest live files waiting for extraction, at most `limit`, and claim them for `lease` (state `extracting`, who and until
   * when), in the caller's unit: the caller ends the unit and keeps them. A file whose lease ran out (its worker is gone) was tried
   * once more (attempts + 1) and is waiting again; a waiting file tried `maxAttempts` times is given up on first (`failed`), so none
   * stays waiting for ever. Where the store can lock (PostgreSQL) the rows are locked and skipped by another claim (`SKIP LOCKED`).
   */
  claimIngest(limit: number, maxAttempts: number, lease: ClaimLease): Promise<SessionFile[]>;

  /**
   * These files read again under their row locks, in id order, skipping one another unit holds (PostgreSQL; SQLite: a plain read): the
   * ones that still exist. What a write of units checks first: a file that is gone, deleted or claimed by another is not the one
   * that was extracted.
   */
  lockIngest(ids: readonly string[]): Promise<SessionFile[]>;

  /** Set the fields of `patch` on the file. */
  setIngest(id: string, patch: IngestPatch): Promise<void>;

  /**
   * One failed try: attempts + 1, the error kept, the claim let go, and the file `failed` when the attempts reach `maxAttempts`
   * (otherwise waiting again). The file as it is now, or null when it is gone.
   */
  recordIngestFailure(id: string, error: string, maxAttempts: number): Promise<SessionFile | null>;

  /** Let go of every file `by` still holds (the pass is over): they wait again, and are retaken at the next pass. */
  releaseIngest(by: string): Promise<void>;

  /** The tenant's live files by ingestion state, and the failed or unsupported ones by error code. */
  ingestCounts(tenant: string): Promise<IngestCounts>;
}
