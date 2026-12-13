/**
 * The extraction job: a document attached to a session becomes text units a search can hold (docs/FILES.md, "Ingestion"). The
 * embedder's pattern, on the file's own row (`session_files.ingest_state`):
 *
 * - **At attach** a file with an extractor available and `files.ingest` on is `pending`; otherwise `skipped` (`ingestStateAtAttach`).
 * - **(a) Claim**, in a short unit: the oldest `pending` files are read (`FOR UPDATE SKIP LOCKED` on PostgreSQL) and set `extracting`
 *   with a lease (`ingestClaimedBy`, `ingestClaimedUntil`); the unit ends. A file whose lease runs out (a dead worker) costs one
 *   attempt and waits again.
 * - **(b) Extract**, with no unit open and no lock held: the blob is read from the store, the extractor runs under its own limits and
 *   timeout (`FileExtractors`: a Worker it can terminate), and the host's screen, if one is mounted, is applied to each unit's text
 *   and label. Nothing here is thrown out of the drain: a failure becomes the file's state.
 * - **(c) Write**, in one short unit: the sessions' keys (`FOR KEY SHARE SKIP LOCKED`, id order), then the files' rows (`FOR UPDATE
 *   SKIP LOCKED`); only a file still live and still claimed by this pass is written (a file deleted meanwhile, its session removed, or
 *   one held by another unit is left alone, nothing written). The units replace the old ones (with their vectors and jobs), each is queued
 *   for embedding when the host has an embedding (the embedder's `file_unit` kind), and the file is `ready`. Lock order, as
 *   everywhere: sessions < rows. The pass lets its claims go when it ends.
 *
 * What a failure becomes: `unsupported` (the extractor refuses the type by design) and the deterministic refusals (`corrupt`,
 * `too_large`, `limit_exceeded`, a blob that is gone, a screen that throws) end in `unsupported` or `failed` at once with their code in
 * `ingestError`: a second try would say the same. A `timeout`, or anything unexpected, is one attempt (`ingestAttempts`); after
 * `min(embedding.maxAttempts, EMBEDDING_MAX_ATTEMPTS)` the file is `failed`. A store that fails (not "missing") costs no attempt.
 *
 * **The screen.** Unit text is the file's own content, which the file store holds unscreened and the user attached on purpose. It is not
 * a model's free text, so with no screen mounted it is stored as it is (unlike a cause's detail, which is dropped without a screen);
 * with one mounted, text and label go through it, and a screen that throws makes the file `failed` (`screen_failed`).
 */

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

/** The files one extraction pass takes: a pass holds their bytes in memory, one file at a time is extracted. */
export const INGEST_BATCH = 5;

/** The state a file attached now starts in: `pending` when an extractor takes its type and `files.ingest` is on, else `skipped`. */
export function ingestStateAtAttach(env: Pick<SessionEnv, "extractors">, policy: Pick<FilesPolicy, "ingest">, mediaType: string): FileIngestState {
  return policy.ingest && env.extractors?.find(mediaType) !== undefined ? FileIngestState.Pending : FileIngestState.Skipped;
}

/** The tries an extraction gets: the embedder's limit. */
export function ingestAttemptLimit(env: Pick<SessionEnv, "searchEmbedding" | "memory">): number {
  return embeddingAttemptLimit(sessionEmbeddingOf(env)?.maxAttempts ?? EMBEDDING_MAX_ATTEMPTS);
}

export type IngestOutcome = {
  /** Files taken from the queue. */
  readonly claimed: number;
  /** Files whose units are now stored. */
  readonly ready: number;
  /** Files ended `failed`, and ended `unsupported`. */
  readonly failed: number;
  readonly unsupported: number;
  /** Files tried and waiting for another try, and files left for the next pass at no cost (the store was failing). */
  readonly retried: number;
  readonly left: number;
  /** Units stored. */
  readonly units: number;
};

type Mutable = { -readonly [K in keyof IngestOutcome]: IngestOutcome[K] };

const emptyIngest = (): Mutable => ({ claimed: 0, ready: 0, failed: 0, unsupported: 0, retried: 0, left: 0, units: 0 });

type Extant = { readonly kind: "ready"; readonly units: readonly SessionFileUnit[]; readonly extraction: IExtraction };

/** What extracting one file came to. */
type Result =
  | Extant
  | { readonly kind: "ended"; readonly state: typeof FileIngestState.Failed | typeof FileIngestState.Unsupported; readonly error: string }
  | { readonly kind: "retry"; readonly error: string }
  | { readonly kind: "left" };

/** The units of an extraction as rows, through the screen when one is mounted. Throws when the screen does. */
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

/** Read the blob and run the extractor on it: no unit is open. Never throws. */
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
    // the store is failing, not the blob gone: the file is for the next pass, and costs no attempt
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
    // a timeout may be a busy host; anything else would say the same again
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

/** The units of an extraction stored and the file `ready`, in the caller's unit; each unit is queued for embedding when the host has an embedding. */
async function writeReady(env: SessionEnv, file: SessionFile, result: Extant, now: Date): Promise<void> {
  const embedding = sessionEmbeddingOf(env);
  await env.uow.sessionFileUnits.replaceForFile(file.id, result.units);
  // with no embedding the units are still found by words, grep and glob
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

/**
 * One pass over the files waiting for extraction, in the caller's unit: at most `INGEST_BATCH`, oldest first. Nothing is claimed with
 * no extractors or no file store. Never raises on an extractor.
 */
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
    // (a) claim, in a short unit
    const files = await env.uow.sessionFiles.claimIngest(INGEST_BATCH, limit, lease);
    await env.uow.commit();
    if (files.length === 0) {
      return outcome;
    }
    outcome.claimed = files.length;
    // (b) extract, with no unit open and no lock held
    const results = new Map<string, Result>();
    for (const file of files) {
      results.set(file.id, await extractOne(env, extractors, file));
    }
    // (c) write, in one short unit: the sessions' keys, then the files' rows; only a file still live and still ours is written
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
    // told once the write is kept
    for (const one of changes) {
      emitFileChanged(env, one.file, one.change);
    }
    return outcome;
  } catch (error) {
    // what the failed pass left uncommitted is not kept; its claims are let go
    await env.uow.rollback();
    throw error;
  } finally {
    await releaseClaims(env, lease);
  }
}

/** The pass is over: the files it still holds wait again, in a unit of its own (what a failure leaves is retaken when the lease ends). */
async function releaseClaims(env: SessionEnv, lease: ClaimLease): Promise<void> {
  try {
    await env.uow.sessionFiles.releaseIngest(lease.by);
    await env.uow.commit();
  } catch (error) {
    console.warn("ingest: its claims could not be released; they end with their lease", error);
  }
}

export type IngestDrain = IngestOutcome & { readonly passes: number };

/** Run extraction until nothing is claimed, or `maxPasses` passes were made (20 by default). A pass is a commit of its own. */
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
    // every file of the pass was left (a failing store): another pass now would only repeat it
    if (pass.left === pass.claimed) {
      break;
    }
  }
  return { ...total, passes };
}

/** What the host's drain reports: the embedder's outcome and the extraction's (null when no extractors are mounted). */
export type BackgroundDrain = DrainOutcome & { readonly extraction: IngestDrain | null };

/**
 * Everything a host drains in one call: extraction first (so the units it stores are queued for embedding in the same call), then the
 * embedder. Null when there is neither an embedding nor extractors to run.
 */
export async function drainBackground(env: SessionEnv, embedding: MemoryEmbedding | null): Promise<BackgroundDrain | null> {
  const extraction = env.extractors === null ? null : await drainIngestion(env);
  if (embedding === null) {
    return extraction === null ? null : { ...emptyOutcome(), passes: 0, extraction };
  }
  return { ...(await drainEmbeddings(env, embedding)), extraction };
}

/** `work` with a unit of work of its own when the environment can open one (a turn's own unit is left alone), else the env's. */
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

/**
 * Extract a file now, for a call that needs its text (the resolver, when the model cannot take the document): the blob is read and the
 * extractor run with no unit open and no lock held, bounded by the extractor's limits and timeout. The units are stored in a short unit
 * of their own (the sessions' key, then the file's row; only a file still live and not held by a running extraction is written, as in the
 * job) when `store` is true, and used from memory otherwise (`files.ingest` is off for the session). Null when the file cannot be read
 * into text: no extractors, a failure, an empty result. Never throws on an extractor.
 */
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
      // the text is still good for this call; the job will store it
      console.warn(`ingest: the units of ${file.id} could not be stored now`, error);
    }
  }
  return result.units;
}
