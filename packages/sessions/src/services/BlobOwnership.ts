import { z } from "zod";
import { AiErrorCode, newId, PluginDataFieldType, PluginDataFilterOp, PluginDataOrderDirection } from "@agent-harness/core";
import { DEFAULT_TENANT } from "../records";
import type { ISessionUnitOfWork, PluginRecord, SessionFileBlob } from "../index";
import type { BlobCleanupProof, IFilePutInput, IFileStore, IStoredBlob } from "../files/FileStore";
import { DEFAULT_FILE_MAX_BYTES } from "../files/FileStore";
import { collect, hashOfKey, limitOf } from "../files/Layout";
import { SessionConflict } from "../Errors";

export const BLOB_OWNERSHIP_KEY = { tenant: DEFAULT_TENANT, plugin: "session-file-cleanup", collection: "ownership", scopeKind: "global", scopeId: "" } as const;
export const BLOB_CLEANUP_KEY = { ...BLOB_OWNERSHIP_KEY, collection: "blobs" };
export const FileBlobCleanupPhase = { Pending: "pending", Retained: "retained", Cleaned: "cleaned" } as const;
export const BlobPhase = { Open: "open", Retained: "retained", Deleting: "deleting", Deleted: "deleted" } as const;
export const BLOB_COORDINATOR_KEY = { ...BLOB_OWNERSHIP_KEY, collection: "coordinator" };
const SETTLEMENTS = { ...BLOB_OWNERSHIP_KEY, collection: "writer-settlements" };
const proofSchema = z.object({ backendIdentity: z.string().min(1), authorityId: z.string().min(1), generationId: z.string().min(1), objectId: z.string().min(1) });
const schema = z.object({
  tenant: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/), storeKey: z.string(),
  identity: z.string().nullable(), generation: z.string(), verified: z.boolean(),
  authorityId: z.string().nullable().default(null), proof: proofSchema.nullable().default(null),
  state: z.discriminatedUnion("phase", [
    z.object({ phase: z.literal(BlobPhase.Open), writers: z.array(z.object({ token: z.string(), owner: z.string() })) }),
    z.object({ phase: z.literal(BlobPhase.Retained), writers: z.array(z.object({ token: z.string(), owner: z.string() })), reason: z.string() }),
    z.object({ phase: z.literal(BlobPhase.Deleting), operationId: z.string() }),
    z.object({ phase: z.literal(BlobPhase.Deleted) }),
  ]),
});
export type BlobOwnership = z.infer<typeof schema>;
export const blobOwnershipId = (tenant: string, sha256: string): string => JSON.stringify([tenant.toLowerCase().replace(/[. ]+$/, ""), sha256]);
export const blobConflict = (message: string): never => { throw new SessionConflict(AiErrorCode.VersionConflict, message); };
export function canonicalBlob(blob: SessionFileBlob): void {
  if (hashOfKey(blob.tenant, blob.storeKey) !== blob.sha256) blobConflict("blob key differs from its tenant/hash");
}
export function readBlobOwnership(row: PluginRecord): BlobOwnership {
  const data = schema.parse(row.data);
  canonicalBlob(data);
  if (row.id !== blobOwnershipId(data.tenant, data.sha256)) return blobConflict("blob ownership key is inconsistent");
  return data;
}
export async function saveBlobOwnership(uow: ISessionUnitOfWork, row: PluginRecord, data: BlobOwnership): Promise<PluginRecord> {
  const saved = await uow.pluginData.update(BLOB_OWNERSHIP_KEY, row.id, data, row.version);
  if (saved === null) return blobConflict("blob ownership changed; retry with a new transaction");
  return saved;
}
export type RegisteredBlobWrite = {
  readonly store: IFileStore; readonly data: Uint8Array; readonly tenant: string;
  readonly sha256: string; readonly storeKey: string; readonly identity: string | null;
  readonly token: string; readonly generation: string; readonly owner: string; readonly authorityId: string;
};

/** Stage bounded bytes before opening the durable per-blob claim. No hash is guessed for streams. */
export async function stageBlobBytes(input: IFilePutInput): Promise<{ data: Uint8Array; sha256: string; bytes: number }> {
  return await collect(input, limitOf(input, DEFAULT_FILE_MAX_BYTES));
}
export async function registerBlobWriter(uow: ISessionUnitOfWork, store: IFileStore, input: { tenant: string; data: Uint8Array; sha256: string }, owner: string): Promise<RegisteredBlobWrite> {
  const storeKey = `${input.tenant}/${input.sha256.slice(0, 2)}/${input.sha256.slice(2, 4)}/${input.sha256}`;
  canonicalBlob({ ...input, storeKey });
  const identity = await store.cleanupIdentity?.(true) ?? null;
  const coordinator = await blobCoordinator(uow);
  const authorityId = String(coordinator.data["authorityId"]);
  const id = blobOwnershipId(input.tenant, input.sha256);
  let row = await uow.pluginData.get(BLOB_OWNERSHIP_KEY, id);
  if (row === null) {
    row = await uow.pluginData.create(BLOB_OWNERSHIP_KEY, id, {
      tenant: input.tenant, sha256: input.sha256, storeKey, identity, generation: newId(), authorityId, proof: null, verified: false,
      state: identity === null ? { phase: BlobPhase.Retained, writers: [], reason: "backend identity unavailable at creation" } : { phase: BlobPhase.Open, writers: [] },
    }) ?? await uow.pluginData.get(BLOB_OWNERSHIP_KEY, id);
  }
  if (row === null) return blobConflict("blob ownership initialization raced");
  let data = readBlobOwnership(row);
  if (data.state.phase === BlobPhase.Deleting) return blobConflict("blob deletion has not settled; retry attachment after acknowledgement");
  const token = newId();
  const mismatched = identity === null || data.identity !== identity || data.tenant !== input.tenant || data.storeKey !== storeKey || data.authorityId !== authorityId;
  if (data.state.phase === BlobPhase.Deleted) data = { ...data, generation: newId(), proof: null, verified: false, state: { phase: BlobPhase.Open, writers: [] } };
  const writers = data.state.phase === BlobPhase.Open || data.state.phase === BlobPhase.Retained ? data.state.writers : [];
  const state: BlobOwnership["state"] = mismatched || data.state.phase === BlobPhase.Retained
    ? { phase: BlobPhase.Retained, writers: [...writers, { token, owner }], reason: "backend/namespace ownership is ambiguous" }
    : { phase: BlobPhase.Open, writers: [...writers, { token, owner }] };
  await saveBlobOwnership(uow, row, { ...data, state });
  return { ...input, store, storeKey, identity, token, generation: data.generation, owner, authorityId };
}

/** Publish the reference and remove this writer in ONE caller-owned transaction. */
export async function publishBlobWriter(uow: ISessionUnitOfWork, write: RegisteredBlobWrite, result: IStoredBlob): Promise<void> {
  canonicalBlob({ tenant: write.tenant, sha256: result.sha256, storeKey: result.key });
  if (result.key !== write.storeKey || result.sha256 !== write.sha256 || result.bytes !== write.data.byteLength) return blobConflict("blob store returned inconsistent metadata");
  const row = await uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId(write.tenant, write.sha256));
  if (row === null) return blobConflict("blob writer ownership disappeared");
  const data = readBlobOwnership(row);
  if (data.generation !== write.generation || (data.state.phase !== BlobPhase.Open && data.state.phase !== BlobPhase.Retained) || !data.state.writers.some(writer => writer.token === write.token)) return blobConflict("blob writer generation is no longer owned");
  const identity = await write.store.cleanupIdentity?.() ?? null;
  const proof = validBlobProof(data, result.cleanupProof);
  const verified = data.state.phase === BlobPhase.Open && identity !== null && identity === data.identity && identity === write.identity && proof !== null && write.store.deleteOwned !== undefined;
  const writers = data.state.writers.filter(writer => writer.token !== write.token);
  const state: BlobOwnership["state"] = data.state.phase === BlobPhase.Retained || identity === null || identity !== write.identity
    ? { phase: BlobPhase.Retained, writers, reason: "original backend identity is unverified" }
    : { phase: BlobPhase.Open, writers };
  await saveBlobOwnership(uow, row, { ...data, verified, proof, state });
  if (verified) {
    const intent = await uow.pluginData.get(BLOB_CLEANUP_KEY, JSON.stringify([write.tenant, write.sha256, write.storeKey]));
    if (intent?.data["phase"] === FileBlobCleanupPhase.Retained && intent.data["generation"] === data.generation && intent.data["identity"] === data.identity && intent.data["ownership"] === "unverified") {
      if (await uow.pluginData.update(BLOB_CLEANUP_KEY, intent.id, { ...intent.data, phase: FileBlobCleanupPhase.Pending, ownership: "creation", nextAttemptAt: 0, lastError: null }, intent.version) === null) return blobConflict("blob publication acknowledgement changed");
    }
  }
}

/** Branches publish references without put, but still serialize with deletion. */
export async function fenceBlobReference(uow: ISessionUnitOfWork, blob: SessionFileBlob): Promise<void> {
  const row = await uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId(blob.tenant, blob.sha256));
  if (row === null) return; // Legacy blobs have no verified deletion capability.
  canonicalBlob(blob);
  const data = readBlobOwnership(row);
  if (data.state.phase === BlobPhase.Deleting || data.state.phase === BlobPhase.Deleted) return blobConflict("blob reference races deletion; retry the branch");
  if (data.tenant !== blob.tenant || data.storeKey !== blob.storeKey) {
    const writers = data.state.phase === BlobPhase.Open || data.state.phase === BlobPhase.Retained ? data.state.writers : [];
    await saveBlobOwnership(uow, row, { ...data, verified: false, state: { phase: BlobPhase.Retained, writers, reason: "case-equivalent legacy reference is ambiguous" } });
  } else await saveBlobOwnership(uow, row, data);
}

/** For sources with a durable staged reference (captures/artifacts). Timeout wrappers
 * may stop waiting, but the writer stays registered through the actual put promise. */
export async function putOwnedBlob(transaction: <T>(work: (uow: ISessionUnitOfWork) => Promise<T>) => Promise<T>, store: IFileStore, input: IFilePutInput, owner: string, beginActivity?: () => () => void): Promise<IStoredBlob> {
  const finish = beginActivity?.();
  try {
    const staged = await stageBlobBytes(input);
    const write = await transaction(uow => registerBlobWriter(uow, store, { tenant: input.tenant, data: staged.data, sha256: staged.sha256 }, owner));
    const blob = await store.put({ tenant: input.tenant, data: staged.data, sha256: staged.sha256, maxBytes: input.maxBytes, cleanupOwnership: { authorityId: write.authorityId, generationId: write.generation } }).catch(async (error: unknown) => {
      await transaction(uow => settleBlobWriterFailure(uow, write, { kind: "put_failed", error }));
      throw error;
    });
    const publication = await transaction(async uow => {
      try {
        await publishBlobWriter(uow, write, blob);
        return { kind: "published" as const };
      } catch (error) {
        try { await uow.rollback(); }
        catch (rollbackError) { throw new AggregateError([error, rollbackError], "blob publication rollback is unconfirmed; writer remains fenced"); }
        return { kind: "rolled_back" as const, error };
      }
    });
    if (publication.kind === "rolled_back") {
      await transaction(uow => settleBlobWriterFailure(uow, write, { kind: "publication_rolled_back", result: blob }));
      throw publication.error;
    }
    return blob;
  } finally { finish?.(); }
}

export async function blobCoordinator(uow: ISessionUnitOfWork): Promise<PluginRecord> {
  const row = await uow.pluginData.get(BLOB_COORDINATOR_KEY, "database")
    ?? await uow.pluginData.create(BLOB_COORDINATOR_KEY, "database", { authorityId: newId(), sequence: 0 })
    ?? await uow.pluginData.get(BLOB_COORDINATOR_KEY, "database");
  if (row === null || typeof row.data["authorityId"] !== "string" || !Number.isSafeInteger(row.data["sequence"]) || Number(row.data["sequence"]) < 0) return blobConflict("blob coordination authority is unavailable");
  return row;
}
function validBlobProof(data: BlobOwnership, value: unknown): BlobCleanupProof | null {
  const parsed = proofSchema.safeParse(value);
  return parsed.success && parsed.data.backendIdentity === data.identity && parsed.data.authorityId === data.authorityId && parsed.data.generationId === data.generation ? parsed.data : null;
}
export type BlobWriterFailure = { kind: "put_failed"; error: unknown } | { kind: "publication_rolled_back"; result: IStoredBlob };

/** The terminal fact is committed before attempting to release the writer, so a
 * contested CAS can be reconciled after restart without a time-based takeover. */
export async function settleBlobWriterFailure(uow: ISessionUnitOfWork, write: RegisteredBlobWrite, failure: BlobWriterFailure): Promise<boolean> {
  if (failure.kind === "put_failed" && write.store.cleanupWriteFailureSettled?.(failure.error) !== true) return false;
  try {
    const fact = {
      phase: "settled", kind: failure.kind, ownershipId: blobOwnershipId(write.tenant, write.sha256), generation: write.generation,
      token: write.token, owner: write.owner, expectedBytes: write.data.byteLength,
      result: failure.kind === "publication_rolled_back" ? { ...failure.result } : null,
    };
    const recorded = await uow.pluginData.create(SETTLEMENTS, write.token, fact) ?? await uow.pluginData.get(SETTLEMENTS, write.token);
    if (recorded === null || recorded.data["generation"] !== fact.generation || recorded.data["kind"] !== fact.kind || recorded.data["owner"] !== fact.owner || recorded.data["token"] !== fact.token || recorded.data["expectedBytes"] !== fact.expectedBytes) return blobConflict("blob writer terminal fact is unconfirmed");
    await uow.commit();
    const row = await uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId(write.tenant, write.sha256));
    if (row === null) return blobConflict("blob writer ownership acknowledgement disappeared");
    const acknowledged = readBlobOwnership(await reconcileBlobWriterSettlements(uow, row));
    if (acknowledged.generation !== write.generation || (acknowledged.state.phase === BlobPhase.Open || acknowledged.state.phase === BlobPhase.Retained) && acknowledged.state.writers.some(writer => writer.token === write.token)) return blobConflict("blob writer release remains unacknowledged");
    await uow.commit();
    return true;
  } catch (error) {
    // The terminal fact committed above survives; partial acknowledgement writes must not.
    try { await uow.rollback(); }
    catch (rollbackError) { throw new AggregateError([error, rollbackError], "blob writer acknowledgement rollback is unconfirmed"); }
    console.warn("blob writer settlement remains fenced for reconciliation", error);
    return false;
  }
}

export async function reconcileBlobWriterSettlements(uow: ISessionUnitOfWork, row: PluginRecord, selected?: readonly PluginRecord[]): Promise<PluginRecord> {
  const data = readBlobOwnership(row);
  if (data.state.phase !== BlobPhase.Open && data.state.phase !== BlobPhase.Retained || data.state.writers.length === 0) return row;
  const outcomes = selected ?? (await uow.pluginData.query([SETTLEMENTS], { limit: 64, filter: { and: [
    { field: "phase", op: PluginDataFilterOp.Eq, type: PluginDataFieldType.Text, value: "settled" },
    { field: "ownershipId", op: PluginDataFilterOp.Eq, type: PluginDataFieldType.Text, value: row.id },
    { field: "generation", op: PluginDataFilterOp.Eq, type: PluginDataFieldType.Text, value: data.generation },
  ] } })).rows;
  let next: BlobOwnership = data;
  const applied: PluginRecord[] = [];
  for (const outcome of outcomes) {
    const token = outcome.data["token"];
    if (typeof token !== "string" || next.state.phase !== BlobPhase.Open && next.state.phase !== BlobPhase.Retained) continue;
    const writer = next.state.writers.find(writer => writer.token === token && writer.owner === outcome.data["owner"]);
    if (writer === undefined) { applied.push(outcome); continue; }
    const kind = outcome.data["kind"];
    if (kind !== "put_failed" && kind !== "publication_rolled_back") continue;
    let proof = next.proof;
    let verified = next.verified;
    let reason: string | null = null;
    if (kind === "publication_rolled_back") {
      const result = outcome.data["result"];
      if (typeof result === "object" && result !== null) {
        const stored = result as Record<string, unknown>;
        proof = validBlobProof(next, stored["cleanupProof"]);
        verified = next.state.phase === BlobPhase.Open && proof !== null && stored["key"] === next.storeKey && stored["sha256"] === next.sha256 && stored["bytes"] === outcome.data["expectedBytes"];
      } else verified = false;
      if (!verified) reason = "completed put lacks exact object-generation ownership";
    }
    const writers = next.state.writers.filter(writer => writer.token !== token);
    const state: BlobOwnership["state"] = next.state.phase === BlobPhase.Retained || reason !== null
      ? { phase: BlobPhase.Retained, writers, reason: reason ?? "original ownership remains unverified" }
      : { phase: BlobPhase.Open, writers };
    next = { ...next, proof, verified, state };
    applied.push(outcome);
  }
  if (applied.length === 0) return row;
  const saved = await uow.pluginData.update(BLOB_OWNERSHIP_KEY, row.id, next, row.version);
  if (saved === null) return blobConflict("blob writer ownership acknowledgement raced");
  const id = JSON.stringify([next.tenant, next.sha256, next.storeKey]);
  const intent = await uow.pluginData.get(BLOB_CLEANUP_KEY, id);
  const request = { tenant: next.tenant, sha256: next.sha256, storeKey: next.storeKey, identity: next.identity, generation: next.generation,
    phase: next.verified ? FileBlobCleanupPhase.Pending : FileBlobCleanupPhase.Retained, ownership: next.verified ? "creation" : "unverified", attempts: 0, nextAttemptAt: 0, fairOrder: 0 };
  if (intent === null && await uow.pluginData.create(BLOB_CLEANUP_KEY, id, request) === null) return blobConflict("blob settlement intent creation raced");
  else if (intent !== null && (intent.data["generation"] !== next.generation || intent.data["phase"] === FileBlobCleanupPhase.Retained && next.verified) && await uow.pluginData.update(BLOB_CLEANUP_KEY, id, request, intent.version) === null) return blobConflict("blob settlement intent acknowledgement raced");
  for (const outcome of applied) if (await uow.pluginData.update(SETTLEMENTS, outcome.id, { ...outcome.data, phase: "applied" }, outcome.version) === null) return blobConflict("blob writer settlement acknowledgement raced");
  return saved;
}

/** Reconcile terminal facts even when failed publication produced no file row or
 * cleanup ticket. Fair rotation and key grouping bound total work to limit facts. */
export async function reconcileQueuedBlobWriterSettlements(uow: ISessionUnitOfWork, limit: number): Promise<void> {
  const found = (await uow.pluginData.query([SETTLEMENTS], { limit: Math.min(64, limit),
    filter: { field: "phase", op: PluginDataFilterOp.Eq, type: PluginDataFieldType.Text, value: "settled" },
    order: [{ field: "fairOrder", dir: PluginDataOrderDirection.Asc, type: PluginDataFieldType.Int }],
  })).rows;
  if (found.length === 0) return;
  const coordinator = await blobCoordinator(uow);
  let ordinal = Number(coordinator.data["sequence"]) + 1;
  if (!Number.isSafeInteger(ordinal + found.length) || await uow.pluginData.update(BLOB_COORDINATOR_KEY, coordinator.id, { ...coordinator.data, sequence: ordinal + found.length }, coordinator.version) === null) return blobConflict("blob writer settlement scheduling raced");
  const groups = new Map<string, PluginRecord[]>();
  for (const outcome of found) {
    const rotated = await uow.pluginData.update(SETTLEMENTS, outcome.id, { ...outcome.data, fairOrder: ordinal++ }, outcome.version);
    if (rotated === null) continue;
    const id = rotated.data["ownershipId"];
    if (typeof id !== "string") continue;
    const group = groups.get(id) ?? [];
    group.push(rotated);
    groups.set(id, group);
  }
  for (const [id, outcomes] of groups) {
    const row = await uow.pluginData.get(BLOB_OWNERSHIP_KEY, id);
    if (row === null) continue;
    const data = readBlobOwnership(row);
    const matching = outcomes.filter(outcome => outcome.data["generation"] === data.generation);
    if (matching.length > 0) await reconcileBlobWriterSettlements(uow, row, matching);
  }
}
