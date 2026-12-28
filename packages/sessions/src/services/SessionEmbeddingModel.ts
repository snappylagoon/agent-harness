
import { EmbeddingPurpose } from "@agent-harness/core";
import { newId } from "@agent-harness/core/Authoring";
import type { EmbedInput } from "@agent-harness/core/Authoring";
import { AiEmbeddingPurpose } from "@agent-harness/core/Authoring";
import { isAiCallError } from "@agent-harness/core/Authoring";
import type { AiUsage } from "@agent-harness/core/Authoring";
import type { AiModelCapabilities } from "@agent-harness/core/Authoring";
import type { MemoryEmbedding } from "../MemoryQuery";
import { EmbeddingJobState, VectorOwnerKind } from "../records";
import type { TurnOwner } from "../TurnOwner";
import { billed, offeringPricesOf, recordSharedUsage, recordUsage, type UsageShare } from "../Usage";
import { type SessionEnv } from "./Support";
import { NO_SESSION } from "./SessionEmbeddingOutcome";

/** What one input embeds, and the turn that owns it (null: no turn does). */
export type EmbedOwner = { readonly purpose: EmbeddingPurpose; readonly turn: TurnOwner | null };

export const UNOWNED: EmbedOwner = { purpose: EmbeddingPurpose.Unowned, turn: null };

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
  owners: readonly EmbedOwner[],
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
  await recordEmbeddingUsage(env, embedding, tenant, done.usage ?? null, inputs, owners);
  const vectors = (done.message.content ?? []).filter((part) => part.kind === "embedding").map((part) => [...(part.vector ?? [])]);
  if (vectors.length !== inputs.length || vectors.some((vector) => vector.length === 0)) {
    console.warn(`embedder: ${embedding.model} gave ${vectors.length} vector(s) for ${inputs.length} input(s), not all with a size`);
    return { vectors: null, retryable: false };
  }
  return { vectors, retryable: true };
}

/** The size of what one input sends: the weight of its share of the call's bill. */
function sizeOf(input: EmbedInput): number {
  return Math.max(1, typeof input === "string" ? input.length : JSON.stringify(input).length);
}

function sharesOf(inputs: readonly EmbedInput[], owners: readonly EmbedOwner[]): UsageShare[] {
  const shares = new Map<string, UsageShare>();
  for (const [index, input] of inputs.entries()) {
    const { purpose, turn } = owners[index] ?? UNOWNED;
    const key = turn === null ? "" : `${turn.turnId}|${purpose}`;
    const held = shares.get(key);
    const share = held ?? {
      sessionId: turn?.sessionId ?? NO_SESSION,
      turnId: turn?.turnId ?? newId(),
      purpose: turn === null ? EmbeddingPurpose.Unowned : purpose,
      messageId: turn === null ? EmbeddingPurpose.Unowned : `${purpose}:${newId()}`,
      weight: 0,
    };
    shares.set(key, { ...share, weight: share.weight + sizeOf(input) });
  }
  // One order for every drain, so two of them cannot each wait for the other's turn row.
  return [...shares.values()].sort((a, b) => a.turnId.localeCompare(b.turnId) || a.purpose.localeCompare(b.purpose));
}

async function recordEmbeddingUsage(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  tenant: string,
  usage: AiUsage | null,
  inputs: readonly EmbedInput[],
  owners: readonly EmbedOwner[],
): Promise<void> {
  if (usage === null || billed(usage).length === 0) {
    return;
  }
  const call = {
    tenant,
    step: 0,
    node: null,
    address: embedding.model,
    stopReason: null,
    usage,
    at: env.clock.now(),
    offering: (await offeringPricesOf(env.client)?.(embedding.model)) ?? null,
  };
  const shares = sharesOf(inputs, owners);
  const [only] = shares;
  if (shares.length === 1 && only !== undefined) {
    const { weight: _weight, ...row } = only;
    await recordUsage(env.uow, { ...call, ...row });
  } else {
    await recordSharedUsage(env.uow, call, shares);
  }
  await env.uow.commit();
}

export async function vectorsOf(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  profile: Profile,
  inputs: readonly EmbedInput[],
  tenant: string,
  counts: Counts,
  /** Parallel to `inputs`. An input with none is tenant spend. */
  owners: readonly EmbedOwner[] = [],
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
    const answer = await callModel(env, embedding, profile.settings, [inputs[index] as EmbedInput], tenant, counts, [owners[index] ?? UNOWNED]);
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
    const answer = await callModel(env, embedding, profile.settings, group.map((index) => inputs[index] as EmbedInput), tenant, counts, group.map((index) => owners[index] ?? UNOWNED));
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
