
export const DEFAULT_FILE_MAX_BYTES = 32 * 1024 * 1024;

export interface IFileRange {
  readonly start: number;
  readonly end?: number;
}

export interface BlobCleanupProof {
  readonly backendIdentity: string;
  readonly authorityId: string;
  readonly generationId: string;
  readonly objectId: string;
}
export type OwnedBlobDeleteResult = { readonly kind: "deleted"; readonly deleted: boolean } | { readonly kind: "retained"; readonly reason: string };

export interface IFilePutInput {
  readonly tenant: string;
  readonly data: Uint8Array | ReadableStream<Uint8Array>;
  readonly sha256?: string;
  readonly maxBytes?: number;
  readonly cleanupOwnership?: { readonly authorityId: string; readonly generationId: string };
}

export interface IStoredBlob {
  readonly key: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly existed: boolean;
  readonly cleanupProof?: BlobCleanupProof;
}

export interface IFileStore {
  readonly kind: string;
  /** Stable nonsecret physical namespace identity; absent means cleanup is unverified. */
  cleanupIdentity?(create?: boolean): Promise<string | null>;
  /** True only when a rejected delete proves no remote/native delete can finish later. */
  cleanupFailureSettled?(error: unknown): boolean;
  cleanupWriteFailureSettled?(error: unknown): boolean;
  /** Must atomically fence ALL writers and delete only this exact owned object.
   * Identity/stat/hash checks followed by unconditional delete do not qualify. */
  deleteOwned?(tenant: string, key: string, proof: BlobCleanupProof): Promise<OwnedBlobDeleteResult>;
  put(input: IFilePutInput): Promise<IStoredBlob>;
  get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null>;
  head(tenant: string, key: string): Promise<{ readonly bytes: number } | null>;
  delete(tenant: string, key: string): Promise<boolean>;
  presign(tenant: string, key: string, options: { readonly expiresSeconds: number }): Promise<string | null>;
}

export type FileStoreErrorCode = "too_large" | "hash_mismatch" | "invalid_tenant" | "invalid_key" | "store_failed";

export class FileStoreError extends Error {
  constructor(
    readonly code: FileStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "FileStoreError";
  }
}
