import { createHash } from "node:crypto";

import { FileStoreError } from "./FileStore";
import type { IFilePutInput, IFileRange } from "./FileStore";


const MAX_TENANT_LENGTH = 128;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const FORBIDDEN_TENANT = /[\u0000-\u001f\u007f/\\:*?"<>|]/;

export function checkTenant(tenant: string): void {
  if (typeof tenant !== "string" || tenant === "" || tenant.length > MAX_TENANT_LENGTH || tenant.startsWith(".") || tenant.includes("..") || FORBIDDEN_TENANT.test(tenant)) {
    throw new FileStoreError("invalid_tenant", `invalid tenant (1 to ${MAX_TENANT_LENGTH} characters, no leading dot, "..", "/", "\\" or control characters)`);
  }
}

export function blobKey(tenant: string, sha256: string): string {
  checkTenant(tenant);
  return `${tenant}/${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}`;
}

export function hashOfKey(tenant: string, key: string): string {
  checkTenant(tenant);
  const prefix = `${tenant}/`;
  const sha256 = typeof key === "string" && key.startsWith(prefix) ? key.slice(key.lastIndexOf("/") + 1) : "";
  if (!SHA256_HEX.test(sha256) || key !== blobKey(tenant, sha256)) {
    throw new FileStoreError("invalid_key", "invalid key (not <tenant>/<aa>/<bb>/<sha256> for this tenant)");
  }
  return sha256;
}

export function isSha256(value: string): boolean {
  return SHA256_HEX.test(value);
}

export function clampRange(range: IFileRange | undefined, size: number): { readonly start: number; readonly end: number } {
  const start = range?.start ?? 0;
  const end = range?.end ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
    throw new RangeError(`invalid byte range ${start}..${end}`);
  }
  return { start: Math.min(start, size), end: Math.min(end, size) };
}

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
