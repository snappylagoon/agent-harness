import { mkdir, open, rename, rm, stat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";

import { newId } from "@agent-harness/core";

import { DEFAULT_FILE_MAX_BYTES, FileStoreError } from "./FileStore";
import type { IFilePutInput, IFileRange, IFileStore, IStoredBlob } from "./FileStore";
import { blobKey, checkTenant, clampRange, digest, hashOfKey, limitOf } from "./Layout";

export interface LocalFileStoreOptions {
  /** The folder the blobs live under: `<directory>/<tenant>/<aa>/<bb>/<sha256>`. */
  readonly directory: string;
}

/** Windows refuses paths over about 260 characters unless they carry the extended-length prefix. */
function extended(path: string): string {
  if (process.platform === "win32" && path.length >= 240 && !path.startsWith("\\\\?\\")) {
    return path.startsWith("\\\\") ? `\\\\?\\UNC\\${path.slice(2)}` : `\\\\?\\${path}`;
  }
  return path;
}

function missing(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Blobs in a local folder (the development and test default). A put writes a temporary file under `<directory>/.tmp/` and renames
 * it into place, so a reader never sees half a blob. Paths are built from validated segments only (a tenant and a hex hash).
 */
export class LocalFileStore implements IFileStore {
  readonly kind = "local";
  private readonly root: string;

  constructor(readonly options: LocalFileStoreOptions) {
    this.root = resolve(options.directory);
  }

  private pathOf(tenant: string, sha256: string): string {
    return extended(join(this.root, tenant, sha256.slice(0, 2), sha256.slice(2, 4), sha256));
  }

  private async exists(path: string): Promise<boolean> {
    try {
      return (await stat(path)).isFile();
    } catch (error) {
      if (missing(error)) {
        return false;
      }
      throw error;
    }
  }

  async put(input: IFilePutInput): Promise<IStoredBlob> {
    checkTenant(input.tenant);
    const limit = limitOf(input, DEFAULT_FILE_MAX_BYTES);
    const tmpDirectory = extended(join(this.root, ".tmp"));
    const tmp = join(tmpDirectory, newId());
    try {
      await mkdir(tmpDirectory, { recursive: true });
      const handle = await open(tmp, "w");
      let result: { readonly sha256: string; readonly bytes: number };
      try {
        result = await digest(input, limit, async (chunk) => {
          await handle.write(chunk);
        });
      } finally {
        await handle.close();
      }
      const { sha256, bytes } = result;
      const key = blobKey(input.tenant, sha256);
      const target = this.pathOf(input.tenant, sha256);
      if (await this.exists(target)) {
        return { key, sha256, bytes, existed: true };
      }
      await mkdir(join(target, ".."), { recursive: true });
      try {
        await rename(tmp, target);
      } catch (error) {
        // Another put of the same bytes won the race (Windows refuses to rename over a file): that is the dedupe case.
        const code = (error as { code?: string }).code;
        if ((code === "EEXIST" || code === "EPERM" || code === "EACCES") && (await this.exists(target))) {
          return { key, sha256, bytes, existed: true };
        }
        throw error;
      }
      return { key, sha256, bytes, existed: false };
    } catch (error) {
      if (error instanceof FileStoreError || error instanceof RangeError) {
        throw error;
      }
      throw new FileStoreError("store_failed", `local put failed: ${(error as Error).message}`);
    } finally {
      await rm(tmp, { force: true }).catch(() => undefined);
    }
  }

  async get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null> {
    const path = this.pathOf(tenant, hashOfKey(tenant, key));
    let size: number;
    try {
      size = (await stat(path)).size;
    } catch (error) {
      if (missing(error)) {
        return null;
      }
      throw new FileStoreError("store_failed", `local get failed: ${(error as Error).message}`);
    }
    const { start, end } = clampRange(range, size);
    return Bun.file(path).slice(start, end).stream();
  }

  async head(tenant: string, key: string): Promise<{ readonly bytes: number } | null> {
    const path = this.pathOf(tenant, hashOfKey(tenant, key));
    try {
      return { bytes: (await stat(path)).size };
    } catch (error) {
      if (missing(error)) {
        return null;
      }
      throw new FileStoreError("store_failed", `local head failed: ${(error as Error).message}`);
    }
  }

  async delete(tenant: string, key: string): Promise<boolean> {
    const path = this.pathOf(tenant, hashOfKey(tenant, key));
    try {
      await unlink(path);
      return true;
    } catch (error) {
      if (missing(error)) {
        return false;
      }
      throw new FileStoreError("store_failed", `local delete failed: ${(error as Error).message}`);
    }
  }

  async presign(tenant: string, key: string, _options: { readonly expiresSeconds: number }): Promise<string | null> {
    hashOfKey(tenant, key);
    return null;
  }
}
