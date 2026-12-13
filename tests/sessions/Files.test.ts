import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";
import { SessionConfigSchema, newSessionTypeSettings } from "@agent-harness/sessions/records/Settings";
import {
  attachFile,
  collectFileBlobs,
  deleteSessionFile,
  getSessionFile,
  listSessionFiles,
  readSessionFile,
  releaseFileBlobs,
} from "@agent-harness/sessions/services";
import { deleteSession } from "@agent-harness/sessions/services/Sessions";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { fresh, seedSession } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const text = async (stream: ReadableStream<Uint8Array>): Promise<string> => await new Response(stream).text();

/** A store whose deletes can be made to fail. */
class FlakyStore extends MemoryFileStore {
  down = false;

  override async delete(tenant: string, key: string): Promise<boolean> {
    if (this.down) {
      throw new Error("store down");
    }
    return await super.delete(tenant, key);
  }
}

/** Two sessions of ann in tenant `acme` and one of ann in `other`, on one unit, with the files policy of the type `files`. */
async function world(files: object = {}, store: FlakyStore | null = new FlakyStore()) {
  const made = fresh();
  const one = (await seedSession(made.uow, { ownerId: "ann", tenant: "acme" })).session;
  const two = (await seedSession(made.uow, { ownerId: "ann", tenant: "acme" })).session;
  const foreign = (await seedSession(made.uow, { ownerId: "ann", tenant: "other" })).session;
  await made.uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: "chat", version: 1, config: SessionConfigSchema.parse({ files }) }));
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, files: store });
  return { env, store: store!, one, two, foreign };
}

const refused = async (work: Promise<unknown>, code: string): Promise<void> => {
  await expect(work).rejects.toMatchObject({ code });
};

describe("attachFile refusals", () => {
  const input = { caller: ann, name: "a.txt", mediaType: "text/plain" };
  test.each([
    ["too many bytes", { maxBytes: 4 }, 0, bytes("12345"), "text/plain", AiErrorCode.FileTooLarge],
    ["too many bytes in a stream", { maxBytes: 4 }, 0, new Blob(["12345"]).stream() as ReadableStream<Uint8Array>, "text/plain", AiErrorCode.FileTooLarge],
    ["too many files", { maxPerSession: 2 }, 2, bytes("x"), "text/plain", AiErrorCode.FileLimitReached],
    ["a type outside the list", { allowedTypes: ["image/*"] }, 0, bytes("x"), "text/plain", AiErrorCode.FileUnsupported],
    ["an unknown type where octet-stream is not allowed", { allowedTypes: ["image/*"] }, 0, bytes("x"), "x/unknown", AiErrorCode.FileUnsupported],
  ])("%s", async (_name, files, existing, data, mediaType, code) => {
    const { env, one } = await world(files);
    for (let i = 0; i < existing; i += 1) {
      await attachFile(env, { ...input, sessionId: one.id, data: bytes(`f${i}`) });
    }
    await refused(attachFile(env, { ...input, sessionId: one.id, mediaType, data }), code);
  });

  test("no file store is mounted", async () => {
    const { env, one } = await world({}, null);
    await refused(attachFile(env, { ...input, sessionId: one.id, data: bytes("x") }), AiErrorCode.FilesNotConfigured);
  });
});

describe("attachFile keeps clean metadata", () => {
  test.each([
    ["a path is flattened", "../../etc/passwd", "text/plain", ".._.._etc_passwd", "text/plain"],
    ["control characters go", "a\u0000b\nc.txt", "text/plain", "abc.txt", "text/plain"],
    ["only dots or blanks give the fallback", "  ..  ", "text/plain", "file", "text/plain"],
    ["the length is capped", "n".repeat(300), "text/plain", "n".repeat(255), "text/plain"],
    ["parameters and case are ignored", "a.txt", "TEXT/Plain; charset=utf-8", "a.txt", "text/plain"],
    ["an alias gives the canonical type", "a.jpg", "image/jpg", "a.jpg", "image/jpeg"],
    ["an unknown type falls back", "a.bin", "x/unknown", "a.bin", "application/octet-stream"],
  ])("%s", async (_name, name, mediaType, storedName, storedType) => {
    const { env, one } = await world();
    const file = await attachFile(env, { caller: ann, sessionId: one.id, name, mediaType, data: bytes("x") });
    expect([file.name, file.mediaType]).toEqual([storedName, storedType]);
  });

  test("the row names the tenant, the caller, the size and the hash of the bytes", async () => {
    const { env, one } = await world();
    const file = await attachFile(env, { caller: ann, sessionId: one.id, name: "a.txt", mediaType: "text/plain", data: bytes("hello") });
    expect(file).toMatchObject({ tenant: "acme", sessionId: one.id, createdBy: "ann", bytes: 5, deletedAt: null });
    expect(file.sha256).toBe(new Bun.CryptoHasher("sha256").update("hello").digest("hex"));
  });
});

describe("who sees a file", () => {
  test.each([
    ["the owner", ann, true],
    ["another caller", bob, false],
  ])("%s", async (_name, caller, sees) => {
    const { env, one } = await world();
    const file = await attachFile(env, { caller: ann, sessionId: one.id, name: "a.txt", mediaType: "text/plain", data: bytes("secret") });
    const asked = [
      () => getSessionFile(env, { caller, fileId: file.id }),
      () => readSessionFile(env, { caller, fileId: file.id }),
      () => deleteSessionFile(env, { caller, fileId: file.id }),
    ];
    if (sees) {
      await getSessionFile(env, { caller, fileId: file.id });
      await readSessionFile(env, { caller, fileId: file.id });
      return;
    }
    // the same answer as for a file that does not exist
    for (const attempt of asked) {
      await refused(attempt(), AiErrorCode.FileNotFound);
    }
    await refused(getSessionFile(env, { caller, fileId: "no-such-file" }), AiErrorCode.FileNotFound);
    expect((await listSessionFiles(env, { caller: ann, sessionId: one.id })).length).toBe(1);
    await expect(listSessionFiles(env, { caller, sessionId: one.id })).rejects.toMatchObject({ code: "session_not_found" });
  });

  test("a read returns the bytes, or the range asked for", async () => {
    const { env, one } = await world();
    const file = await attachFile(env, { caller: ann, sessionId: one.id, name: "a.txt", mediaType: "text/plain", data: bytes("0123456789") });
    expect(await text((await readSessionFile(env, { caller: ann, fileId: file.id })).stream)).toBe("0123456789");
    expect(await text((await readSessionFile(env, { caller: ann, fileId: file.id, range: { start: 2, end: 5 } })).stream)).toBe("234");
  });

  test("a deleted file is gone from the list, the get and the read", async () => {
    const { env, one } = await world();
    const file = await attachFile(env, { caller: ann, sessionId: one.id, name: "a.txt", mediaType: "text/plain", data: bytes("x") });
    await deleteSessionFile(env, { caller: ann, fileId: file.id });
    expect(await listSessionFiles(env, { caller: ann, sessionId: one.id })).toEqual([]);
    await refused(readSessionFile(env, { caller: ann, fileId: file.id }), AiErrorCode.FileNotFound);
  });

  test("a row whose blob is gone reads as not found", async () => {
    const { env, store, one } = await world();
    const file = await attachFile(env, { caller: ann, sessionId: one.id, name: "a.txt", mediaType: "text/plain", data: bytes("x") });
    await store.delete(file.tenant, file.storeKey);
    await refused(readSessionFile(env, { caller: ann, fileId: file.id }), AiErrorCode.FileNotFound);
  });
});

describe("blobs are shared, then collected", () => {
  const attach = (env: Awaited<ReturnType<typeof world>>["env"], sessionId: string, data = "same bytes") =>
    attachFile(env, { caller: ann, sessionId, name: "a.txt", mediaType: "text/plain", data: bytes(data) });

  test("one tenant stores equal bytes once, another tenant has its own blob", async () => {
    const { env, one, two, foreign } = await world();
    const [a, b, c] = [await attach(env, one.id), await attach(env, two.id), await attach(env, foreign.id)];
    expect(b.storeKey).toBe(a.storeKey);
    expect(await env.files!.head("acme", a.storeKey)).not.toBeNull();
    expect(await env.files!.head("other", c.storeKey)).not.toBeNull();
    // a key of one tenant is not a key of another
    await expect(env.files!.head("other", a.storeKey)).rejects.toMatchObject({ code: "invalid_key" });
  });

  test("deleting one of two files keeps the blob; deleting both and collecting removes it, twice is harmless", async () => {
    const { env, store, one, two } = await world();
    const a = await attach(env, one.id);
    const b = await attach(env, two.id);
    await deleteSessionFile(env, { caller: ann, fileId: a.id });
    expect(await collectFileBlobs(env, { limit: 10 })).toMatchObject({ examined: 0 });
    expect(await text((await readSessionFile(env, { caller: ann, fileId: b.id })).stream)).toBe("same bytes");
    await deleteSessionFile(env, { caller: ann, fileId: b.id });
    expect(await collectFileBlobs(env, { limit: 10 })).toMatchObject({ examined: 1, released: 1, rowsPurged: 2, failed: [] });
    expect(await store.head("acme", a.storeKey)).toBeNull();
    expect(await env.uow.sessionFiles.get(a.id)).toBeNull();
    expect(await collectFileBlobs(env, { limit: 10 })).toMatchObject({ examined: 0, released: 0 });
  });

  test("a failing store leaves the blob and its rows for the next run and is reported, not thrown", async () => {
    const { env, store, one } = await world();
    const a = await attach(env, one.id);
    await deleteSessionFile(env, { caller: ann, fileId: a.id });
    store.down = true;
    const failed = await collectFileBlobs(env, { limit: 10 });
    expect(failed.failed).toHaveLength(1);
    expect(failed).toMatchObject({ released: 0, rowsPurged: 0 });
    expect(await env.uow.sessionFiles.get(a.id)).not.toBeNull();
    store.down = false;
    expect(await collectFileBlobs(env, { limit: 10 })).toMatchObject({ released: 1, rowsPurged: 1 });
  });

  test("a collector with no file store does nothing", async () => {
    const { env } = await world({}, null);
    expect(await collectFileBlobs(env, { limit: 10 })).toMatchObject({ examined: 0 });
  });

  test("deleting a session returns the blobs, and releasing them keeps a blob another session still has", async () => {
    const { env, store, one, two } = await world();
    const shared = await attach(env, one.id);
    await attach(env, two.id);
    const alone = await attach(env, one.id, "only here");
    const { fileBlobs } = await deleteSession(env, { caller: ann, sessionId: one.id });
    expect(fileBlobs.map((blob) => blob.storeKey)).toEqual([alone.storeKey]);
    // a handle that is still referenced is kept, whatever the caller passes
    const report = await releaseFileBlobs(env, [...fileBlobs, { tenant: "acme", sha256: shared.sha256, storeKey: shared.storeKey }]);
    expect(report).toMatchObject({ released: 1, kept: 1 });
    expect(await store.head("acme", alone.storeKey)).toBeNull();
    expect(await store.head("acme", shared.storeKey)).not.toBeNull();
  });
});
