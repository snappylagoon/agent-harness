
export const DEFAULT_FILE_MAX_BYTES = 32 * 1024 * 1024;

export interface IFileRange {
  readonly start: number;
  readonly end?: number;
}

export interface IFilePutInput {
  readonly tenant: string;
  readonly data: Uint8Array | ReadableStream<Uint8Array>;
  readonly sha256?: string;
  readonly maxBytes?: number;
}

export interface IStoredBlob {
  readonly key: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly existed: boolean;
}

export interface IFileStore {
  readonly kind: string;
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
