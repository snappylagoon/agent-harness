
import { assertNever, newId } from "@agent-harness/core";
import { emitFileChanged } from "../Hooks";
import type { FileChange } from "../Hooks";
import { asExtractionError, FileExtractionCode } from "../files/Extractor";
import type { IExtraction } from "../files/Extractor";
import type { MemoryEmbedding } from "../MemoryQuery";
import { EMBEDDING_MAX_ATTEMPTS, embeddingAttemptLimit, FileIngestError, FileIngestState, isClaimable, newEmbeddingJob, newSessionFileUnit, VectorOwnerKind } from "../records";
import type { SessionFile, SessionFileUnit } from "../records";
import type { ClaimLease } from "../repositories/Embeddings";
import type { FilesPolicy } from "../SettingsLadder";
import { type DrainOutcome, drainEmbeddings } from "./SessionEmbeddingDrain";
import { CLAIM_LEASE_MS, emptyOutcome } from "./SessionEmbeddingOutcome";
import { type SessionEnv, sessionEmbeddingOf } from "./Support";

export const INGEST_BATCH = 5;

export function ingestStateAtAttach(env: Pick<SessionEnv, "extractors">, policy: Pick<FilesPolicy, "ingest">, mediaType: string): FileIngestState {
  return policy.ingest && env.extractors?.find(mediaType) !== undefined ? FileIngestState.Pending : FileIngestState.Skipped;
}

export function ingestAttemptLimit(env: Pick<SessionEnv, "searchEmbedding" | "memory">): number {
  return embeddingAttemptLimit(sessionEmbeddingOf(env)?.maxAttempts ?? EMBEDDING_MAX_ATTEMPTS);
}

export type IngestOutcome = {
  readonly claimed: number;
  readonly ready: number;
  readonly failed: number;
  readonly unsupported: number;
  readonly retried: number;
  readonly left: number;
  readonly units: number;
};

type Mutable = { -readonly [K in keyof IngestOutcome]: IngestOutcome[K] };

const emptyIngest = (): Mutable => ({ claimed: 0, ready: 0, failed: 0, unsupported: 0, retried: 0, left: 0, units: 0 });

type Extant = { readonly kind: "ready"; readonly units: readonly SessionFileUnit[]; readonly extraction: IExtraction };

type Result =
  | Extant
  | { readonly kind: "ended"; readonly state: typeof FileIngestState.Failed | typeof FileIngestState.Unsupported; readonly error: string }
  | { readonly kind: "retry"; readonly error: string }
  | { readonly kind: "left" };

function unitsOf(env: SessionEnv, file: SessionFile, extraction: IExtraction): SessionFileUnit[] {
  const screen = env.screen;
  return extraction.units.map((one) =>
    newSessionFileUnit({
      tenant: file.tenant,
      sessionId: file.sessionId,
      fileId: file.id,
      unitIndex: one.index,
      kind: one.kind,
      label: screen === null ? one.label : screen(one.label),
      text: screen === null ? one.text : screen(one.text),
      extractor: extraction.extractor.name,
      extractorVersion: extraction.extractor.version,
    }),
  );
}

async function extractOne(env: SessionEnv, extractors: NonNullable<SessionEnv["extractors"]>, file: SessionFile): Promise<Result> {
  let bytes: Uint8Array;
  try {
    const stream = env.files === null ? null : await env.files.get(file.tenant, file.storeKey);
    if (stream === null) {
      console.warn(`file ${file.id} of session ${file.sessionId} has no blob in the file store (${file.storeKey})`);
      return { kind: "ended", state: FileIngestState.Failed, error: FileIngestError.BlobMissing };
    }
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    console.warn(`ingest: the file store failed on ${file.id}`, error);
    return { kind: "left" };
  }
  let extraction: IExtraction;
  try {
    extraction = await extractors.extract({ bytes, mediaType: file.mediaType, name: file.name });
  } catch (error) {
    const failure = asExtractionError(error);
    if (failure.code === FileExtractionCode.Unsupported) {
      return { kind: "ended", state: FileIngestState.Unsupported, error: failure.code };
    }
    return failure.code === FileExtractionCode.Timeout
      ? { kind: "retry", error: failure.code }
      : { kind: "ended", state: FileIngestState.Failed, error: failure.code };
  }
  try {
    return { kind: "ready", units: unitsOf(env, file, extraction), extraction };
  } catch (error) {
    console.warn(`ingest: the screen failed on the text of ${file.id}`, error);
    return { kind: "ended", state: FileIngestState.Failed, error: FileIngestError.ScreenFailed };
  }
}

async function writeReady(env: SessionEnv, file: SessionFile, result: Extant, now: Date): Promise<void> {
  const embedding = sessionEmbeddingOf(env);
  await env.uow.sessionFileUnits.replaceForFile(file.id, result.units);
  if (embedding !== null) {
    for (const unit of result.units) {
      await env.uow.embeddingJobs.enqueue(newEmbeddingJob({ ownerKind: VectorOwnerKind.FileUnit, ownerId: unit.id, tenant: unit.tenant, model: embedding.model }));
    }
  }
  await env.uow.sessionFiles.setIngest(file.id, {
    ingestClaimedBy: null,
    ingestClaimedUntil: null,
    ingestState: FileIngestState.Ready,
    ingestError: null,
    ingestedAt: now,
    extractor: result.extraction.extractor.name,
    extractorVersion: result.extraction.extractor.version,
    unitCount: result.units.length,
  });
}

export async function ingestPending(env: SessionEnv): Promise<IngestOutcome> {
  const extractors = env.extractors;
  const outcome = emptyIngest();
  if (extractors === null || env.files === null) {
    return outcome;
  }
  const limit = ingestAttemptLimit(env);
  const at = env.clock.now();
  const lease: ClaimLease = { by: newId(), at, until: new Date(at.getTime() + CLAIM_LEASE_MS) };
  try {
    const files = await env.uow.sessionFiles.claimIngest(INGEST_BATCH, limit, lease);
    await env.uow.commit();
    if (files.length === 0) {
      return outcome;
    }
    outcome.claimed = files.length;
    const results = new Map<string, Result>();
    for (const file of files) {
      results.set(file.id, await extractOne(env, extractors, file));
    }
    const held = await env.uow.sessions.holdKeys(files.map((file) => file.sessionId));
    const current = new Map((await env.uow.sessionFiles.lockIngest(files.map((file) => file.id))).map((row) => [row.id, row] as const));
    const now = env.clock.now();
    const changes: { readonly file: SessionFile; readonly change: FileChange }[] = [];
    for (const file of files) {
      const row = current.get(file.id);
      const result = results.get(file.id) as Result;
      if (
        row === undefined ||
        row.deletedAt !== null ||
        row.ingestState !== FileIngestState.Extracting ||
        row.ingestClaimedBy !== lease.by ||
        !held.has(file.sessionId)
      ) {
        continue;
      }
      const letGo = { ingestClaimedBy: null, ingestClaimedUntil: null };
      switch (result.kind) {
        case "ready":
          await writeReady(env, file, result, now);
          outcome.ready += 1;
          outcome.units += result.units.length;
          changes.push({ file: { ...file, unitCount: result.units.length }, change: "ingested" });
          break;
        case "ended":
          await env.uow.sessionFileUnits.deleteForFile(file.id);
          await env.uow.sessionFiles.setIngest(file.id, { ...letGo, ingestState: result.state, ingestError: result.error, unitCount: 0 });
          outcome[result.state === FileIngestState.Failed ? "failed" : "unsupported"] += 1;
          changes.push({ file, change: result.state === FileIngestState.Failed ? "ingest_failed" : "ingest_unsupported" });
          break;
        case "retry": {
          const after = await env.uow.sessionFiles.recordIngestFailure(file.id, result.error, limit);
          outcome[after?.ingestState === FileIngestState.Failed ? "failed" : "retried"] += 1;
          if (after?.ingestState === FileIngestState.Failed) {
            changes.push({ file, change: "ingest_failed" });
          }
          break;
        }
        case "left":
          outcome.left += 1;
          break;
        default:
          return assertNever(result);
      }
    }
    await env.uow.commit();
    for (const one of changes) {
      emitFileChanged(env, one.file, one.change);
    }
    return outcome;
  } catch (error) {
    await env.uow.rollback();
    throw error;
  } finally {
    await releaseClaims(env, lease);
  }
}

async function releaseClaims(env: SessionEnv, lease: ClaimLease): Promise<void> {
  try {
    await env.uow.sessionFiles.releaseIngest(lease.by);
    await env.uow.commit();
  } catch (error) {
    console.warn("ingest: its claims could not be released; they end with their lease", error);
  }
}

export type IngestDrain = IngestOutcome & { readonly passes: number };

export async function drainIngestion(env: SessionEnv, options: { readonly maxPasses?: number } = {}): Promise<IngestDrain> {
  const maxPasses = options.maxPasses ?? 20;
  const total = emptyIngest();
  let passes = 0;
  while (passes < maxPasses) {
    const pass = await ingestPending(env);
    await env.uow.commit();
    if (pass.claimed === 0) {
      break;
    }
    passes += 1;
    for (const key of Object.keys(total) as (keyof IngestOutcome)[]) {
      total[key] += pass[key];
    }
    if (pass.left === pass.claimed) {
      break;
    }
  }
  return { ...total, passes };
}

export type BackgroundDrain = DrainOutcome & { readonly extraction: IngestDrain | null };

export async function drainBackground(env: SessionEnv, embedding: MemoryEmbedding | null): Promise<BackgroundDrain | null> {
  const extraction = env.extractors === null ? null : await drainIngestion(env);
  if (embedding === null) {
    return extraction === null ? null : { ...emptyOutcome(), passes: 0, extraction };
  }
  return { ...(await drainEmbeddings(env, embedding)), extraction };
}

async function withUnit<T>(env: SessionEnv, work: (env: SessionEnv) => Promise<T>): Promise<T> {
  if (env.openUnit === null) {
    return await work(env);
  }
  const unit = env.openUnit();
  try {
    return await work({ ...env, uow: unit });
  } finally {
    await unit[Symbol.asyncDispose]();
  }
}

export async function ingestFileNow(env: SessionEnv, file: SessionFile, store: boolean): Promise<readonly SessionFileUnit[] | null> {
  const extractors = env.extractors;
  if (extractors === null || env.files === null || extractors.find(file.mediaType) === undefined) {
    return null;
  }
  const result = await extractOne(env, extractors, file);
  if (result.kind !== "ready" || result.units.length === 0) {
    return null;
  }
  if (store) {
    try {
      let written = false;
      await withUnit(env, async (own) => {
        const held = await own.uow.sessions.holdKeys([file.sessionId]);
        const [row] = await own.uow.sessionFiles.lockIngest([file.id]);
        const now = own.clock.now();
        if (row !== undefined && held.has(file.sessionId) && isClaimable(row, now)) {
          await writeReady(own, file, result, now);
          written = true;
        }
        await own.uow.commit();
      });
      if (written) {
        emitFileChanged(env, { ...file, unitCount: result.units.length }, "ingested");
      }
    } catch (error) {
      console.warn(`ingest: the units of ${file.id} could not be stored now`, error);
    }
  }
  return result.units;
}
