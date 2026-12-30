import { z } from "zod";
import { newId } from "@agent-harness/core/Authoring";
import type { BlobCleanupProof } from "./FileStore";
import { FileStoreError } from "./FileStore";
import { S3Requests, s3Failure } from "./S3Requests";

export const S3BlobPhase = { Writing: "writing", Owned: "owned", Retained: "retained", Deleting: "deleting", Deleted: "deleted" } as const;
const proof = z.object({ backendIdentity: z.string().min(1), authorityId: z.string().min(1), generationId: z.string().min(1), objectId: z.string().min(1).max(2048).refine(value => value !== "null" && value.trim() === value) }).strict();
const state = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal(S3BlobPhase.Writing) }).strict(),
  z.object({ phase: z.literal(S3BlobPhase.Owned), proof }).strict(),
  z.object({ phase: z.literal(S3BlobPhase.Retained) }).strict(),
  z.object({ phase: z.literal(S3BlobPhase.Deleting), proof }).strict(),
  z.object({ phase: z.literal(S3BlobPhase.Deleted) }).strict(),
]);
const record = z.object({ revision: z.string().min(1), state }).strict();
export type S3BlobState = z.infer<typeof state>;
export type S3BlobClaim = { readonly etag: string; readonly state: S3BlobState };
export const sameS3Proof = (a: BlobCleanupProof, b: BlobCleanupProof): boolean => a.backendIdentity === b.backendIdentity && a.authorityId === b.authorityId && a.generationId === b.generationId && a.objectId === b.objectId;
export const s3Version = (value: string | null): value is string => value !== null && value !== "" && value !== "null" && value.length <= 2048 && value.trim() === value;

/** Durable CAS fence across independent application databases. Never delete or expire its records.
 * writing/deleting survive crashes as blocked states; no timeout can prove native completion. */
export class S3BlobOwnership {
  constructor(private readonly requests: S3Requests, private readonly name: string) {}
  async read(): Promise<S3BlobClaim | null> {
    const response = await this.requests.request("GET", this.name);
    if (response.status === 404) { await response.body?.cancel(); return null; }
    if (!response.ok) { await response.body?.cancel(); throw s3Failure(response); }
    const etag = response.headers.get("etag");
    if (!etag || !response.body) { await response.body?.cancel(); throw new FileStoreError("store_failed", "s3 ownership receipt is unavailable"); }
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > 16_384) throw new FileStoreError("store_failed", "s3 ownership record is oversized");
        parts.push(next.value);
      }
    } finally { await reader.cancel(); reader.releaseLock(); }
    const parsed = record.parse(JSON.parse(await new Blob(parts).text()));
    return { etag, state: parsed.state };
  }
  async change(prior: S3BlobClaim | null, state: S3BlobState): Promise<S3BlobClaim | null> {
    // A fresh revision prevents ETag ABA even for identical successive states.
    const response = await this.requests.request("PUT", this.name, { body: JSON.stringify({ revision: newId(), state }), headers: { "content-type": "application/json", ...(prior === null ? { "if-none-match": "*" } : { "if-match": prior.etag }) } });
    await response.body?.cancel();
    if (response.status === 409 || response.status === 412) return null;
    if (!response.ok) throw s3Failure(response);
    const etag = response.headers.get("etag");
    if (!etag) throw new FileStoreError("store_failed", "s3 conditional write receipt is unavailable");
    return { etag, state };
  }
}
