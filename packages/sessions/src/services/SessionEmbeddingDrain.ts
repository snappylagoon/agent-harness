/**
 * The one embedder: `embedPending` and `drainEmbeddings` give vectors to four kinds of owner, `requeueEmbeddings` queues them
 * again after a model change. A vector is a row of `session_vectors`; an owner's tries are its `embedding_jobs` row's.
 *
 * - **`memory_fact`**: the fact's statement, one vector. A fact is written with no vector and no job (the queue is implicit:
 *   `claimUnembedded`); after embedding, an active fact with no cluster is resolved (`resolveMemory`).
 * - **`edge`**: a pointer to a turn's first or last message (owner id `turnId:edge`, a job the journal enqueued). The message
 *   is read when the job is taken (the document stays the only copy) and cut into inputs with `embeddingInputsOf` for the
 *   model's capabilities: text parts become chunks that fit the model's window, an image part is one file input when the
 *   model lists the medium, everything else is a recorded skip. A very long message is just more chunks.
 * - **`turn_summary`**: the summary's text, chunked the same way (owner id: the summary's id).
 * - **`file_unit`**: a page, slide or sheet of an extracted file (owner id: the unit's id; a job the extraction job enqueued): its label and
 *   text, chunked the same way, so a long page is several vectors. A unit replaced or deleted loses its vectors and job with it.
 *
 * One vector per input, keyed (part, chunk), with its model and size. **Nothing is truncated;** a pass is bounded (`MAX_INPUTS_PER_PASS`).
 *
 * - **Retry is per chunk in effect.** A pass embeds only the (part, chunk) keys an owner has no vector of for this model. A
 *   failure keeps what was written and costs the owner one attempt; the next pass takes the missing keys only. The owner is
 *   `done` when every non-skipped input has a vector, after `embedding.maxAttempts` (at most `EMBEDDING_MAX_ATTEMPTS`) it is
 *   `given_up`, and its partial vectors stay searchable.
 * - **A skip is not a failure.** An owner whose parts are all skipped (an image on a text model) is `done` with no vectors,
 *   the skips kept in the job's `lastError` as a note (`part 1 image: unsupported_media`), never retried.
 * - **Attempts are charged for what was sent to the model, and only that.** An owner is charged one attempt when an input of it
 *   was sent and came back with no vector. One never sent (the model did not resolve, the calls of a pass were ended, the pass
 *   was full) is not charged, whatever the outage. A model that is down never spins: after `STOP_AFTER_FAILURES` (2) inputs in a
 *   row fail in a way worth retrying the pass makes no more calls, so an outage charges the two oldest owners it reached (and
 *   `maxAttempts` ends them), never the batch. One rule says when an owner is given up on (`embeddingGivenUp`), for the claim,
 *   the status and the requeue alike.
 * - **Usage is the tenant's.** One call per tenant, recorded as a `SessionMessageUsage` of purpose `memory_embedding`, no
 *   turn, no session (`NO_SESSION`), for every kind.
 * - **Short units, no lock across a model call.** A pass is several units, each committed here (`embedPending` ends the caller's
 *   unit at its first commit): (a) *claim*: the oldest owners are read (`FOR UPDATE SKIP LOCKED`) and the unit ends, releasing them;
 *   (b) *embed*: **no unit is open and no lock is held** while the model is called (the usage of each call is committed at
 *   once, in a unit of its own, so a billed call is recorded whatever happens next); (c) *write*: one short unit takes the
 *   owners' sessions' keys (`FOR KEY SHARE SKIP LOCKED`, id order), then the owners' rows (`FOR UPDATE SKIP LOCKED`: the facts'
 *   rows, or the jobs'), keeps only the owners that still exist unchanged (a fact removed meanwhile, a job removed or queued
 *   again, a session an op holds are left for the next pass, nothing written, nothing charged), writes the vectors and the attempts,
 *   and commits; (d) *resolve*: each fact in units of its own (`SessionMemoryResolution.ts`): the judge is asked with no lock held,
 *   then the boundary's advisory lock, the fact's row, the writes and the commit.
 *   **One embedder per owner.** The claim (a) also takes a lease on each owner (`embedding_claims`, `ClaimLease`: who, until
 *   when), in the same short unit, and an owner whose lease is live is skipped by every other claim, so two embedders never embed
 *   one owner and no lock is held across the call. The pass lets its leases go when it ends; a dead embedder's end by the clock
 *   (`CLAIM_LEASE_MS`) and the owners are taken again. A pass that outlives its lease may be duplicated: the write is idempotent
 *   and the resolution re-checks under the lock.
 * - **The lock order that holds, everywhere:** `sessions` (`FOR UPDATE`: a turn, the queue, a memory op, a delete) **<** a
 *   boundary's advisory lock **<** fact and job rows. A unit that takes several takes them in that order. The embedder's write
 *   unit takes sessions then rows and never an advisory lock; its resolution unit takes the advisory lock then rows and never a
 *   session; neither holds anything across a wait for the other. Against the ops every lock the embedder takes is `SKIP LOCKED`
 *   (it leaves the owner, it never waits), except the advisory lock and the conditional `UPDATE`s under it, which wait only for
 *   units that never ask for an advisory lock after a row. No wait runs against the order, so there is no cycle.
 * - **A model change** is `requeueEmbeddings(env, model, { tenant, kinds })`: every owner whose vectors another model made
 *   (and every owner given up on) is queued again; a re-embedded owner loses the other model's vectors. A fact records the model of
 *   its vector (`embeddingModel`, set when the vector is written), and a fact whose model is not the current one is claimed and
 *   embedded again, so a requeue that ran while an older model's pass was in flight does not leave that pass's vector.
 */

import { newId } from "@agent-harness/core/Ids";
import type { MemoryEmbedding } from "../MemoryQuery";
import type { ClaimLease } from "../repositories/Embeddings";
import { VectorOwnerKind } from "../records";
import { type SessionEnv, sessionEmbeddingOf } from "./Support";
import { CLAIM_LEASE_MS, EMBEDDING_KINDS, type EmbedOutcome, type MutableOutcome, emptyOutcome, addInto } from "./SessionEmbeddingOutcome";
import { type Counts, profileOf } from "./SessionEmbeddingModel";
import { embedFacts } from "./SessionEmbeddingFacts";
import { embedJobs } from "./SessionEmbeddingJobs";

// ── the drain ──────────────────────────────────────────────────────────────────

/**
 * One pass over the queue of each of `kinds` (all four by default), in the caller's unit: at most `embedding.batch` owners of
 * each kind, oldest first. Each owner gets the vectors it is missing, or one attempt more. Facts are then resolved. Nothing is
 * claimed with no client. Never raises on the model.
 */
export async function embedPending(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  options: { readonly kinds?: readonly VectorOwnerKind[] } = {},
): Promise<EmbedOutcome> {
  if (env.client === null) {
    console.warn("embedder: no model client in this unit; nothing is embedded");
    return emptyOutcome();
  }
  const kinds = options.kinds ?? EMBEDDING_KINDS;
  const total = emptyOutcome();
  const counts: Counts = { calls: 0, vectors: 0, skipped: 0 };
  // resolved once per pass. A model that cannot be resolved is nobody's failure: no owner was sent to it, so none is claimed and
  // none is charged an attempt (the warning says why); the next pass asks again
  const profile = await profileOf(env, embedding);
  if (profile === null) {
    return total;
  }
  for (const kind of EMBEDDING_KINDS.filter((one) => kinds.includes(one))) {
    const at = env.clock.now();
    const lease: ClaimLease = { by: newId(), at, until: new Date(at.getTime() + CLAIM_LEASE_MS) };
    let pass: MutableOutcome;
    try {
      pass =
        kind === VectorOwnerKind.MemoryFact
          ? await embedFacts(env, embedding, profile, counts, lease)
          : await embedJobs(env, kind, embedding, profile, counts, lease);
    } catch (error) {
      // what the failed pass left uncommitted is not kept; its claims are let go
      await env.uow.rollback();
      await releaseClaims(env, lease);
      throw error;
    }
    await releaseClaims(env, lease);
    addInto(total, pass);
  }
  total.calls = counts.calls;
  total.vectors = counts.vectors;
  total.skipped = counts.skipped;
  return total;
}

/** The pass is over: its claims are let go, in a unit of its own (what a failure leaves is retaken when the lease ends). */
async function releaseClaims(env: SessionEnv, lease: ClaimLease): Promise<void> {
  try {
    await env.uow.embeddingJobs.releaseClaims(lease.by);
    await env.uow.commit();
  } catch (error) {
    console.warn("embedder: its claims could not be released; they end with their lease", error);
  }
}

/** What `drainEmbeddings` did over all its passes: the sum of each pass's outcome, and how many passes ran. */
export type DrainOutcome = EmbedOutcome & { readonly passes: number };

/**
 * Run the embedder until the queue is empty, or `maxPasses` passes were made (20 by default): the loop a host schedules
 * (after a turn, on a timer). Each pass is `embedPending` and a commit of its own, so what one pass wrote is kept whatever the
 * next does. A model that is down never spins: a pass that could not resolve it claims nothing (the drain stops), and one whose
 * calls fail stops after `STOP_AFTER_FAILURES`. Never raises on the model. `kinds` narrows it (all four by default).
 */
export async function drainEmbeddings(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  options: { readonly kinds?: readonly VectorOwnerKind[]; readonly maxPasses?: number } = {},
): Promise<DrainOutcome> {
  const maxPasses = options.maxPasses ?? 20;
  const total = emptyOutcome();
  let passes = 0;
  while (passes < maxPasses) {
    const pass = await embedPending(env, embedding, { kinds: options.kinds });
    await env.uow.commit();
    if (pass.claimed === 0) {
      break;
    }
    passes += 1;
    addInto(total, pass);
  }
  return { ...total, passes };
}

/**
 * Queue again, in the caller's unit, every owner (of `kinds`, all four by default; of one tenant, when given) whose vectors
 * another model made, and every owner given up on: what a change of the host's model needs, once. How many were queued.
 */
export async function requeueEmbeddings(
  env: SessionEnv,
  model: string,
  options: { readonly tenant?: string | null; readonly kinds?: readonly VectorOwnerKind[]; readonly maxAttempts?: number } = {},
): Promise<number> {
  const tenant = options.tenant ?? null;
  const maxAttempts = options.maxAttempts ?? sessionEmbeddingOf(env)?.maxAttempts;
  const kinds = options.kinds ?? EMBEDDING_KINDS;
  let queued = 0;
  for (const kind of kinds) {
    queued +=
      kind === VectorOwnerKind.MemoryFact
        ? await env.uow.memories.requeue(model, tenant)
        : await env.uow.embeddingJobs.requeue(model, { tenant, ownerKind: kind, ...(maxAttempts === undefined ? {} : { maxAttempts }) });
  }
  return queued;
}

// ── the facts-only calls ───────────────────────────────────────────────────────

/** `embedPending` over the facts only. */
export async function embedPendingMemories(env: SessionEnv, embedding: MemoryEmbedding): Promise<EmbedOutcome> {
  return await embedPending(env, embedding, { kinds: [VectorOwnerKind.MemoryFact] });
}

/** `requeueEmbeddings` over the facts only. */
export async function requeueMemories(env: SessionEnv, model: string, tenant: string | null = null): Promise<number> {
  return await requeueEmbeddings(env, model, { tenant, kinds: [VectorOwnerKind.MemoryFact] });
}

/** `drainEmbeddings` over the facts only. */
export async function drainMemoryEmbedding(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  options: { readonly maxPasses?: number } = {},
): Promise<DrainOutcome> {
  return await drainEmbeddings(env, embedding, { kinds: [VectorOwnerKind.MemoryFact], maxPasses: options.maxPasses });
}
