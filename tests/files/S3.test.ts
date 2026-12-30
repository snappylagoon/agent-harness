import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { S3Requests } from "@agent-harness/sessions/files/S3Requests";

import { S3FileStore } from "@agent-harness/sessions/files/S3";
import { minioServer, versionedMinioBucket } from "../db/MinIO";
import { fileStoreRules } from "./FileStoreContract";

setDefaultTimeout(60_000);
const server = await minioServer();
afterAll(async () => await server?.stop());
if (server === null) {
  console.warn("S3 file store: skipped, Docker is not reachable (set S3_TEST_URL=http://access:secret@host:port/bucket to run it)");
}

describe.skipIf(server === null)("the s3 file store", () => {
  fileStoreRules("s3", async () => ({
    store: new S3FileStore({
      bucket: server!.bucket,
      endpoint: server!.endpoint,
      region: "us-east-1",
      accessKeyId: server!.accessKeyId,
      secretAccessKey: server!.secretAccessKey,
      prefix: "t/",
    }),
    presigns: true,
  }));
});

const versionedBucket = server === null ? null : await versionedMinioBucket(server);
const admission = { authorityId: "fixture-database-a", generationId: "fixture-generation-a" };
const bytes = new TextEncoder().encode("versioned S3 ownership");
const open = (bucket: string) => new S3FileStore({ ...server!, bucket, region: "us-east-1", prefix: `owned-${randomUUID()}/` });

test.skipIf(versionedBucket === null)("versioned MinIO deletes only the PUT version, preserving a replacement", async () => {
  const store = open(versionedBucket!);
  const result = await store.put({ tenant: "acme", data: bytes, cleanupOwnership: admission });
  expect(result.cleanupProof?.objectId).toBeString();
  expect(result.cleanupProof?.objectId).not.toBe("null");
  const requests = new S3Requests(store.options);
  const replacement = await requests.request("PUT", store.options.prefix! + result.key, { body: bytes });
  const replacementVersion = replacement.headers.get("x-amz-version-id");
  await replacement.body?.cancel();
  expect(replacement.ok).toBe(true);
  expect(replacementVersion).not.toBe(result.cleanupProof!.objectId);
  expect(await store.deleteOwned("acme", result.key, result.cleanupProof!)).toEqual({ kind: "deleted", deleted: true });
  const removed = await requests.request("HEAD", store.options.prefix! + result.key, { query: { versionId: result.cleanupProof!.objectId } });
  await removed.body?.cancel();
  expect(removed.status).toBe(404);
  expect(await store.head("acme", result.key)).toEqual({ bytes: bytes.byteLength });
});

test.skipIf(versionedBucket === null)("independent database admission retains a versioned MinIO blob", async () => {
  const store = open(versionedBucket!);
  const result = await store.put({ tenant: "acme", data: bytes, cleanupOwnership: admission });
  const foreign = new S3FileStore(store.options);
  const reused = await foreign.put({ tenant: "acme", data: bytes, cleanupOwnership: { authorityId: "fixture-database-b", generationId: "fixture-generation-b" } });
  expect(reused.existed).toBe(true);
  expect(reused.cleanupProof).toBeUndefined();
  expect(await store.deleteOwned("acme", result.key, result.cleanupProof!)).toMatchObject({ kind: "retained" });
  expect(await foreign.head("acme", result.key)).toEqual({ bytes: bytes.byteLength });
});

test.skipIf(server === null || server.image === "external")("unversioned S3 admission retains bytes without a cleanup proof", async () => {
  const store = open(server!.bucket);
  const result = await store.put({ tenant: "acme", data: bytes, cleanupOwnership: admission });
  expect(result.cleanupProof).toBeUndefined();
  expect(await store.head("acme", result.key)).toEqual({ bytes: bytes.byteLength });
});

test.skipIf(versionedBucket === null)("versioned MinIO releases a last-reference owned object", async () => {
  const store = open(versionedBucket!);
  const result = await store.put({ tenant: "acme", data: bytes, cleanupOwnership: admission });
  expect(result.cleanupProof).toBeDefined();
  expect(await store.deleteOwned("acme", result.key, result.cleanupProof!)).toEqual({ kind: "deleted", deleted: true });
  expect(await store.head("acme", result.key)).toBeNull();
  expect(await store.deleteOwned("acme", result.key, result.cleanupProof!)).toMatchObject({ kind: "retained" });
});
