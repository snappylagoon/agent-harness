import { createHash } from "node:crypto";

import { describe, expect, test } from "bun:test";

import { newId } from "@agent-harness/core/Ids";
import { FileStoreError } from "@agent-harness/sessions/files/FileStore";
import type { IFileStore } from "@agent-harness/sessions/files/FileStore";

/** The rules every file store adapter keeps. `presigns` says whether the adapter makes URLs (s3) or answers null (local, memory). */
export type FileStoreRig = { readonly store: IFileStore; readonly presigns: boolean };

const sha = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const tenantName = (): string => `t-${newId()}`;
const keyOf = (tenant: string, hash: string): string => `${tenant}/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}`;
const read = async (stream: ReadableStream<Uint8Array> | null): Promise<string> => new TextDecoder().decode(await new Response(stream!).arrayBuffer());
/** The error code a call refuses with, or "no error". */
const refusal = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return "no error";
  } catch (error) {
    return error instanceof FileStoreError ? error.code : `other: ${String(error)}`;
  }
};
const HEX = bytes("0123456789abcdef");

export function fileStoreRules(name: string, open: () => Promise<FileStoreRig>): void {
  describe(`${name} file store contract`, () => {
    const world = async (): Promise<FileStoreRig & { tenant: string }> => ({ ...(await open()), tenant: tenantName() });

    test("a put names the blob <tenant>/<aa>/<bb>/<sha256> and a get returns the same bytes", async () => {
      const { store, tenant } = await world();
      for (const data of [new Uint8Array(0), bytes("x"), new Uint8Array(200_000).fill(7)]) {
        const put = await store.put({ tenant, data });
        expect(put).toEqual({ key: keyOf(tenant, sha(data)), sha256: sha(data), bytes: data.byteLength, existed: false });
        expect(new Uint8Array(await new Response((await store.get(tenant, put.key))!).arrayBuffer())).toEqual(new Uint8Array(data));
      }
    });

    test("a stream is stored like bytes", async () => {
      const { store, tenant } = await world();
      const data = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes("hello "));
          controller.enqueue(bytes("world"));
          controller.close();
        },
      });
      const put = await store.put({ tenant, data });
      expect(put.sha256).toBe(sha(bytes("hello world")));
      expect(await read(await store.get(tenant, put.key))).toBe("hello world");
    });

    test("the same bytes twice are stored once", async () => {
      const { store, tenant } = await world();
      const first = await store.put({ tenant, data: bytes("same") });
      const second = await store.put({ tenant, data: bytes("same") });
      expect([first.existed, second.existed, second.key]).toEqual([false, true, first.key]);
    });

    test("concurrent puts of the same bytes all succeed and leave one blob", async () => {
      const { store, tenant } = await world();
      const puts = await Promise.all(Array.from({ length: 6 }, async () => await store.put({ tenant, data: bytes("race") })));
      expect(new Set(puts.map((put) => put.key)).size).toBe(1);
      expect(puts.some((put) => !put.existed)).toBe(true);
      expect(await read(await store.get(tenant, puts[0]!.key))).toBe("race");
    });

    test("tenants keep separate blobs and cannot reach each other's keys", async () => {
      const { store, tenant } = await world();
      const other = tenantName();
      const mine = await store.put({ tenant, data: bytes("shared") });
      const theirs = await store.put({ tenant: other, data: bytes("shared") });
      expect([theirs.key === mine.key, theirs.existed]).toEqual([false, false]);
      const refusals = [
        await refusal(() => store.get(other, mine.key)),
        await refusal(() => store.head(other, mine.key)),
        await refusal(() => store.delete(other, mine.key)),
        await refusal(() => store.presign(other, mine.key, { expiresSeconds: 60 })),
      ];
      expect(refusals).toEqual(Array(4).fill("invalid_key"));
      expect(await store.head(tenant, mine.key)).toEqual({ bytes: 6 });
    });

    const badTenants: readonly (readonly [string, string])[] = [
      ["empty", ""],
      ["too long", "a".repeat(129)],
      ["a slash", "a/b"],
      ["a backslash", "a\\b"],
      ["dot dot", "a..b"],
      ["only dots", ".."],
      ["a leading dot", ".tmp"],
      ["a control character", "a\u0001b"],
      ["a NUL", "a\u0000b"],
    ];
    test.each(badTenants)("a tenant that is %s is refused by every operation", async (_label, tenant) => {
      const { store } = await world();
      const key = keyOf(tenant, "0".repeat(64));
      const results = [
        await refusal(() => store.put({ tenant, data: bytes("x") })),
        await refusal(() => store.get(tenant, key)),
        await refusal(() => store.head(tenant, key)),
        await refusal(() => store.delete(tenant, key)),
        await refusal(() => store.presign(tenant, key, { expiresSeconds: 60 })),
      ];
      expect(results).toEqual(Array(5).fill("invalid_tenant"));
    });

    test("a tenant of 128 characters is allowed", async () => {
      const { store } = await world();
      expect((await store.put({ tenant: "a".repeat(128), data: bytes("x") })).existed).toBe(false);
    });

    const h = "ab".repeat(32);
    const badKeys: readonly (readonly [string, (tenant: string) => string])[] = [
      ["nothing", () => ""],
      ["only a hash", () => h],
      ["no fan-out", (t) => `${t}/${h}`],
      ["a wrong fan-out", (t) => `${t}/00/00/${h}`],
      ["a short hash", (t) => `${t}/ab/ab/abab`],
      ["an upper-case hash", (t) => keyOf(t, h.toUpperCase())],
      ["a traversal", (t) => `${t}/ab/ab/../../${h}`],
      ["a trailing slash", (t) => `${keyOf(t, h)}/`],
      ["an absolute path", () => "/etc/passwd"],
      ["a NUL", (t) => `${keyOf(t, h)}\u0000`],
    ];
    test.each(badKeys)("a key with %s is refused by every operation", async (_label, make) => {
      const { store, tenant } = await world();
      const key = make(tenant);
      const results = [
        await refusal(() => store.get(tenant, key)),
        await refusal(() => store.head(tenant, key)),
        await refusal(() => store.delete(tenant, key)),
        await refusal(() => store.presign(tenant, key, { expiresSeconds: 60 })),
      ];
      expect(results).toEqual(Array(4).fill("invalid_key"));
    });

    test("data over maxBytes is refused, and a stream is not read to its end", async () => {
      const { store, tenant } = await world();
      expect(await refusal(() => store.put({ tenant, data: new Uint8Array(11), maxBytes: 10 }))).toBe("too_large");
      expect((await store.put({ tenant, data: new Uint8Array(10), maxBytes: 10 })).bytes).toBe(10);
      let pulled = 0;
      const endless = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(1024));
          if (pulled >= 10_000) {
            controller.close();
          }
        },
      });
      expect(await refusal(() => store.put({ tenant, data: endless, maxBytes: 4096 }))).toBe("too_large");
      expect(pulled).toBeLessThan(100);
    });

    test("an expected hash that differs refuses the put and stores nothing, one that matches is accepted", async () => {
      const { store, tenant } = await world();
      const a = sha(bytes("a"));
      expect(await refusal(() => store.put({ tenant, data: bytes("a"), sha256: sha(bytes("b")) }))).toBe("hash_mismatch");
      expect(await store.head(tenant, keyOf(tenant, a))).toBeNull();
      expect((await store.put({ tenant, data: bytes("a"), sha256: a })).sha256).toBe(a);
    });

    const ranges: readonly (readonly [string, { start: number; end?: number }, string])[] = [
      ["from the start", { start: 0, end: 4 }, "0123"],
      ["from the middle to the end", { start: 10 }, "abcdef"],
      ["a middle slice", { start: 4, end: 8 }, "4567"],
      ["an end past the blob", { start: 14, end: 99 }, "ef"],
      ["a start past the blob", { start: 99 }, ""],
      ["an empty range", { start: 3, end: 3 }, ""],
    ];
    test.each(ranges)("a ranged get returns %s", async (_label, range, expected) => {
      const { store, tenant } = await world();
      const put = await store.put({ tenant, data: HEX });
      expect(await read(await store.get(tenant, put.key, range))).toBe(expected);
    });

    test("head gives the size, and head and get give null for a blob that is not there", async () => {
      const { store, tenant } = await world();
      const put = await store.put({ tenant, data: bytes("12345") });
      expect(await store.head(tenant, put.key)).toEqual({ bytes: 5 });
      const absent = keyOf(tenant, sha(bytes("absent")));
      expect([await store.head(tenant, absent), await store.get(tenant, absent)]).toEqual([null, null]);
    });

    test("delete removes the blob; deleting again is false, not an error", async () => {
      const { store, tenant } = await world();
      const put = await store.put({ tenant, data: bytes("gone") });
      expect(await store.delete(tenant, put.key)).toBe(true);
      expect(await store.get(tenant, put.key)).toBeNull();
      expect(await store.delete(tenant, put.key)).toBe(false);
      expect((await store.put({ tenant, data: bytes("gone") })).existed).toBe(false);
    });

    test("presign is null where the adapter cannot make a URL, else a URL carrying the expiry", async () => {
      const { store, tenant, presigns } = await world();
      const put = await store.put({ tenant, data: bytes("link") });
      const url = await store.presign(tenant, put.key, { expiresSeconds: 120 });
      if (presigns) {
        expect(url).toContain("X-Amz-Expires=120");
        expect(url).toContain(put.sha256);
      } else {
        expect(url).toBeNull();
      }
    });
  });
}
