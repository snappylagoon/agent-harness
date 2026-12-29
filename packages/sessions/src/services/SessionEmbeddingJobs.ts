
import { chunkText } from "@agent-harness/core/Authoring";
import type { EmbedInput } from "@agent-harness/core/Authoring";
import { EmbeddingSkipReason, aiFileWithBytes, embeddingInputsOf } from "@agent-harness/core/Authoring";
import type { SkippedPart } from "@agent-harness/core/Authoring";
import { AiFileMedium } from "@agent-harness/core/Authoring";
import type { AiModelCapabilities } from "@agent-harness/core/Authoring";
import type { MemoryEmbedding } from "../MemoryQuery";
import type { ClaimLease } from "../repositories/Embeddings";
import { EmbeddingJobState, VectorModality, VectorOwnerKind, newSessionVector } from "../records";
import type { EmbeddingJob, SessionVector, TurnEdgeKind } from "../records";
import { type SessionEnv } from "./Support";
import { EmbeddingPurpose } from "@agent-harness/core";
import { turnOwnerOf } from "../TurnOwner";
import { MAX_INPUTS_PER_PASS, type MutableOutcome, emptyOutcome } from "./SessionEmbeddingOutcome";
import { type Profile, type Counts, MAX_SPLIT_DEPTH, type Slot, vectorsOf, byTenant, attempt, UNOWNED, type EmbedOwner } from "./SessionEmbeddingModel";


type Planned = { readonly partIndex: number; readonly chunkIndex: number; readonly modality: VectorModality; readonly input: EmbedInput };

type Plan = {
  readonly job: EmbeddingJob;
  owner: EmbedOwner;
  readonly sessionId: string;
  planned: readonly Planned[];
  skipped: readonly SkippedPart[];
  readonly stored: ReadonlyMap<string, { readonly tenant: string; readonly storeKey: string }>;
  readonly replan: ((windowTokens: number) => readonly Planned[]) | null;
};

function withWindow(capabilities: AiModelCapabilities, maxTokens: number): AiModelCapabilities {
  return { ...capabilities, input: { ...capabilities.input, maxTokens } } as AiModelCapabilities;
}

const keyOf = (partIndex: number, chunkIndex: number): string => `${partIndex}:${chunkIndex}`;

function skipNote(skipped: readonly SkippedPart[]): string | null {
  if (skipped.length === 0) {
    return null;
  }
  return skipped.map((part) => `part ${part.partIndex} ${part.medium ?? part.kind}: ${part.reason}`).join("; ").slice(0, 1000);
}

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
    owner: { purpose: EmbeddingPurpose.Message, turn: await turnOwnerOf(env.uow, job.tenant, turnId) },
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
  const jobs = await env.uow.embeddingJobs.claim(kind, embedding.batch, embedding.maxAttempts, lease);
  if (jobs.length === 0) {
    await env.uow.commit();
    return outcome;
  }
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
          owner:
            source.turnId === null
              ? UNOWNED
              : { purpose: EmbeddingPurpose.Summary, turn: await turnOwnerOf(env.uow, job.tenant, source.turnId) },
          sessionId: source.sessionId,
          skipped: chunks.length === 0 ? [{ partIndex: 0, kind: "text", reason: "empty_text" }] : [],
          stored: new Map(),
          planned: chunks,
          replan: cut,
        };
      }
    }
    if (plan === null) {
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
  const left = new Set<string>(work.slice(MAX_INPUTS_PER_PASS).map((one) => `${one.plan.job.ownerId}|${keyOf(one.item.partIndex, one.item.chunkIndex)}`));
  work.length = Math.min(work.length, MAX_INPUTS_PER_PASS);
  await fetchStored(env, work, left);
  const made = new Map<string, Set<string>>();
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
    const found = await vectorsOf(env, embedding, profile, group.map((one) => one.input), group[0]?.tenant ?? "", counts, group.map((one) => one.plan.owner));
    for (const [index, one] of group.entries()) {
      const slot = found[index] as Slot;
      states.set(`${one.plan.job.ownerId}|${keyOf(one.item.partIndex, one.item.chunkIndex)}`, slot.state);
      if (slot.vector !== null) {
        await store(one.plan, one.item, slot.vector);
      }
    }
  }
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
      const found = await vectorsOf(env, embedding, profile, finer.map((item) => item.input), plan.job.tenant, counts, finer.map(() => plan.owner));
      if (depth < MAX_SPLIT_DEPTH && found.some((slot) => slot.state === "overflow")) {
        continue;
      }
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
