import { DEFAULT_FILE_MAX_BYTES, FileStoreError } from "./FileStore";
import type { IFilePutInput, IFileRange, IFileStore, IStoredBlob } from "./FileStore";
import { blobKey, clampRange, collect, hashOfKey, limitOf } from "./Layout";

export interface S3FileStoreOptions {
  readonly bucket: string;
  /** The endpoint of an S3 compatible service (MinIO, R2); left out for Amazon S3. */
  readonly endpoint?: string;
  readonly region?: string;
  readonly accessKeyId?: string;
  readonly secretAccessKey?: string;
  /**
   * The credentials, read when the store is first used (and kept): for a reference to a secret that is resolved late
   * (`secret:file:...`). A value in `accessKeyId` or `secretAccessKey` wins over it. Nothing here is logged.
   */
  readonly credentials?: () => Promise<{ readonly accessKeyId?: string; readonly secretAccessKey?: string }>;
  /** A key prefix inside the bucket (default none): blobs are `<prefix><tenant>/<aa>/<bb>/<sha256>`. */
  readonly prefix?: string;
}

function notFound(error: unknown): boolean {
  const e = error as { code?: string; name?: string; status?: number };
  return e.code === "NoSuchKey" || e.code === "ENOENT" || e.code === "NotFound" || e.name === "NoSuchKey" || e.name === "NotFound" || e.status === 404;
}

function failed(action: string, error: unknown): FileStoreError {
  const failure = new FileStoreError("store_failed", `s3 ${action} failed: ${(error as Error).message}`);
  (failure as { cause?: unknown }).cause = error;
  return failure;
}

/**
 * Blobs in an S3 compatible bucket, through Bun's native S3 client. S3 needs the object name before the upload and the name is the
 * hash, so a put reads the data into memory (up to `maxBytes`), hashes it, then uploads (a stat first tells `existed`).
 */
export class S3FileStore implements IFileStore {
  readonly kind = "s3";
  private built: Promise<Bun.S3Client> | undefined;
  private readonly prefix: string;

  constructor(readonly options: S3FileStoreOptions) {
    this.prefix = options.prefix ?? "";
  }

  /** The client, built on first use (credentials by reference are read then). A failure to read them is not kept: the next call tries again. */
  private client(): Promise<Bun.S3Client> {
    this.built ??= this.build().catch((error: unknown) => {
      this.built = undefined;
      throw error;
    });
    return this.built;
  }

  private async build(): Promise<Bun.S3Client> {
    const options = this.options;
    const late = options.credentials === undefined ? {} : await options.credentials();
    const accessKeyId = options.accessKeyId ?? late.accessKeyId;
    const secretAccessKey = options.secretAccessKey ?? late.secretAccessKey;
    return new Bun.S3Client({
      bucket: options.bucket,
      ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
      ...(options.region === undefined ? {} : { region: options.region }),
      ...(accessKeyId === undefined ? {} : { accessKeyId }),
      ...(secretAccessKey === undefined ? {} : { secretAccessKey }),
    });
  }

  private name(key: string): string {
    return `${this.prefix}${key}`;
  }

  private async size(name: string): Promise<number | null> {
    try {
      return (await (await this.client()).file(name).stat()).size;
    } catch (error) {
      if (notFound(error)) {
        return null;
      }
      throw failed("stat", error);
    }
  }

  async put(input: IFilePutInput): Promise<IStoredBlob> {
    blobKey(input.tenant, "0".repeat(64));
    const { data, sha256, bytes } = await collect(input, limitOf(input, DEFAULT_FILE_MAX_BYTES));
    const key = blobKey(input.tenant, sha256);
    if ((await this.size(this.name(key))) !== null) {
      return { key, sha256, bytes, existed: true };
    }
    try {
      await (await this.client()).write(this.name(key), data);
    } catch (error) {
      throw failed("put", error);
    }
    return { key, sha256, bytes, existed: false };
  }

  async get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null> {
    hashOfKey(tenant, key);
    const name = this.name(key);
    const size = await this.size(name);
    if (size === null) {
      return null;
    }
    const { start, end } = clampRange(range, size);
    if (start === 0 && end === size) {
      return (await this.client()).file(name).stream();
    }
    if (start === end) {
      return new Blob([]).stream();
    }
    return (await this.client()).file(name).slice(start, end).stream();
  }

  async head(tenant: string, key: string): Promise<{ readonly bytes: number } | null> {
    hashOfKey(tenant, key);
    const size = await this.size(this.name(key));
    return size === null ? null : { bytes: size };
  }

  async delete(tenant: string, key: string): Promise<boolean> {
    hashOfKey(tenant, key);
    const name = this.name(key);
    if ((await this.size(name)) === null) {
      return false;
    }
    try {
      await (await this.client()).delete(name);
    } catch (error) {
      if (notFound(error)) {
        return false;
      }
      throw failed("delete", error);
    }
    return true;
  }

  async presign(tenant: string, key: string, options: { readonly expiresSeconds: number }): Promise<string | null> {
    hashOfKey(tenant, key);
    const name = this.name(key);
    if ((await this.size(name)) === null) {
      return null;
    }
    try {
      return (await this.client()).presign(name, { expiresIn: options.expiresSeconds, method: "GET" });
    } catch (error) {
      throw failed("presign", error);
    }
  }
}
