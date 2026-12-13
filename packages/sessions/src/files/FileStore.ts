/**
 * The file store port (docs/specs/FILES_AND_INGESTION_PLAN.md, Part A): where the bytes of attachments live.
 *
 * - **Content-addressed, per tenant.** A blob is named by its SHA-256 inside its tenant: putting the same bytes twice for one
 *   tenant stores them once (`existed: true` the second time). The `key` a put returns is the only handle: `get`, `head`, `delete`
 *   and `presign` take it back with the tenant, and an adapter never serves a key under another tenant than the one that put it.
 * - **The store knows nothing of sessions.** Which session a file belongs to, who may read it and when it is deleted are the
 *   `session_files` rows (`ISessionFiles`); the store only keeps bytes.
 * - **Streams or bytes in, a stream out.** An adapter may buffer up to `maxBytes` (default `DEFAULT_FILE_MAX_BYTES`).
 */

/** The most one file may hold unless a limit says less: the inline ceiling of the message model (`MAX_INLINE_FILE_BYTES`). */
export const DEFAULT_FILE_MAX_BYTES = 32 * 1024 * 1024;

/** A byte range of a blob: `start` inclusive, `end` exclusive (to the end of the blob when left out). */
export interface IFileRange {
  readonly start: number;
  readonly end?: number;
}

export interface IFilePutInput {
  readonly tenant: string;
  readonly data: Uint8Array | ReadableStream<Uint8Array>;
  /** The SHA-256 (lower-case hex) the caller expects: a different one refuses the put (`hash_mismatch`). */
  readonly sha256?: string;
  /** Refuse (`too_large`) when the data is longer than this (default `DEFAULT_FILE_MAX_BYTES`). */
  readonly maxBytes?: number;
}

export interface IStoredBlob {
  /** The handle: it names the tenant's blob and is the same for the same bytes. Opaque to callers. */
  readonly key: string;
  /** SHA-256 of the bytes, lower-case hex. */
  readonly sha256: string;
  readonly bytes: number;
  /** Whether the tenant already had this blob (the put stored nothing new). */
  readonly existed: boolean;
}

export interface IFileStore {
  /** Which adapter this is: `local`, `s3`, `memory`. */
  readonly kind: string;
  /** Store the bytes under the tenant. Idempotent for the same bytes. */
  put(input: IFilePutInput): Promise<IStoredBlob>;
  /** The blob (or a range of it) as a stream, or null when the tenant has no such key. */
  get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null>;
  /** The size of the blob, or null when the tenant has no such key. */
  head(tenant: string, key: string): Promise<{ readonly bytes: number } | null>;
  /** Remove the blob. Whether there was one. Deleting what is not there is not an error. */
  delete(tenant: string, key: string): Promise<boolean>;
  /** A time-limited URL for the blob, or null when the adapter cannot make one (local, memory) or the key is not there. */
  presign(tenant: string, key: string, options: { readonly expiresSeconds: number }): Promise<string | null>;
}

export type FileStoreErrorCode = "too_large" | "hash_mismatch" | "invalid_tenant" | "invalid_key" | "store_failed";

/** A refusal or failure of a file store, with a code a caller can switch on. */
export class FileStoreError extends Error {
  constructor(
    readonly code: FileStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FileStoreError";
  }
}
