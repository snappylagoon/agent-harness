import { newId } from "@agent-harness/core/Authoring";
import { DEFAULT_FILE_MAX_BYTES } from "./FileStore";
import type { BlobCleanupProof, IFilePutInput, IFileRange, IFileStore, IStoredBlob, OwnedBlobDeleteResult } from "./FileStore";
import { blobKey, clampRange, collect, hashOfKey, limitOf, streamOf } from "./Layout";

const MemoryOwner = { Owned: "owned", Retained: "retained" } as const;
type MemoryGeneration = { phase: typeof MemoryOwner.Owned; proof: BlobCleanupProof } | { phase: typeof MemoryOwner.Retained; reason: string };
export class MemoryFileStore implements IFileStore {
  readonly kind = "memory";
  cleanupFailureSettled(_error: unknown): boolean { return true; }
  cleanupWriteFailureSettled(_error: unknown): boolean { return true; }
  private readonly namespace = newId();
  async cleanupIdentity(): Promise<string> { return "memory:" + this.namespace; }
  private readonly tenants = new Map<string, Map<string, Uint8Array>>();
  private readonly generations = new Map<string, MemoryGeneration>();
  private readonly gates = new Map<string, Promise<void>>();

  private async exclusive<T>(key: string, work: () => T | Promise<T>): Promise<T> {
    const prior = this.gates.get(key);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    this.gates.set(key, gate);
    await prior;
    try { return await work(); }
    finally { release(); if (this.gates.get(key) === gate) this.gates.delete(key); }
  }
  async put(input: IFilePutInput): Promise<IStoredBlob> {
    blobKey(input.tenant, "0".repeat(64));
    const { data, sha256, bytes } = await collect(input, limitOf(input, DEFAULT_FILE_MAX_BYTES));
    const key = blobKey(input.tenant, sha256);
    return await this.exclusive<IStoredBlob>(key, () => {
      let blobs = this.tenants.get(input.tenant);
      if (blobs === undefined) { blobs = new Map(); this.tenants.set(input.tenant, blobs); }
      const existed = blobs.has(sha256);
      const admission = input.cleanupOwnership;
      if (!existed) {
        blobs.set(sha256, data);
        this.generations.set(key, admission === undefined ? { phase: MemoryOwner.Retained, reason: "uncoordinated put" } : { phase: MemoryOwner.Owned, proof: {
          backendIdentity: "memory:" + this.namespace, authorityId: admission.authorityId, generationId: admission.generationId, objectId: newId(),
        } });
      }
      const generation = this.generations.get(key);
      if (generation?.phase === MemoryOwner.Owned && (admission === undefined || generation.proof.authorityId !== admission.authorityId || generation.proof.generationId !== admission.generationId)) this.generations.set(key, { phase: MemoryOwner.Retained, reason: "another coordination authority admitted this object" });
      const current = this.generations.get(key);
      return { key, sha256, bytes, existed, ...(current?.phase === MemoryOwner.Owned ? { cleanupProof: { ...current.proof } } : {}) };
    });
  }
  async get(tenant: string, key: string, range?: IFileRange): Promise<ReadableStream<Uint8Array> | null> {
    const data = this.tenants.get(tenant)?.get(hashOfKey(tenant, key));
    if (data === undefined) return null;
    const { start, end } = clampRange(range, data.byteLength);
    return streamOf(data.slice(start, end));
  }
  async head(tenant: string, key: string): Promise<{ readonly bytes: number } | null> {
    const data = this.tenants.get(tenant)?.get(hashOfKey(tenant, key));
    return data === undefined ? null : { bytes: data.byteLength };
  }
  async delete(tenant: string, key: string): Promise<boolean> {
    const sha256 = hashOfKey(tenant, key);
    this.generations.delete(key);
    return this.tenants.get(tenant)?.delete(sha256) ?? false;
  }
  async deleteOwned(tenant: string, key: string, proof: BlobCleanupProof): Promise<OwnedBlobDeleteResult> {
    hashOfKey(tenant, key);
    return await this.exclusive<OwnedBlobDeleteResult>(key, async () => {
      if (!this.tenants.get(tenant)?.has(hashOfKey(tenant, key))) return { kind: "deleted", deleted: false };
      const generation = this.generations.get(key);
      const held = generation?.phase === MemoryOwner.Owned ? generation.proof : null;
      if (held === null || held.backendIdentity !== proof.backendIdentity || held.authorityId !== proof.authorityId || held.generationId !== proof.generationId || held.objectId !== proof.objectId) return { kind: "retained", reason: "memory object generation or coordination authority changed" };
      // Every put waits on this same gate through the actual override's promise.
      return { kind: "deleted", deleted: await this.delete(tenant, key) };
    });
  }
  async presign(tenant: string, key: string, _options: { readonly expiresSeconds: number }): Promise<string | null> {
    hashOfKey(tenant, key); return null;
  }
}
