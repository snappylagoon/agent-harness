/** The edges', summaries' and file units' side of a pass: claim (with the lease), plan, embed, write. The locks are the order in `SessionEmbedding.ts`'s header. */

import { chunkText } from "@agent-harness/core/Chunking";
import type { EmbedInput } from "@agent-harness/core/Client";
import { EmbeddingSkipReason, aiFileWithBytes, embeddingInputsOf } from "@agent-harness/core/EmbeddingInputs";
import type { SkippedPart } from "@agent-harness/core/EmbeddingInputs";
import { AiFileMedium } from "@agent-harness/core/Media";
import type { AiModelCapabilities } from "@agent-harness/core/models/Capabilities";
import type { MemoryEmbedding } from "../MemoryQuery";
import type { ClaimLease } from "../repositories/Embeddings";
import { EmbeddingJobState, VectorModality, VectorOwnerKind, newSessionVector } from "../records";
import type { EmbeddingJob, SessionVector, TurnEdgeKind } from "../records";
import { type SessionEnv } from "./Support";
import { MAX_INPUTS_PER_PASS, type MutableOutcome, emptyOutcome } from "./SessionEmbeddingOutcome";
import { type Profile, type Counts, MAX_SPLIT_DEPTH, type Slot, vectorsOf, byTenant, attempt } from "./SessionEmbeddingModel";

// ── edges and summaries ────────────────────────────────────────────────────────

/** One thing to embed of an owner: its place (part, chunk), its modality and what to send. */
type Planned = { readonly partIndex: number; readonly chunkIndex: number; readonly modality: VectorModality; readonly input: EmbedInput };

/** An owner taken from the queue, read into what is to be embedded. */
type Plan = {
  readonly job: EmbeddingJob;
  readonly sessionId: string;
  /** What is to be embedded; the parts the model refused as too long are replaced by their finer chunks. */
  planned: readonly Planned[];
  skipped: readonly SkippedPart[];
  /** The stored files its message references, by file id: where each one's blob is (read at planning; fetched only after the unit ends). */
  readonly stored: ReadonlyMap<string, { readonly tenant: string; readonly storeKey: string }>;
  /** The same owner cut for a smaller window (the chunker's own rules): what the adaptive split asks for. */
  readonly replan: ((windowTokens: number) => readonly Planned[]) | null;
};

/** The capabilities of the same model with a smaller input window. */
function withWindow(capabilities: AiModelCapabilities, maxTokens: number): AiModelCapabilities {
  return { ...capabilities, input: { ...capabilities.input, maxTokens } } as AiModelCapabilities;
}

const keyOf = (partIndex: number, chunkIndex: number): string => `${partIndex}:${chunkIndex}`;

/** What the skips were, as the note a done job keeps. */
function skipNote(skipped: readonly SkippedPart[]): string | null {
  if (skipped.length === 0) {
    return null;
  }
  return skipped.map((part) => `part ${part.partIndex} ${part.medium ?? part.kind}: ${part.reason}`).join("; ").slice(0, 1000);
}

/** The bytes of each stored image of the work, from the file store under the owner's tenant; an input that cannot be had is dropped from its plan and the skip recorded. */
async function fetchStored(
  env: SessionEnv,
  work: { readonly plan: Plan; readonly item: Planned; input: EmbedInput }[],
  left: Set<string>,
): Promise<void> {
  for (let at = work.length - 1; at >= 0; at -= 1) {
    const one = work[at] as (typeof work)[number];
    const part = one.input;
    if (typeof part === "string" || part.source.kind !== "stored_file") {
      continue;
    }
    const where = one.plan.stored.get(part.source.fileId);
    let stream: ReadableStream<Uint8Array> | null = null;
    try {
      stream = where === undefined || env.files === null ? null : await env.files.get(where.tenant, where.storeKey);
    } catch (error) {
      // the store is failing, not the blob gone: the input is for the next pass, and its owner loses no attempt
      console.warn(`embedder: the file store failed on ${part.source.fileId}`, error);
      left.add(`${one.plan.job.ownerId}|${keyOf(one.item.partIndex, one.item.chunkIndex)}`);
      work.splice(at, 1);
      continue;
    }
    const data = stream === null ? null : new Uint8Array(await new Response(stream).arrayBuffer());
    if (data === null || data.length === 0) {
      one.plan.skipped = [...one.plan.skipped, { partIndex: one.item.partIndex, kind: "file", reason: EmbeddingSkipReason.NoBytes, medium: AiFileMedium.Image }];
      one.plan.planned = one.plan.planned.filter((item) => item !== one.item);
      work.splice(at, 1);
      continue;
    }
    one.input = aiFileWithBytes(part, data);
  }
}

async function planEdge(env: SessionEnv, job: EmbeddingJob, capabilities: AiModelCapabilities): Promise<Plan | null> {
  const split = job.ownerId.lastIndexOf(":");
  const turnId = job.ownerId.slice(0, split);
  const edge = job.ownerId.slice(split + 1) as TurnEdgeKind;
  const row = (await env.uow.edges.ofTurn(turnId)).find((one) => one.edge === edge);
  if (row === undefined) {
    return null;
  }
  const message = await env.uow.messages.get(turnId, row.messageId);
  if (message === null) {
    return null;
  }
  // the stored files of the same session and tenant the edge's message references: rows only, read here; their bytes after the unit ends
  const stored = new Map<string, { readonly tenant: string; readonly storeKey: string }>();
  const sizes = new Map<string, number>();
  for (const part of message.message.content) {
    if (part.kind === "file" && part.source.kind === "stored_file") {
      const file = await env.uow.sessionFiles.get(part.source.fileId);
      if (file !== null && file.deletedAt === null && file.sessionId === row.sessionId && file.tenant === job.tenant && file.sha256 === part.source.sha256) {
        stored.set(file.id, { tenant: file.tenant, storeKey: file.storeKey });
        sizes.set(file.id, file.bytes);
      }
    }
  }
  const planFor = (caps: AiModelCapabilities): { planned: Planned[]; skipped: readonly SkippedPart[] } => {
    const { inputs, skipped } = embeddingInputsOf(message.message, caps, { stored: sizes });
    return {
      skipped,
      planned: inputs.map((one) => ({
        partIndex: one.partIndex,
        chunkIndex: one.chunkIndex,
        modality: one.medium === AiFileMedium.Image ? VectorModality.Image : VectorModality.Text,
        input: one.input,
      })),
    };
  };
  const first = planFor(capabilities);
  return {
    job,
    sessionId: row.sessionId,
    skipped: first.skipped,
    stored,
    planned: first.planned,
    replan: (windowTokens) => planFor(withWindow(capabilities, windowTokens)).planned,
  };
}

export async function embedJobs(
  env: SessionEnv,
  kind: Exclude<VectorOwnerKind, typeof VectorOwnerKind.MemoryFact>,
  embedding: MemoryEmbedding,
  profile: Profile,
  counts: Counts,
  lease: ClaimLease,
): Promise<MutableOutcome> {
  const outcome = emptyOutcome();
  const stats = outcome.byKind[kind];
  // (a) claim and plan, in a short unit: the jobs are read, the owners' text read, and the unit ends before any model call
  const jobs = await env.uow.embeddingJobs.claim(kind, embedding.batch, embedding.maxAttempts, lease);
  if (jobs.length === 0) {
    await env.uow.commit();
    return outcome;
  }
  // a summary's text, or a file unit's label and text: read here, with the owner (an edge's message is read by `planEdge`)
  const ids = jobs.map((job) => job.ownerId);
  const sources =
    kind === VectorOwnerKind.Edge
      ? null
      : new Map(
          (kind === VectorOwnerKind.TurnSummary ? await env.uow.embeddingJobs.summarySources(ids) : await env.uow.embeddingJobs.fileUnitSources(ids)).map(
            (one) => [one.id, one] as const,
          ),
        );
  const plans: Plan[] = [];
  for (const job of jobs) {
    let plan: Plan | null = null;
    if (sources === null) {
      plan = await planEdge(env, job, profile.capabilities);
    } else {
      const source = sources.get(job.ownerId);
      if (source !== undefined) {
        const text = source.content;
        const cut = (windowTokens: number): Planned[] =>
          text.trim().length === 0
            ? []
            : chunkText(text, { windowTokens, ...(profile.capabilities.input.limits.text?.maxChars === undefined ? {} : { maxChars: profile.capabilities.input.limits.text.maxChars }) }).chunks.map((chunk) => ({ partIndex: 0, chunkIndex: chunk.index, modality: VectorModality.Text, input: chunk.text }));
        const chunks = cut(profile.capabilities.input.maxTokens);
        plan = {
          job,
          sessionId: source.sessionId,
          skipped: chunks.length === 0 ? [{ partIndex: 0, kind: "text", reason: "empty_text" }] : [],
          stored: new Map(),
          planned: chunks,
          replan: cut,
        };
      }
    }
    if (plan === null) {
      // the owner is gone (its turn, its file or its session was removed): nothing to embed, nothing to keep
      await env.uow.embeddingJobs.remove(kind, job.ownerId);
    } else {
      plans.push(plan);
    }
  }
  stats.claimed = plans.length;
  outcome.claimed = plans.length;
  if (plans.length === 0) {
    await env.uow.commit();
    return outcome;
  }
  const have = new Map<string, Set<string>>();
  for (const one of await env.uow.vectors.ofOwners(kind, plans.map((plan) => plan.job.ownerId), embedding.model)) {
    const keys = have.get(one.ownerId) ?? new Set<string>();
    keys.add(keyOf(one.partIndex, one.chunkIndex));
    have.set(one.ownerId, keys);
  }
  const work: { readonly tenant: string; readonly plan: Plan; readonly item: Planned; input: EmbedInput }[] = [];
  for (const plan of plans) {
    const keys = have.get(plan.job.ownerId) ?? new Set<string>();
    for (const item of plan.planned) {
      if (!keys.has(keyOf(item.partIndex, item.chunkIndex))) {
        work.push({ tenant: plan.job.tenant, plan, item, input: item.input });
      }
    }
  }
  await env.uow.commit();
  // (b) embed, with no unit open and no lock held; the vectors are kept in memory for (c)
  // the bound on one pass: what is cut is left for the next, and an owner whose only missing inputs were left is not failed
  const left = new Set<string>(work.slice(MAX_INPUTS_PER_PASS).map((one) => `${one.plan.job.ownerId}|${keyOf(one.item.partIndex, one.item.chunkIndex)}`));
  work.length = Math.min(work.length, MAX_INPUTS_PER_PASS);
  // a stored file is fetched now, with no unit open: one whose blob is gone is skipped with its reason, not failed and not retried
  await fetchStored(env, work, left);
  // the vectors made this pass, by owner: what was missing and is not
  const made = new Map<string, Set<string>>();
  // what became of each input asked this pass (`owner|part:chunk`)
  const states = new Map<string, Slot["state"]>();
  const now = env.clock.now();
  const writes: SessionVector[] = [];
  const store = async (plan: Plan, item: Planned, vector: number[]): Promise<void> => {
    writes.push(
      newSessionVector({
        ownerKind: kind,
        ownerId: plan.job.ownerId,
        tenant: plan.job.tenant,
        sessionId: plan.sessionId,
        partIndex: item.partIndex,
        chunkIndex: item.chunkIndex,
        modality: item.modality,
        model: embedding.model,
        vector,
        embeddedAt: now,
      }),
    );
    const keys = made.get(plan.job.ownerId) ?? new Set<string>();
    keys.add(keyOf(item.partIndex, item.chunkIndex));
    made.set(plan.job.ownerId, keys);
  };
  for (const group of byTenant(work)) {
    const found = await vectorsOf(env, embedding, profile, group.map((one) => one.input), group[0]?.tenant ?? "", counts);
    for (const [index, one] of group.entries()) {
      const slot = found[index] as Slot;
      states.set(`${one.plan.job.ownerId}|${keyOf(one.item.partIndex, one.item.chunkIndex)}`, slot.state);
      if (slot.vector !== null) {
        await store(one.plan, one.item, slot.vector);
      }
    }
  }
  // the adaptive split: a chunk the model refuses as too long is cut again, by the chunker's own rules, for half the window
  // (up to MAX_SPLIT_DEPTH times), and the finer chunks are the owner's chunks from then on: a refusal that can be cured is not a failure
  for (const plan of plans) {
    const parts = new Set(
      plan.planned
        .filter((item) => item.modality === VectorModality.Text && states.get(`${plan.job.ownerId}|${keyOf(item.partIndex, item.chunkIndex)}`) === "overflow")
        .map((item) => item.partIndex),
    );
    if (parts.size === 0 || plan.replan === null) {
      continue;
    }
    for (let depth = 1; depth <= MAX_SPLIT_DEPTH; depth += 1) {
      const finer = plan.replan(Math.max(1, Math.floor(profile.capabilities.input.maxTokens / 2 ** depth))).filter((item) => parts.has(item.partIndex));
      const found = await vectorsOf(env, embedding, profile, finer.map((item) => item.input), plan.job.tenant, counts);
      if (depth < MAX_SPLIT_DEPTH && found.some((slot) => slot.state === "overflow")) {
        continue;
      }
      // adopt the finer chunks of these parts: their vectors replace what the coarse plan had under the same keys
      const stale = new Set(have.get(plan.job.ownerId) ?? []);
      for (const key of [...stale]) {
        if (parts.has(Number(key.split(":")[0]))) {
          stale.delete(key);
        }
      }
      have.set(plan.job.ownerId, stale);
      plan.planned = [...plan.planned.filter((item) => !parts.has(item.partIndex)), ...finer];
      for (const [index, item] of finer.entries()) {
        const slot = found[index] as Slot;
        states.set(`${plan.job.ownerId}|${keyOf(item.partIndex, item.chunkIndex)}`, slot.state);
        if (slot.vector !== null) {
          await store(plan, item, slot.vector);
        }
      }
      break;
    }
  }
  // (c) write, in a short unit that checks first what the owners are now: the sessions' keys (skip locked: a session an op holds is
  // left for the next pass), then the jobs' rows (skip locked). An owner whose job is gone (it was removed or replaced), changed
  // (queued again) or held by another unit is left alone: nothing of it is written, nothing charged
  const held = await env.uow.sessions.holdKeys(plans.map((plan) => plan.sessionId));
  const current = new Map((await env.uow.embeddingJobs.lockJobs(kind, plans.map((plan) => plan.job.ownerId))).map((one) => [one.ownerId, one] as const));
  const live = plans.filter((plan) => {
    const now = current.get(plan.job.ownerId);
    return (
      held.has(plan.sessionId) &&
      now !== undefined &&
      now.state === EmbeddingJobState.Pending &&
      now.model === plan.job.model &&
      now.enqueuedAt?.getTime() === plan.job.enqueuedAt?.getTime()
    );
  });
  const liveIds = new Set(live.map((plan) => plan.job.ownerId));
  for (const vector of writes) {
    if (liveIds.has(vector.ownerId)) {
      await env.uow.vectors.write(vector);
      counts.vectors += 1;
    }
  }
  for (const plan of live) {
    const id = plan.job.ownerId;
    const keys = new Set([...(have.get(id) ?? []), ...(made.get(id) ?? [])]);
    const missing = plan.planned.filter((item) => !keys.has(keyOf(item.partIndex, item.chunkIndex)));
    const never = (item: Planned): boolean => {
      const key = `${id}|${keyOf(item.partIndex, item.chunkIndex)}`;
      return left.has(key) || states.get(key) === "untried";
    };
    if (missing.length === 0) {
      await env.uow.embeddingJobs.markDone(kind, id, skipNote(plan.skipped));
      await env.uow.vectors.deleteOfOwnerExcept(kind, id, embedding.model);
      counts.skipped += plan.skipped.length;
      stats.embedded += 1;
      outcome.embedded += 1;
    } else if (missing.every(never)) {
      // progress, not a failure: what is missing was never asked this pass (the bound on a pass, or a model that was failing
      // for others), so it is for the next pass and its job stays pending, with its tries as they were
      continue;
    } else {
      stats.failed += 1;
      outcome.failed += 1;
      const error = `the embedding model gave no vector for ${missing.length} of ${plan.planned.length} inputs`;
      if (await attempt(env, kind, id, plan.job.tenant, embedding, error)) {
        stats.givenUp += 1;
        outcome.givenUp += 1;
      }
    }
  }
  await env.uow.commit();
  return outcome;
}
