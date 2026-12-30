import { afterEach, expect, spyOn, test } from "bun:test";
import { chmod, lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deferred, withTimeout } from "@agent-harness/core/Async";
import { LocalFileStore } from "@agent-harness/sessions/FileStores";
import type { BlobCleanupProof } from "@agent-harness/sessions/Authoring";
import { LocalBlobOwnership, LocalBlobPhase } from "@agent-harness/sessions/files/LocalOwnership";
import { FileStoreError } from "@agent-harness/sessions/files/FileStore";
import type { Database, DatabaseOptions } from "bun:sqlite";
import { newPrivateLocalRoot, nativeLocalDaclInput } from "./LocalPrivateRoot";
import { windowsPrivateNamespace } from "@agent-harness/sessions/files/LocalWindowsDacl";

const roots: string[] = [];
const data = new TextEncoder().encode("immutable local bytes");
const input = { tenant: "tenant", data, cleanupOwnership: { authorityId: "authority-a", generationId: "generation-a" } };
async function fixture(trusted = true) {
  const root = trusted ? newPrivateLocalRoot("local-owned-", path => roots.push(path)) : await mkdtemp(join(tmpdir(), "local-untrusted-"));
  if (!trusted) roots.push(root);
  return { root, store: new LocalFileStore({ directory: root }) };
}
function proofOf(value: { cleanupProof?: BlobCleanupProof }): BlobCleanupProof {
  if (!value.cleanupProof) throw new Error("fixture expected local creation proof");
  return value.cleanupProof;
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

test("local proof survives a new store instance and preserves canonical dedup, range and head", async () => {
  const { root, store } = await fixture();
  const first = await store.put(input);
  const restarted = new LocalFileStore({ directory: root });
  expect(await restarted.put(input)).toMatchObject({ existed: true, key: first.key, cleanupProof: proofOf(first) });
  expect(await restarted.head(input.tenant, first.key)).toEqual({ bytes: data.byteLength });
  expect(await new Response(await restarted.get(input.tenant, first.key, { start: 2, end: 9 })).text()).toBe("mutable");
  expect(await restarted.deleteOwned(input.tenant, first.key, proofOf(first))).toEqual({ kind: "deleted", deleted: true });
  expect(await store.head(input.tenant, first.key)).toBeNull();
});

test("a settled deletion cannot delete a later immutable object at the same canonical key", async () => {
  const { store } = await fixture();
  const first = await store.put(input);
  await store.deleteOwned(input.tenant, first.key, proofOf(first));
  const replacement = await store.put({ ...input, cleanupOwnership: { ...input.cleanupOwnership, generationId: "generation-b" } });
  expect(proofOf(replacement).objectId).not.toBe(proofOf(first).objectId);
  expect(await store.deleteOwned(input.tenant, first.key, proofOf(first))).toMatchObject({ kind: "retained" });
  expect(await store.head(input.tenant, replacement.key)).not.toBeNull();
});

test("independent authorities retain a shared immutable object durably", async () => {
  const { root, store } = await fixture();
  const first = await store.put(input);
  const other = new LocalFileStore({ directory: root });
  const shared = await other.put({ ...input, cleanupOwnership: { authorityId: "authority-b", generationId: "generation-b" } });
  expect(shared).toMatchObject({ key: first.key, existed: true });
  expect(shared.cleanupProof).toBeUndefined();
  expect(await new LocalFileStore({ directory: root }).deleteOwned(input.tenant, first.key, proofOf(first))).toMatchObject({ kind: "retained" });
  expect(new Uint8Array(await new Response(await other.get(input.tenant, first.key)).arrayBuffer())).toEqual(data);
});

for (const owner of ["foreign", "same"] as const) {
  test("local deletion excludes a concurrent " + owner + " writer until settlement", async () => {
    const { root, store } = await fixture();
    const first = await store.put(input);
    const internals = store as unknown as { ownership: LocalBlobOwnership };
    const acquire = internals.ownership.acquire.bind(internals.ownership);
    const entered = deferred(), release = deferred();
    const held = spyOn(internals.ownership, "acquire").mockImplementationOnce(async slot => {
      const claim = await acquire(slot); entered.resolve(); await release.promise; return claim;
    });
    const other = new LocalFileStore({ directory: root });
    const otherOwner = (other as unknown as { ownership: LocalBlobOwnership }).ownership;
    const otherAcquire = otherOwner.acquire.bind(otherOwner);
    const writerEntered = deferred();
    const writerAdmission = spyOn(otherOwner, "acquire").mockImplementation(async slot => { writerEntered.resolve(); return otherAcquire(slot); });
    const deleting = store.deleteOwned(input.tenant, first.key, proofOf(first));
    let completed = false;
    let writing: ReturnType<LocalFileStore["put"]> | undefined;
    try {
      await entered.promise;
      writing = other.put({ ...input, cleanupOwnership: owner === "same" ? input.cleanupOwnership : { authorityId: "authority-b", generationId: "generation-b" } }).then(value => { completed = true; return value; });
      await writerEntered.promise;
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(completed).toBe(false);
      release.resolve(); await deleting;
      const replacement = await writing;
      expect(proofOf(replacement).objectId).not.toBe(proofOf(first).objectId);
      expect(await store.deleteOwned(input.tenant, first.key, proofOf(first))).toMatchObject({ kind: "retained" });
    } finally { release.resolve(); await deleting.catch(() => undefined); await writing?.catch(() => undefined); held.mockRestore(); writerAdmission.mockRestore(); }
  });
}

test("canonical replacement is retained and is never unlinked by owned cleanup", async () => {
  const { root, store } = await fixture();
  const first = await store.put(input);
  const path = join(root, first.key);
  await writeFile(path, "replacement");
  expect(await store.deleteOwned(input.tenant, first.key, proofOf(first))).toMatchObject({ kind: "retained" });
  expect(await readFile(path, "utf8")).toBe("replacement");
});

test("legacy canonical files stay readable and never acquire creation proof", async () => {
  const { root, store } = await fixture();
  const legacy = await store.put({ tenant: input.tenant, data });
  expect(legacy.cleanupProof).toBeUndefined();
  const restarted = new LocalFileStore({ directory: root });
  expect((await restarted.put(input)).cleanupProof).toBeUndefined();
  expect(new Uint8Array(await new Response(await restarted.get(input.tenant, legacy.key)).arrayBuffer())).toEqual(data);
  expect(await restarted.deleteOwned(input.tenant, legacy.key, { backendIdentity: (await store.cleanupIdentity())!, authorityId: "authority-a", generationId: "generation-a", objectId: "unproven" })).toMatchObject({ kind: "retained" });
  expect(await readFile(join(root, legacy.key))).toEqual(Buffer.from(data));
});

test("an acknowledgement crash leaves the native operation fenced across restart", async () => {
  const { root, store } = await fixture();
  const first = await store.put(input);
  const internals = store as unknown as { ownership: LocalBlobOwnership };
  const failing = spyOn(internals.ownership, "finish").mockImplementationOnce(() => { throw new Error("fixture native acknowledgement crash"); });
  try {
    let failure: unknown;
    try { await store.deleteOwned(input.tenant, first.key, proofOf(first)); } catch (error) { failure = error; }
    expect(store.cleanupFailureSettled(failure)).toBe(false);
    const restarted = new LocalFileStore({ directory: root });
    await expect(restarted.put(input)).rejects.toThrow("ownership is busy or unconfirmed");
  } finally { failing.mockRestore(); }
}, 10_000);


test("concurrent local collectors settle one physical generation once", async () => {
  const { root, store } = await fixture();
  const first = await store.put(input);
  const other = new LocalFileStore({ directory: root });
  const results = await Promise.all([store.deleteOwned(input.tenant, first.key, proofOf(first)), other.deleteOwned(input.tenant, first.key, proofOf(first))]);
  expect(results.filter(result => result.kind === "deleted" && result.deleted)).toHaveLength(1);
  expect(results.filter(result => result.kind === "deleted" && !result.deleted)).toHaveLength(1);
});

test("a replacement at the private object name is restored and never unlinked as the old object", async () => {
  const { root, store } = await fixture();
  const first = await store.put(input);
  const path = join(root, ".local-blobs", "objects", proofOf(first).objectId, "blob");
  const original = join(root, "original-fixture");
  await import("node:fs/promises").then(fs => fs.rename(path, original));
  await writeFile(path, "private replacement");
  expect(await store.deleteOwned(input.tenant, first.key, proofOf(first))).toMatchObject({ kind: "retained" });
  expect(await readFile(path, "utf8")).toBe("private replacement");
  expect((await lstat(path)).nlink).toBe(1);
  expect(await readFile(original)).toEqual(Buffer.from(data));
});


for (const representation of ["admitted", "legacy"] as const) {
  test("tenant case aliases never borrow another exact key's " + representation + " data", async () => {
    const { store } = await fixture();
    const first = await store.put(representation === "admitted" ? input : { tenant: input.tenant, data });
    const aliasTenant = "TENANT", aliasKey = first.key.replace(input.tenant + "/", aliasTenant + "/");
    for (const range of [undefined, { start: 2, end: 9 }]) {
      try {
        const stream = await store.get(aliasTenant, aliasKey, range);
        if (stream !== null) await stream.cancel();
        expect(stream).toBeNull();
      } catch (error) { if (!(error instanceof FileStoreError) || error.code !== "invalid_key") throw error; }
    }
    try { expect(await store.head(aliasTenant, aliasKey)).toBeNull(); }
    catch (error) { if (!(error instanceof FileStoreError) || error.code !== "invalid_key") throw error; }
    try { expect(await store.delete(aliasTenant, aliasKey)).toBe(false); }
    catch (error) { if (!(error instanceof FileStoreError) || error.code !== "invalid_key") throw error; }
    const proof = first.cleanupProof ?? { backendIdentity: (await store.cleanupIdentity())!, ...input.cleanupOwnership, objectId: "unproven" };
    expect(await store.deleteOwned(aliasTenant, aliasKey, proof)).toMatchObject({ kind: "retained" });
    try {
      const alias = await store.put({ ...input, tenant: aliasTenant });
      expect(alias).toMatchObject({ key: aliasKey, existed: false });
      expect(alias.cleanupProof).toBeUndefined();
      expect(new Uint8Array(await new Response(await store.get(aliasTenant, aliasKey)).arrayBuffer())).toEqual(data);
      expect(await store.delete(aliasTenant, aliasKey)).toBe(true);
    } catch (error) { if (!(error instanceof FileStoreError) || error.code !== "invalid_key") throw error; }
    expect(new Uint8Array(await new Response(await store.get(input.tenant, first.key)).arrayBuffer())).toEqual(data);
  });
}

for (const level of [0, 1, 2]) {
  test("legacy paths reject linked directory level " + level + " before reads, links or deletion", async () => {
    const { root, store } = await fixture();
    const first = await store.put({ tenant: input.tenant, data });
    const parts = first.key.split("/");
    const ancestor = join(root, ...parts.slice(0, level + 1));
    const outside = await mkdtemp(join(tmpdir(), "local-linked-outside-")); roots.push(outside);
    const linkedFile = join(outside, ...parts.slice(level + 1));
    await mkdir(join(linkedFile, ".."), { recursive: true });
    await writeFile(linkedFile, "outside bytes");
    await import("node:fs/promises").then(fs => fs.rename(ancestor, join(root, "original-directory")));
    await symlink(outside, ancestor, process.platform === "win32" ? "junction" : "dir");
    await expect(store.get(input.tenant, first.key)).rejects.toMatchObject({ code: "invalid_key" });
    await expect(store.get(input.tenant, first.key, { start: 1, end: 3 })).rejects.toMatchObject({ code: "invalid_key" });
    await expect(store.head(input.tenant, first.key)).rejects.toMatchObject({ code: "invalid_key" });
    await expect(store.put(input)).rejects.toMatchObject({ code: "invalid_key" });
    await expect(store.delete(input.tenant, first.key)).rejects.toMatchObject({ code: "invalid_key" });
    expect(await readFile(linkedFile, "utf8")).toBe("outside bytes");
  });
}

test("unverified private namespace permissions never issue a creation proof", async () => {
  const { root, store } = await fixture(false);
  if (process.platform !== "win32") await chmod(root, 0o777);
  try {
    const stored = await store.put(input);
    expect(stored.cleanupProof).toBeUndefined();
    expect(await store.deleteOwned(input.tenant, stored.key, { backendIdentity: (await store.cleanupIdentity())!, ...input.cleanupOwnership, objectId: "unproven" })).toMatchObject({ kind: "retained" });
    expect(await store.head(input.tenant, stored.key)).not.toBeNull();
  } finally { if (process.platform !== "win32") await chmod(root, 0o700); }
});

for (const resolution of ["released", "bounded_refusal"] as const) {
  test("SQLite acknowledgement contention keeps the same operation and revision: " + resolution, async () => {
    const { root } = await fixture();
    const owner = new LocalBlobOwnership(root);
    const claim = await owner.acquire("ack-fixture");
    const { Database } = await import("bun:sqlite");
    const path = join(root, ".local-blobs", "ownership.sqlite");
    const reader = new Database(path, { readonly: true });
    reader.exec("BEGIN");
    reader.query("SELECT record FROM local_blobs").all();
    const internals = owner as unknown as { open(options: DatabaseOptions): Promise<Database> };
    const open = internals.open.bind(internals);
    const blocked = deferred();
    let commits = 0;
    const opening = spyOn(internals, "open").mockImplementation(async options => {
      const db = await open(options);
      return new Proxy(db, { get(target, property) {
        if (property === "exec") return (sql: string) => {
          if (sql === "COMMIT") {
            commits += 1;
            try { return target.exec(sql); } catch (error) { blocked.resolve(); throw error; }
          }
          return target.exec(sql);
        };
        const value = Reflect.get(target, property); return typeof value === "function" ? value.bind(target) : value;
      } });
    });
    const settling = owner.finish(claim, { phase: LocalBlobPhase.Empty }).then(() => ({ kind: "done" as const }), error => ({ kind: "failed" as const, error }));
    let released = false;
    try {
      await withTimeout(1, () => blocked.promise);
      if (resolution === "released") { reader.exec("COMMIT"); reader.close(); released = true; }
      const result = await settling;
      expect(result.kind).toBe(resolution === "released" ? "done" : "failed");
      expect(commits).toBeGreaterThan(1);
      if (!released) { reader.exec("COMMIT"); reader.close(); released = true; }
      const inspect = new Database(path, { readonly: true });
      try {
        const row = inspect.query<{ revision: number; operationId: string | null }, []>("SELECT revision, operation_id AS operationId FROM local_blobs").get();
        expect(row).toEqual({ revision: claim.revision + (resolution === "released" ? 1 : 0), operationId: resolution === "released" ? null : claim.operationId });
      } finally { inspect.close(); }
    } finally { if (!released) { reader.exec("ROLLBACK"); reader.close(); } await settling; opening.mockRestore(); }
  }, 10_000);
}

// G00-full discovers this existing .test.ts; Windows cases call the production
// native capability rather than a descriptor-policy mock.
for (const trusted of [true, false]) {
  test.skipIf(process.platform !== "win32")("native Windows verifier " + (trusted ? "accepts a protected non-ASCII root" : "refuses a separate untrusted root"), async () => {
    const { root } = await fixture(trusted);
    expect(await windowsPrivateNamespace(root, [], [])).toBe(trusted);
  });
}

for (const malformed of ["bad_sequence", "overlong", "lone_continuation", "invalid_json", "utf16"] as const) {
  test.skipIf(process.platform !== "win32")("native Windows stdin refuses " + malformed + " before path inspection", async () => {
    const { root } = await fixture();
    // Escape the valid path to ASCII so an old code-page reader would still
    // locate it. Invalid UTF-8 is in an otherwise unused JSON string: replacing
    // its bytes would wrongly permit verification of that existing safe root.
    const json = JSON.stringify({ root, directories: [], files: [] }).replace(/[^\x00-\x7f]/g, character => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"));
    const invalid = malformed === "bad_sequence" ? [0xc3, 0x28] : malformed === "overlong" ? [0xc0, 0xaf] : [0x80];
    const inputBytes = malformed === "invalid_json" ? Buffer.from('{"root":')
      : malformed === "utf16" ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, "utf16le")])
      : Buffer.concat([Buffer.from(json.slice(0, -1) + ',"note":"'), Buffer.from(invalid), Buffer.from('"}')]);
    expect(nativeLocalDaclInput(inputBytes)).toEqual({ exitCode: 0, output: "local_acl_refused" });
  });
}
