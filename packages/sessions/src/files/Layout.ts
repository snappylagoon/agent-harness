import { createHash } from "node:crypto";

import { FileStoreError } from "./FileStore";
import type { IFilePutInput, IFileRange } from "./FileStore";

/**
 * The layout every adapter shares: a blob of a tenant is `<tenant>/<aa>/<bb>/<sha256>`, where `aa` and `bb` are the first two byte
 * pairs of the lower-case hex hash. Tenants and keys are validated here, once, so no adapter can be handed a path that escapes
 * its folder or a key of another tenant.
 */

const MAX_TENANT_LENGTH = 128;
const SHA256_HEX = /^[0-9a-f]{64}$/;
// `\`, `/` and the characters Windows refuses in a file name, so a tenant that works in one adapter works in all of them.
const FORBIDDEN_TENANT = /[\u0000-\u001f\u007f/\\:*?"<>|]/;

/** Refuse a tenant that is empty, too long, starts with a dot (`.`, `..`, `.tmp`), holds `..` or a character not safe in a path. */
export function checkTenant(tenant: string): void {
  if (typeof tenant !== "string" || tenant === "" || tenant.length > MAX_TENANT_LENGTH || tenant.startsWith(".") || tenant.includes("..") || FORBIDDEN_TENANT.test(tenant)) {
    throw new FileStoreError("invalid_tenant", `invalid tenant (1 to ${MAX_TENANT_LENGTH} characters, no leading dot, "..", "/", "\\" or control characters)`);
  }
}

/** The key of a blob: the tenant's folder, two fan-out levels, then the hash. */
export function blobKey(tenant: string, sha256: string): string {
  checkTenant(tenant);
  return `${tenant}/${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}`;
}

/** The hash a key names, after checking the tenant and that the key is exactly the layout for that tenant. */
export function hashOfKey(tenant: string, key: string): string {
  checkTenant(tenant);
  const prefix = `${tenant}/`;
  const sha256 = typeof key === "string" && key.startsWith(prefix) ? key.slice(key.lastIndexOf("/") + 1) : "";
  if (!SHA256_HEX.test(sha256) || key !== blobKey(tenant, sha256)) {
    throw new FileStoreError("invalid_key", "invalid key (not <tenant>/<aa>/<bb>/<sha256> for this tenant)");
  }
  return sha256;
}

/** Whether a string is a lower-case SHA-256 hex digest. */
export function isSha256(value: string): boolean {
  return SHA256_HEX.test(value);
}

/** The range as a start and an end (exclusive) inside a blob of `size` bytes. */
export function clampRange(range: IFileRange | undefined, size: number): { readonly start: number; readonly end: number } {
  const start = range?.start ?? 0;
  const end = range?.end ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
    throw new RangeError(`invalid byte range ${start}..${end}`);
  }
  return { start: Math.min(start, size), end: Math.min(end, size) };
}

/** The effective byte limit of a put. */
export function limitOf(input: IFilePutInput, fallback: number): number {
  const limit = input.maxBytes ?? fallback;
  if (!Number.isFinite(limit) || limit < 0) {
    throw new RangeError("maxBytes must be a non-negative number");
  }
  return limit;
}

function tooLarge(limit: number): FileStoreError {
  return new FileStoreError("too_large", `file is larger than ${limit} bytes`);
}

/**
 * Walk the data chunk by chunk, hashing as it goes. Reading stops (the stream is cancelled) as soon as the data passes `limit`.
 * `sink` receives each chunk in order. Returns the hash and the length, after checking an expected hash.
 */
export async function digest(
  input: IFilePutInput,
  limit: number,
  sink: (chunk: Uint8Array) => void | Promise<void>,
): Promise<{ readonly sha256: string; readonly bytes: number }> {
  const hash = createHash("sha256");
  let bytes = 0;
  const take = async (chunk: Uint8Array): Promise<void> => {
    bytes += chunk.byteLength;
    if (bytes > limit) {
      throw tooLarge(limit);
    }
    hash.update(chunk);
    await sink(chunk);
  };
  if (input.data instanceof Uint8Array) {
    await take(input.data);
  } else {
    const reader = input.data.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        await take(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      reader.releaseLock();
    }
  }
  const sha256 = hash.digest("hex");
  if (input.sha256 !== undefined && input.sha256.toLowerCase() !== sha256) {
    throw new FileStoreError("hash_mismatch", `expected sha256 ${input.sha256} but the data hashes to ${sha256}`);
  }
  return { sha256, bytes };
}

/** The whole data in memory (up to `limit`), with its hash. */
export async function collect(input: IFilePutInput, limit: number): Promise<{ readonly data: Uint8Array; readonly sha256: string; readonly bytes: number }> {
  const parts: Uint8Array[] = [];
  const { sha256, bytes } = await digest(input, limit, (chunk) => {
    parts.push(chunk);
  });
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const part of parts) {
    data.set(part, offset);
    offset += part.byteLength;
  }
  return { data, sha256, bytes };
}

/** A stream of one chunk (or none when empty). */
export function streamOf(data: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (data.byteLength > 0) {
        controller.enqueue(data);
      }
      controller.close();
    },
  });
}
