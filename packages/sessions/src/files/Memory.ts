import { DEFAULT_FILE_MAX_BYTES } from "./FileStore";
import type { IFilePutInput, IFileRange, IFileStore, IStoredBlob } from "./FileStore";
import { blobKey, clampRange, collect, hashOfKey, limitOf, streamOf } from "./Layout";

/** Blobs in memory, for tests and throwaway hosts: one map of hash to bytes per tenant. */
export class MemoryFileStore implements IFileStore {
  readonly kind = "memory";
  private readonly tenants = new Map<string, Map<string, Uint8Array>>();

  async put(input: IFilePutInput): Promise<IStoredBlob> {
    blobKey(input.tenant, "0".repeat(64));
    const { data, sha256, bytes } = await collect(input, limitOf(input, DEFAULT_FILE_MAX_BYTES));
    let blobs = this.tenants.get(input.tenant);
    if (blobs === undefined) {
      blobs = new Map();
      this.tenants.set(input.tenant, blobs);
    }
    const existed = blobs.has(sha256);
    if (!existed) {
      blobs.set(sha256, data);
    }
    return { key: blobKey(input.tenant, sha256), sha256, bytes, existed };
  }

  async get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null> {
    const sha256 = hashOfKey(tenant, key);
    const data = this.tenants.get(tenant)?.get(sha256);
    if (data === undefined) {
      return null;
    }
    const { start, end } = clampRange(range, data.byteLength);
    return streamOf(data.slice(start, end));
  }

  async head(tenant: string, key: string): Promise<{ readonly bytes: number } | null> {
    const sha256 = hashOfKey(tenant, key);
    const data = this.tenants.get(tenant)?.get(sha256);
    return data === undefined ? null : { bytes: data.byteLength };
  }

  async delete(tenant: string, key: string): Promise<boolean> {
    const sha256 = hashOfKey(tenant, key);
    return this.tenants.get(tenant)?.delete(sha256) ?? false;
  }

  async presign(tenant: string, key: string, _options: { readonly expiresSeconds: number }): Promise<string | null> {
    hashOfKey(tenant, key);
    return null;
  }
}
