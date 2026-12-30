import { expect, spyOn, test } from "bun:test";
import { S3FileStore } from "@agent-harness/sessions/files/S3";
import { S3Requests, S3RequestNotSent } from "@agent-harness/sessions/files/S3Requests";
import { createHash } from "node:crypto";
import { fresh } from "../db/support";
import { BLOB_OWNERSHIP_KEY, blobOwnershipId, registerBlobWriter, settleBlobWriterFailure } from "@agent-harness/sessions/services/BlobOwnership";
import { blobKey } from "@agent-harness/sessions/files/Layout";
import type { BlobCleanupProof } from "@agent-harness/sessions/files/FileStore";

const options = { endpoint: "http://s3.invalid", region: "us-east-1", bucket: "fixture", prefix: "owned/" };
const data = new TextEncoder().encode("versioned content");
const admission = { authorityId: "database-a", generationId: "generation-a" };

/** In-memory conditional object service: no sockets, Bun client or credentials. */
function fixture(version: string | null = "version-1") {
  const objects = new Map<string, { body: string | Uint8Array; etag: string; version: string | null }>();
  const deleted: string[] = [];
  let revision = 0;
  let beforeDelete: (() => Promise<void>) | undefined;
  type RequestInput = NonNullable<Parameters<S3Requests["request"]>[2]>;
  let hook: ((method: string, name: string, input: RequestInput) => Promise<Response | undefined>) | undefined;
  let afterCommit: ((method: string, name: string, input: RequestInput) => Promise<void>) | undefined;
  const requests = spyOn(S3Requests.prototype, "request").mockImplementation(async (method, name, input = {}) => {
    if (name === null) throw new Error("fixture expected an object");
    const intercepted = await hook?.(method, name, input);
    if (intercepted !== undefined) return intercepted;
    const current = objects.get(name);
    if (method === "DELETE") {
      deleted.push(input.query?.versionId ?? "UNCONDITIONAL");
      await beforeDelete?.();
      if (current?.version === input.query?.versionId) objects.delete(name);
      await afterCommit?.(method, name, input);
      return new Response(null, { status: 204 });
    }
    if (method === "HEAD" || method === "GET") return current === undefined ? new Response(null, { status: 404 }) : new Response(method === "HEAD" ? null : current.body, { headers: { etag: current.etag, ...(current.version === null ? {} : { "x-amz-version-id": current.version }) } });
    if (method !== "PUT" || input.body === undefined) throw new Error("unexpected fixture request");
    if (input.headers?.["if-none-match"] === "*" && current !== undefined || input.headers?.["if-match"] !== undefined && current?.etag !== input.headers["if-match"]) return new Response(null, { status: 412 });
    const object = { body: input.body, etag: `"revision-${++revision}"`, version: name.includes("/.blob-ownership/") ? null : version };
    objects.set(name, object);
    await afterCommit?.(method, name, input);
    return new Response(null, { headers: { etag: object.etag, ...(object.version === null ? {} : { "x-amz-version-id": object.version }) } });
  });
  return { objects, deleted, requests,
    intercept: (callback: typeof hook) => { hook = callback; },
    afterCommit: (callback: typeof afterCommit) => { afterCommit = callback; },
    stallDelete: (callback: () => Promise<void>) => { beforeDelete = callback; },
  };
}

for (const version of [null, "null", "version-1"] as const) test(`PUT receipt ${String(version)} determines ownership`, async () => {
  const remote = fixture(version);
  try {
    const store = new S3FileStore(options);
    const result = await store.put({ tenant: "acme", data, cleanupOwnership: admission });
    expect(result.key).toBe(blobKey("acme", result.sha256));
    if (version === "version-1") {
      expect(result.cleanupProof?.objectId).toBe(version);
      expect(await store.deleteOwned("acme", result.key, result.cleanupProof!)).toEqual({ kind: "deleted", deleted: true });
      expect(remote.deleted).toEqual([version]);
    } else {
      expect(result.cleanupProof).toBeUndefined();
      expect(await store.deleteOwned("acme", result.key, { backendIdentity: (await store.cleanupIdentity())!, ...admission, objectId: "null" })).toMatchObject({ kind: "retained" });
      expect(remote.deleted).toEqual([]);
      expect(remote.objects.has("owned/" + result.key)).toBe(true);
    }
  } finally { remote.requests.mockRestore(); }
});

test("same authority deduplicates with the stored PUT proof; another database permanently retains it", async () => {
  const remote = fixture();
  try {
    const first = new S3FileStore(options);
    const original = await first.put({ tenant: "acme", data, cleanupOwnership: admission });
    const second = new S3FileStore(options);
    expect(await second.put({ tenant: "acme", data, cleanupOwnership: admission })).toMatchObject({ existed: true, cleanupProof: original.cleanupProof });
    const foreign = await second.put({ tenant: "acme", data, cleanupOwnership: { authorityId: "database-b", generationId: "generation-b" } });
    expect(foreign.existed).toBe(true);
    expect(foreign.cleanupProof).toBeUndefined();
    expect(await first.deleteOwned("acme", original.key, original.cleanupProof!)).toMatchObject({ kind: "retained" });
    expect(remote.deleted).toEqual([]);
  } finally { remote.requests.mockRestore(); }
});

for (const field of ["backendIdentity", "authorityId", "generationId", "objectId"] as const) test(`cleanup refuses changed ${field}`, async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore(options);
    const result = await store.put({ tenant: "acme", data, cleanupOwnership: admission });
    const changed: BlobCleanupProof = { ...result.cleanupProof!, [field]: "different" };
    expect(await store.deleteOwned("acme", result.key, changed)).toMatchObject({ kind: "retained" });
    expect(remote.deleted).toEqual([]);
  } finally { remote.requests.mockRestore(); }
});

test("owned deletion names only the PUT version and preserves a replacement", async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore(options);
    const result = await store.put({ tenant: "acme", data, cleanupOwnership: admission });
    remote.objects.set("owned/" + result.key, { body: data, version: "replacement", etag: '"replacement"' });
    await store.deleteOwned("acme", result.key, result.cleanupProof!);
    expect(remote.deleted).toEqual(["version-1"]);
    expect(remote.objects.get("owned/" + result.key)?.version).toBe("replacement");
  } finally { remote.requests.mockRestore(); }
});

test("a stalled exact delete fences a foreign database writer", async () => {
  const remote = fixture();
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  let deleting: Promise<unknown> | undefined;
  try {
    const store = new S3FileStore(options);
    const result = await store.put({ tenant: "acme", data, cleanupOwnership: admission });
    remote.stallDelete(async () => { entered(); await held; });
    deleting = store.deleteOwned("acme", result.key, result.cleanupProof!);
    await started;
    await expect(new S3FileStore(options).put({ tenant: "acme", data, cleanupOwnership: { authorityId: "database-b", generationId: "generation-b" } })).rejects.toThrow("unsettled");
    expect(remote.deleted).toEqual(["version-1"]);
  } finally { release(); await deleting; remote.requests.mockRestore(); }
}, 2000);

test("a later HEAD version never upgrades an unversioned PUT to owned", async () => {
  const remote = fixture(null);
  try {
    const store = new S3FileStore(options);
    const result = await store.put({ tenant: "acme", data, cleanupOwnership: admission });
    remote.objects.get("owned/" + result.key)!.version = "later-head-version";
    expect((await store.put({ tenant: "acme", data, cleanupOwnership: admission })).cleanupProof).toBeUndefined();
    expect(await store.deleteOwned("acme", result.key, { backendIdentity: (await store.cleanupIdentity())!, ...admission, objectId: "later-head-version" })).toMatchObject({ kind: "retained" });
    expect(remote.deleted).toEqual([]);
  } finally { remote.requests.mockRestore(); }
});

test("an ambiguous DELETE keeps the remote fence closed", async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore(options);
    const result = await store.put({ tenant: "acme", data, cleanupOwnership: admission });
    remote.stallDelete(async () => { throw new Error("connection lost after request"); });
    await expect(store.deleteOwned("acme", result.key, result.cleanupProof!)).rejects.toThrow("connection lost");
    expect(await new S3FileStore(options).deleteOwned("acme", result.key, result.cleanupProof!)).toMatchObject({ kind: "retained" });
    await expect(new S3FileStore(options).put({ tenant: "acme", data, cleanupOwnership: admission })).rejects.toThrow("unsettled");
    expect(remote.deleted).toEqual(["version-1"]);
  } finally { remote.requests.mockRestore(); }
});

async function rejection(work: () => Promise<unknown>): Promise<unknown> {
  try { await work(); } catch (error) { return error; }
  throw new Error("expected a rejected operation");
}

for (const prefix of ["joined", "/owned/", "owned//", "a/../", "a/./", "a\b/", "a/%2e/", ".blob-ownership/", "a/.blob-ownership/"]) test(`ambiguous prefix ${prefix} is refused before I/O`, async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore({ ...options, prefix });
    const error = await rejection(() => store.put({ tenant: "acme", data, cleanupOwnership: admission }));
    expect(store.cleanupWriteFailureSettled(error)).toBe(true);
    expect(await store.cleanupIdentity()).toBeNull();
    expect(remote.requests).not.toHaveBeenCalled();
  } finally { remote.requests.mockRestore(); }
});

for (const outcome of ["denied", "unsent", "network", "server"] as const) test(`an ${outcome} object PUT preserves the right fence`, async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore(options);
    remote.intercept(async (method, name) => {
      if (method !== "PUT" || name.includes("/.blob-ownership/")) return;
      if (outcome === "unsent") throw new S3RequestNotSent(new Error("fixture preparation refused"));
      if (outcome === "network") throw new Error("uncertain upload transport");
      return new Response(null, { status: outcome === "denied" ? 403 : 503 });
    });
    const error = await rejection(() => store.put({ tenant: "acme", data, cleanupOwnership: admission }));
    const settled = outcome === "denied" || outcome === "unsent";
    expect(store.cleanupWriteFailureSettled(error)).toBe(settled);
    const marker = [...remote.objects.values()][0]!;
    expect(JSON.parse(String(marker.body)).state.phase).toBe(settled ? "deleted" : "writing");
    if (settled) {
      remote.intercept(undefined);
      expect((await store.put({ tenant: "acme", data, cleanupOwnership: admission })).cleanupProof).toBeDefined();
    }
  } finally { remote.requests.mockRestore(); }
});

for (const outcome of ["denied", "unsent", "network", "server"] as const) test(`an ${outcome} exact DELETE preserves the right fence`, async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore(options);
    const result = await store.put({ tenant: "acme", data, cleanupOwnership: admission });
    remote.intercept(async method => {
      if (method !== "DELETE") return;
      if (outcome === "unsent") throw new S3RequestNotSent(new Error("fixture preparation refused"));
      if (outcome === "network") throw new Error("uncertain delete transport");
      return new Response(null, { status: outcome === "denied" ? 403 : 503 });
    });
    const error = await rejection(() => store.deleteOwned("acme", result.key, result.cleanupProof!));
    const settled = outcome === "denied" || outcome === "unsent";
    expect(store.cleanupFailureSettled(error)).toBe(settled);
    const marker = remote.objects.get(`owned/.blob-ownership/${result.key}`)!;
    expect(JSON.parse(String(marker.body)).state.phase).toBe(settled ? "owned" : "deleting");
    if (settled) {
      remote.intercept(undefined);
      expect(await store.deleteOwned("acme", result.key, result.cleanupProof!)).toEqual({ kind: "deleted", deleted: true });
    }
  } finally { remote.requests.mockRestore(); }
});

for (const operation of ["put", "delete"] as const) test(`${operation} recovery cannot overwrite a competing ETag`, async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore(options);
    const result = operation === "delete" ? await store.put({ tenant: "acme", data, cleanupOwnership: admission }) : undefined;
    remote.intercept(async (method, name) => {
      if (method !== (operation === "put" ? "PUT" : "DELETE") || name.includes("/.blob-ownership/")) return;
      const markerName = `owned/.blob-ownership/${name.slice("owned/".length)}`;
      remote.objects.set(markerName, { body: JSON.stringify({ revision: "foreign", state: { phase: "retained" } }), etag: '"foreign"', version: null });
      return new Response(null, { status: 403 });
    });
    const error = await rejection(() => operation === "put" ? store.put({ tenant: "acme", data, cleanupOwnership: admission }) : store.deleteOwned("acme", result!.key, result!.cleanupProof!));
    expect(store.cleanupFailureSettled(error)).toBe(false);
    const marker = [...remote.objects.entries()].find(([name]) => name.includes("/.blob-ownership/"))![1];
    expect(marker.etag).toBe('"foreign"');
    expect(JSON.parse(String(marker.body)).state.phase).toBe("retained");
  } finally { remote.requests.mockRestore(); }
});

test("bounded competing claims release only each failed database writer", async () => {
  const remote = fixture();
  const { uow } = fresh();
  try {
    const store = new S3FileStore(options);
    const sha256 = createHash("sha256").update(data).digest("hex");
    const markerName = `owned/.blob-ownership/${blobKey("acme", sha256)}`;
    remote.objects.set(markerName, { body: JSON.stringify({ revision: "busy", state: { phase: "writing" } }), etag: '"busy"', version: null });
    for (let attempt = 0; attempt < 3; attempt++) {
      const write = await registerBlobWriter(uow, store, { tenant: "acme", sha256, data }, "fixture");
      await uow.commit();
      const error = await rejection(() => store.put({ tenant: "acme", data, cleanupOwnership: { authorityId: write.authorityId, generationId: write.generation } }));
      expect(await settleBlobWriterFailure(uow, write, { kind: "put_failed", error })).toBe(true);
      const row = await uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId("acme", sha256));
      expect((row!.data["state"] as { writers: unknown[] }).writers).toEqual([]);
      await uow.commit();
    }
    expect(remote.requests.mock.calls).toHaveLength(24);
    expect(remote.requests.mock.calls.every(([method]) => method === "GET")).toBe(true);
    expect(remote.objects.get(markerName)?.etag).toBe('"busy"');
  } finally { await uow.rollback(); remote.requests.mockRestore(); }
}, 5000);

test("a competing claim that settles within the retry bound can deduplicate", async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore(options);
    const result = await store.put({ tenant: "acme", data, cleanupOwnership: admission });
    const name = `owned/.blob-ownership/${result.key}`;
    const owned = remote.objects.get(name)!;
    remote.objects.set(name, { body: JSON.stringify({ revision: "busy", state: { phase: "writing" } }), etag: '"busy"', version: null });
    let reads = 0;
    remote.intercept(async (method, key) => {
      if (method === "GET" && key === name && ++reads === 3) remote.objects.set(name, owned);
      return;
    });
    expect((await store.put({ tenant: "acme", data, cleanupOwnership: admission })).cleanupProof).toEqual(result.cleanupProof);
    expect(reads).toBe(3);
  } finally { remote.requests.mockRestore(); }
});

for (const operation of ["put", "delete"] as const) test(`successful ${operation} with rejected acknowledgement remains fenced`, async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore(options);
    const result = operation === "delete" ? await store.put({ tenant: "acme", data, cleanupOwnership: admission }) : undefined;
    remote.intercept(async (method, name, input) => {
      if (method !== "PUT" || !name.includes("/.blob-ownership/")) return;
      const state = JSON.parse(String(input.body)).state;
      if (state.phase === (operation === "put" ? "owned" : "deleted")) return new Response(null, { status: 403 });
      return;
    });
    const error = await rejection(() => operation === "put" ? store.put({ tenant: "acme", data, cleanupOwnership: admission }) : store.deleteOwned("acme", result!.key, result!.cleanupProof!));
    expect(store.cleanupFailureSettled(error)).toBe(false);
    const marker = [...remote.objects.entries()].find(([name]) => name.includes("/.blob-ownership/"))![1];
    expect(JSON.parse(String(marker.body)).state.phase).toBe(operation === "put" ? "writing" : "deleting");
  } finally { remote.requests.mockRestore(); }
});

for (const operation of ["put", "delete"] as const) for (const stage of ["object", "acknowledgement"] as const) test(`${operation} ${stage} commit followed by a lost reply preserves remote truth`, async () => {
  const remote = fixture();
  try {
    const store = new S3FileStore(options);
    const result = operation === "delete" ? await store.put({ tenant: "acme", data, cleanupOwnership: admission }) : undefined;
    const key = blobKey("acme", createHash("sha256").update(data).digest("hex"));
    const objectName = "owned/" + key, markerName = "owned/.blob-ownership/" + key;
    remote.afterCommit(async (method, name, input) => {
      const target = stage === "object" ? name === objectName && method === operation.toUpperCase()
        : name === markerName && method === "PUT" && JSON.parse(String(input.body)).state.phase === (operation === "put" ? "owned" : "deleted");
      if (target) throw new Error("synthetic reply lost after commit");
    });
    const error = await rejection(() => operation === "put" ? store.put({ tenant: "acme", data, cleanupOwnership: admission }) : store.deleteOwned("acme", key, result!.cleanupProof!));
    expect(store.cleanupFailureSettled(error)).toBe(false);
    expect(remote.objects.has(objectName)).toBe(operation === "put");
    const expectedPhase = stage === "object" ? operation === "put" ? "writing" : "deleting" : operation === "put" ? "owned" : "deleted";
    expect(JSON.parse(String(remote.objects.get(markerName)!.body)).state.phase).toBe(expectedPhase);
    remote.afterCommit(undefined);
    if (stage === "object") {
      await expect(new S3FileStore(options).put({ tenant: "acme", data, cleanupOwnership: admission })).rejects.toThrow("unsettled");
    } else if (operation === "put") {
      expect(await new S3FileStore(options).put({ tenant: "acme", data, cleanupOwnership: admission })).toMatchObject({ existed: true, cleanupProof: { objectId: "version-1" } });
    } else {
      expect(await new S3FileStore(options).deleteOwned("acme", key, result!.cleanupProof!)).toMatchObject({ kind: "retained" });
    }
    expect(remote.requests.mock.calls.filter(([method, name]) => method === operation.toUpperCase() && name === objectName)).toHaveLength(1);
  } finally { remote.requests.mockRestore(); }
});
