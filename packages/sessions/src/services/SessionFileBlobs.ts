import { AiErrorCode, PluginDataFieldType, PluginDataFilterOp, PluginDataOrderDirection } from "@agent-harness/core";
import { SessionConflict } from "../Errors";
import type { ISessionUnitOfWork, PluginRecord, SessionFileBlob } from "../index";
import type { IFileStore } from "../files/FileStore";
import type { SessionEnv } from "./Support";
import { BLOB_CLEANUP_KEY, BLOB_COORDINATOR_KEY, BLOB_OWNERSHIP_KEY, BlobPhase, FileBlobCleanupPhase, blobCoordinator, blobOwnershipId, reconcileQueuedBlobWriterSettlements, canonicalBlob, readBlobOwnership, saveBlobOwnership } from "./BlobOwnership";

export type FileBlobFailure = { readonly tenant: string; readonly storeKey: string; readonly error: unknown };
export type FileBlobReport = { readonly examined: number; readonly released: number; readonly kept: number; readonly rowsPurged: number; readonly failed: readonly FileBlobFailure[] };
const NOTHING: FileBlobReport = { examined: 0, released: 0, kept: 0, rowsPurged: 0, failed: [] };
const CLEANUP = BLOB_CLEANUP_KEY;
const CleanupPhase = FileBlobCleanupPhase;
const blobId = (blob: SessionFileBlob): string => JSON.stringify([blob.tenant, blob.sha256, blob.storeKey]);
export type CollectFileBlobsInput = { readonly limit: number };

/** FK-free intent. Identity is copied from creation evidence, never current configuration. */
async function queue(uow: ISessionUnitOfWork, handles: readonly SessionFileBlob[]): Promise<void> {
  for (const blob of new Map(handles.map(handle => [blobId(handle), handle])).values()) {
    const id = (() => { try { canonicalBlob(blob); return blobOwnershipId(blob.tenant, blob.sha256); } catch { return null; } })();
    const ownership = id === null ? null : await uow.pluginData.get(BLOB_OWNERSHIP_KEY, id);
    const proof = ownership === null ? null : readBlobOwnership(ownership);
    const prior = await uow.pluginData.get(CLEANUP, blobId(blob));
    if (prior !== null && prior.data["generation"] === proof?.generation) continue;
    const data = {
      ...blob, phase: proof?.verified === true && proof.identity !== null ? CleanupPhase.Pending : CleanupPhase.Retained,
      identity: proof?.identity ?? null, generation: proof?.generation ?? null, ownership: proof?.verified === true ? "creation" : "unverified",
      attempts: 0, nextAttemptAt: 0, fairOrder: 0, lastError: proof?.verified === true ? null : "verified original creation evidence is unavailable",
    };
    const saved = prior === null ? await uow.pluginData.create(CLEANUP, blobId(blob), data) : await uow.pluginData.update(CLEANUP, blobId(blob), data, prior.version);
    if (saved === null) throw new SessionConflict(AiErrorCode.VersionConflict, "blob cleanup intent changed; retry transaction");
  }
}
export async function queueSessionFileBlobCleanup(env: SessionEnv, handles: readonly SessionFileBlob[]): Promise<void> { await queue(env.uow, handles); }

async function attempt(uow: ISessionUnitOfWork, store: IFileStore, ticket: PluginRecord, now: number): Promise<FileBlobReport> {
  const { tenant, sha256, storeKey, generation, identity } = ticket.data;
  if (typeof tenant !== "string" || typeof sha256 !== "string" || typeof storeKey !== "string") return NOTHING;
  const blob = { tenant, sha256, storeKey };
  const kept = { ...NOTHING, examined: 1, kept: 1 };
  const retain = async (reason: string): Promise<FileBlobReport> => {
    if (await uow.pluginData.update(CLEANUP, ticket.id, { ...ticket.data, phase: CleanupPhase.Retained, ownership: ticket.data["ownership"] === "creation" ? "creation" : "unverified", lastError: reason }, ticket.version) === null) throw new SessionConflict(AiErrorCode.VersionConflict, "blob cleanup acknowledgement changed");
    return { ...kept, failed: [{ tenant, storeKey, error: new Error(reason) }] };
  };
  try { canonicalBlob(blob); } catch { return await retain("blob tenant/hash key is not canonical"); }
  if (ticket.id !== blobId(blob) || typeof identity !== "string" || typeof generation !== "string" || ticket.data["ownership"] !== "creation") return await retain("blob creation evidence is ambiguous");
  const row = await uow.pluginData.get(BLOB_OWNERSHIP_KEY, blobOwnershipId(tenant, sha256));
  if (row === null) return await retain("blob creation ownership is unavailable");
  const data = readBlobOwnership(row);
  if (data.identity !== identity || data.generation !== generation || data.storeKey !== storeKey || data.tenant !== tenant || !data.verified || data.state.phase === BlobPhase.Retained) return await retain("original verified backend/generation is unavailable");
  if (data.state.phase === BlobPhase.Deleting) return { ...kept, failed: [{ tenant, storeKey, error: new Error("blob delete completion remains unconfirmed") }] }; // Never steal an uncertain operation.
  let backendIdentity: string | null | undefined;
  try { backendIdentity = await store.cleanupIdentity?.(); } catch (error) {
    const attempts = Number(ticket.data["attempts"] ?? 0) + 1;
    if (await uow.pluginData.update(CLEANUP, ticket.id, { ...ticket.data, attempts, phase: CleanupPhase.Pending, nextAttemptAt: now + Math.min(60_000, 1000 * 2 ** Math.min(attempts, 6)), lastError: String(error).slice(0, 2000) }, ticket.version) === null) throw new SessionConflict(AiErrorCode.VersionConflict, "blob identity retry acknowledgement changed");
    return { ...kept, failed: [{ tenant, storeKey, error }] };
  }
  if (backendIdentity !== identity) return await retain("original verified backend/generation is unavailable");
  if (data.state.phase === BlobPhase.Deleted) {
    if (await uow.pluginData.update(CLEANUP, ticket.id, { ...ticket.data, phase: CleanupPhase.Cleaned }, ticket.version) === null) throw new SessionConflict(AiErrorCode.VersionConflict, "blob cleanup acknowledgement changed");
    return kept;
  }
  if (store.deleteOwned === undefined || data.proof === null) return await retain("backend cannot conditionally delete this exact owned object generation");
  if (data.state.writers.length > 0) return kept;
  const claimed = await saveBlobOwnership(uow, row, { ...data, state: { phase: BlobPhase.Deleting, operationId: ticket.id + ":" + ticket.version } });
  // Every reference publisher touches this same claim; the CAS is the write fence.
  if (await uow.sessionFiles.countRefs(tenant, sha256) > 0) {
    await saveBlobOwnership(uow, claimed, data);
    return kept;
  }
  await uow.commit();
  type DeleteOutcome = { kind: "deleted" } | { kind: "retained"; reason: string } | { kind: "failed"; error: unknown; invoked: boolean; identityChanged: boolean };
  let invoked = false;
  let identityChanged = false;
  let outcome: DeleteOutcome;
  try {
    if (await store.cleanupIdentity?.() !== identity) { identityChanged = true; throw new Error("blob backend changed before deletion"); }
    invoked = true;
    const result = await store.deleteOwned(tenant, storeKey, data.proof);
    switch (result.kind) {
      case "retained": outcome = { kind: "retained", reason: result.reason }; break;
      case "deleted":
        if (typeof result.deleted !== "boolean") throw new Error("blob backend returned an invalid deletion receipt");
        outcome = { kind: "deleted" }; break;
      default: throw new Error("blob backend returned an unknown deletion outcome");
    }
  } catch (error) { outcome = { kind: "failed", error, invoked, identityChanged }; }
  const current = await uow.pluginData.get(BLOB_OWNERSHIP_KEY, row.id);
  if (current === null || current.version !== claimed.version) throw new SessionConflict(AiErrorCode.VersionConflict, "blob deletion acknowledgement lost its generation fence");
  const state = readBlobOwnership(current);
  if (state.state.phase !== BlobPhase.Deleting || state.generation !== generation) throw new SessionConflict(AiErrorCode.VersionConflict, "blob deletion operation changed");
  const attempts = Number(ticket.data["attempts"] ?? 0) + 1;
  if (outcome.kind === "retained") {
    await saveBlobOwnership(uow, current, { ...data, verified: false, state: { phase: BlobPhase.Retained, writers: [], reason: outcome.reason } });
    return await retain(outcome.reason);
  }
  if (outcome.kind === "failed") {
    const { error: deletionError, invoked, identityChanged } = outcome;
    // A remote error may leave deletion running after its promise rejected.
    // Only adapters that prove actual failure settlement permit retry/reuse.
    const settled = !invoked || store.cleanupFailureSettled?.(deletionError) === true;
    if (settled) await saveBlobOwnership(uow, current, identityChanged
      ? { ...data, verified: false, state: { phase: BlobPhase.Retained, writers: [], reason: "backend changed before native deletion began" } }
      : { ...data, state: { phase: BlobPhase.Open, writers: [] } });
    const retryable = settled && !identityChanged;
    const nextAttemptAt = retryable ? invoked ? 0 : now + Math.min(60_000, 1000 * 2 ** Math.min(attempts, 6)) : now + 3_600_000;
    if (await uow.pluginData.update(CLEANUP, ticket.id, { ...ticket.data, attempts, phase: retryable ? CleanupPhase.Pending : CleanupPhase.Retained, nextAttemptAt, lastError: String(deletionError).slice(0, 2000) }, ticket.version) === null) throw new SessionConflict(AiErrorCode.VersionConflict, "blob cleanup acknowledgement changed");
    return { ...kept, failed: [{ tenant, storeKey, error: deletionError }] };
  }
  const rowsPurged = await uow.sessionFiles.purgeByBlob(tenant, storeKey);
  await saveBlobOwnership(uow, current, { ...data, state: { phase: BlobPhase.Deleted } });
  if (await uow.pluginData.update(CLEANUP, ticket.id, { ...ticket.data, attempts, phase: CleanupPhase.Cleaned, lastError: null }, ticket.version) === null) throw new SessionConflict(AiErrorCode.VersionConflict, "blob cleanup acknowledgement changed");
  return { ...NOTHING, examined: 1, released: 1, rowsPurged };
}

/** One owner for immediate release, periodic collection, capture and plugin cleanup. */
export async function collectOwnedFileBlobs(uow: ISessionUnitOfWork, store: IFileStore, input: { limit: number; handles?: readonly SessionFileBlob[] }, now = Date.now()): Promise<FileBlobReport> {
  if (!Number.isFinite(input.limit) || input.limit < 1) return NOTHING;
  const limit = Math.min(64, Math.floor(input.limit));
  await reconcileQueuedBlobWriterSettlements(uow, limit);
  let coordinator = await blobCoordinator(uow);
  if (input.handles !== undefined) await queue(uow, input.handles);
  else {
    const value = coordinator.data["discoveryCursor"];
    const prior = typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
    const cursor = prior !== null && typeof prior["tenant"] === "string" && typeof prior["sha256"] === "string" && typeof prior["storeKey"] === "string"
      ? { tenant: prior["tenant"], sha256: prior["sha256"], storeKey: prior["storeKey"] } : undefined;
    const candidates = await uow.sessionFiles.unreferenced(limit, cursor);
    const advanced = await uow.pluginData.update(BLOB_COORDINATOR_KEY, coordinator.id, { ...coordinator.data, discoveryCursor: candidates.at(-1) ?? null }, coordinator.version);
    if (advanced === null) throw new SessionConflict(AiErrorCode.VersionConflict, "blob discovery cursor raced; retry collection");
    coordinator = advanced;
    await queue(uow, candidates);
  }
  const tickets = input.handles === undefined
    ? (await uow.pluginData.query([CLEANUP], {
      limit, filter: { and: [
        { field: "phase", op: PluginDataFilterOp.Eq, type: PluginDataFieldType.Text, value: CleanupPhase.Pending },
        { field: "nextAttemptAt", op: PluginDataFilterOp.Lte, type: PluginDataFieldType.Int, value: now },
      ] }, order: [{ field: "fairOrder", dir: PluginDataOrderDirection.Asc, type: PluginDataFieldType.Int }, { field: "updated_at", dir: PluginDataOrderDirection.Asc, type: PluginDataFieldType.Int }],
    })).rows
    : (await Promise.all([...new Map(input.handles.map(handle => [blobId(handle), handle])).values()].slice(0, limit).map(blob => uow.pluginData.get(CLEANUP, blobId(blob))))).filter((row): row is PluginRecord => row !== null);
  const first = Number(coordinator.data["sequence"]) + 1;
  if (!Number.isSafeInteger(first + tickets.length)) throw new SessionConflict(AiErrorCode.VersionConflict, "blob fairness sequence exhausted");
  if (tickets.length > 0 && await uow.pluginData.update(BLOB_COORDINATOR_KEY, coordinator.id, { ...coordinator.data, sequence: first + tickets.length }, coordinator.version) === null) throw new SessionConflict(AiErrorCode.VersionConflict, "blob fair scheduling raced; retry collection");
  let ordinal = first;
  let examined = 0, released = 0, kept = 0, rowsPurged = 0;
  const failed: FileBlobFailure[] = [];
  for (const ticket of tickets) {
    try {
      const rotated = await uow.pluginData.update(CLEANUP, ticket.id, { ...ticket.data, fairOrder: ordinal++ }, ticket.version);
      if (rotated === null) throw new SessionConflict(AiErrorCode.VersionConflict, "blob cleanup selection changed");
      const report = await attempt(uow, store, rotated, now);
      examined += report.examined; released += report.released; kept += report.kept; rowsPurged += report.rowsPurged; failed.push(...report.failed);
    } catch (error) {
      // A stale CAS or acknowledgement affects only this intent. Never clear its fence.
      failed.push({ tenant: String(ticket.data["tenant"]), storeKey: String(ticket.data["storeKey"]), error });
    }
  }
  return { examined, released, kept, rowsPurged, failed };
}
export async function collectFileBlobs(env: SessionEnv, input: CollectFileBlobsInput): Promise<FileBlobReport> {
  const finish = env.beginCleanupActivity?.();
  try {
    return env.files === null ? NOTHING : await collectOwnedFileBlobs(env.uow, env.files, input, env.clock.now().getTime());
  } finally { finish?.(); }
}
export async function releaseFileBlobs(env: SessionEnv, handles: readonly SessionFileBlob[]): Promise<FileBlobReport> {
  const finish = env.beginCleanupActivity?.();
  try {
    return env.files === null || handles.length === 0 ? NOTHING : await collectOwnedFileBlobs(env.uow, env.files, { handles, limit: handles.length }, env.clock.now().getTime());
  } finally { finish?.(); }
}
