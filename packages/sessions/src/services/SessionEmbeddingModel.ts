
import { newId } from "@agent-harness/core/Ids";
import type { EmbedInput } from "@agent-harness/core/Client";
import { AiEmbeddingPurpose } from "@agent-harness/core/generation/Settings";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiUsage } from "@agent-harness/core/generation/Result";
import type { AiModelCapabilities } from "@agent-harness/core/models/Capabilities";
import type { MemoryEmbedding } from "../MemoryQuery";
import { EmbeddingJobState, VectorOwnerKind } from "../records";
import { billed, offeringPricesOf, recordUsage } from "../Usage";
import { type SessionEnv } from "./Support";
import { EMBEDDING_PURPOSE, NO_SESSION } from "./SessionEmbeddingOutcome";

type Client = {
  capabilities(modelId: string): PromiseLike<unknown>;
  embed(address: string, inputs: readonly EmbedInput[], settings?: Record<string, unknown>): PromiseLike<unknown>;
};

export type Profile = { readonly settings: Record<string, unknown>; readonly capabilities: AiModelCapabilities };

export type Counts = { calls: number; vectors: number; skipped: number };

type Answer = {
  readonly vectors: number[][] | null;
  readonly retryable: boolean;
  readonly overflow?: boolean;
};

const OVERFLOW_CODES: ReadonlySet<string> = new Set(["context_overflow", "context_window_exceeded", "input_too_long"]);

export const MAX_SPLIT_DEPTH = 3;

export type Slot = { vector: number[] | null; state: "ok" | "failed" | "overflow" | "untried" };

export const STOP_AFTER_FAILURES = 2;

export async function profileOf(env: SessionEnv, embedding: MemoryEmbedding): Promise<Profile | null> {
  try {
    const capabilities = await (env.client as unknown as Client).capabilities(embedding.model);
    if (isAiCallError(capabilities)) {
      console.warn(`embedder: no embedding model ${embedding.model} (${capabilities.code})`);
      return null;
    }
    const caps = capabilities as AiModelCapabilities;
    const settings: Record<string, unknown> = {};
    if (caps.input.purposes) {
      settings.purpose = AiEmbeddingPurpose.Document;
    }
    if (embedding.dimensions !== undefined && caps.output.dimensions.has(embedding.dimensions)) {
      settings.dimensions = embedding.dimensions;
    }
    return { settings, capabilities: caps };
  } catch (error) {
    console.warn(`embedder: ${embedding.model} could not be resolved`, error);
    return null;
  }
}

async function callModel(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  settings: Record<string, unknown>,
  inputs: readonly EmbedInput[],
  tenant: string,
  counts: Counts,
): Promise<Answer> {
  counts.calls += 1;
  let result: unknown;
  try {
    result = await (env.client as unknown as Client).embed(embedding.model, inputs, settings);
  } catch (error) {
    console.warn(`embedder: ${embedding.model} failed on ${inputs.length} input(s)`, error);
    return { vectors: null, retryable: true };
  }
  if (isAiCallError(result)) {
    console.warn(`embedder: ${embedding.model} refused ${inputs.length} input(s): ${result.code}`);
    return { vectors: null, retryable: result.retryable, overflow: OVERFLOW_CODES.has(result.code) };
  }
  const done = result as {
    usage?: AiUsage | null;
    message: { content?: readonly { kind?: string; vector?: readonly number[] }[] };
  };
  await recordEmbeddingUsage(env, embedding, tenant, done.usage ?? null);
  const vectors = (done.message.content ?? []).filter((part) => part.kind === "embedding").map((part) => [...(part.vector ?? [])]);
  if (vectors.length !== inputs.length || vectors.some((vector) => vector.length === 0)) {
    console.warn(`embedder: ${embedding.model} gave ${vectors.length} vector(s) for ${inputs.length} input(s), not all with a size`);
    return { vectors: null, retryable: false };
  }
  return { vectors, retryable: true };
}

async function recordEmbeddingUsage(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  tenant: string,
  usage: AiUsage | null,
): Promise<void> {
  if (usage === null || billed(usage).length === 0) {
    return;
  }
  await recordUsage(env.uow, {
    tenant,
    sessionId: NO_SESSION,
    turnId: newId(),
    messageId: EMBEDDING_PURPOSE,
    purpose: EMBEDDING_PURPOSE,
    step: 0,
    node: null,
    address: embedding.model,
    stopReason: null,
    usage,
    at: env.clock.now(),
    offering: (await offeringPricesOf(env.client)?.(embedding.model)) ?? null,
  });
  await env.uow.commit();
}

export async function vectorsOf(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  profile: Profile,
  inputs: readonly EmbedInput[],
  tenant: string,
  counts: Counts,
): Promise<Slot[]> {
  const slots: Slot[] = inputs.map(() => ({ vector: null, state: "untried" }));
  const batch = Math.max(1, profile.capabilities.input.inputsPerCall);
  const groups: number[][] = [];
  for (const [index, input] of inputs.entries()) {
    const last = groups[groups.length - 1];
    if (typeof input === "string" && last !== undefined && typeof inputs[last[0] as number] === "string" && last.length < batch) {
      last.push(index);
    } else {
      groups.push([index]);
    }
  }
  let failures = 0;
  const alone = async (index: number): Promise<void> => {
    const answer = await callModel(env, embedding, profile.settings, [inputs[index] as EmbedInput], tenant, counts);
    const slot = slots[index] as Slot;
    if (answer.vectors !== null) {
      slot.vector = answer.vectors[0] ?? null;
      slot.state = slot.vector === null ? "failed" : "ok";
      failures = 0;
      return;
    }
    slot.state = answer.overflow === true ? "overflow" : "failed";
    failures = answer.retryable && answer.overflow !== true ? failures + 1 : 0;
  };
  for (const group of groups) {
    if (failures >= STOP_AFTER_FAILURES) {
      break;
    }
    if (group.length === 1) {
      await alone(group[0] as number);
      continue;
    }
    const answer = await callModel(env, embedding, profile.settings, group.map((index) => inputs[index] as EmbedInput), tenant, counts);
    if (answer.vectors !== null) {
      group.forEach((index, at) => {
        const slot = slots[index] as Slot;
        slot.vector = answer.vectors?.[at] ?? null;
        slot.state = slot.vector === null ? "failed" : "ok";
      });
      failures = 0;
      continue;
    }
    for (const index of group) {
      if (failures >= STOP_AFTER_FAILURES) {
        break;
      }
      await alone(index);
    }
  }
  return slots;
}

export function byTenant<T extends { readonly tenant: string }>(items: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.tenant) ?? [];
    group.push(item);
    groups.set(item.tenant, group);
  }
  return [...groups.values()];
}

export async function attempt(
  env: SessionEnv,
  kind: VectorOwnerKind,
  ownerId: string,
  tenant: string,
  embedding: MemoryEmbedding,
  error: string,
): Promise<boolean> {
  const job = await env.uow.embeddingJobs.recordAttempt(kind, ownerId, tenant, embedding.model, error, embedding.maxAttempts);
  if (job.state === EmbeddingJobState.GivenUp) {
    console.warn(`embedder: ${kind} ${ownerId} given up on after ${job.attempts} attempts; what was embedded stays searchable`);
    return true;
  }
  return false;
}
