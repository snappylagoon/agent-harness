
import { exportMemories, liftMemoryTombstone, listMemoryTombstones, memoryEmbeddingStatus } from "@agent-harness/sessions/services";
import type {
  ExportMemoriesInput,
  ExportMemoriesOutput,
  LiftMemoryTombstoneInput,
  LiftMemoryTombstoneOutput,
  ListMemoryTombstonesInput,
  ListMemoryTombstonesOutput,
  MemoryEmbeddingStatusInput,
  MemoryEmbeddingStatusOutput,
} from "@agent-harness/sessions/services";
import { tagSessionMemories } from "@agent-harness/sessions/services";
import type { TagSessionMemoriesInput, TagSessionMemoriesOutput } from "@agent-harness/sessions/services";
import type { MemoryHost } from "./Memory";

export type ListTombstonesInput = Omit<ListMemoryTombstonesInput, "tenant">;
export type LiftTombstoneInput = Omit<LiftMemoryTombstoneInput, "tenant">;
export type MemoryEmbeddingStatusHostInput = Omit<MemoryEmbeddingStatusInput, "tenant">;
export type ExportMemoriesHostInput = Omit<ExportMemoriesInput, "tenant">;
export type TagMemoriesInput = Omit<TagSessionMemoriesInput, "tenant">;

export async function listTombstones(host: MemoryHost, input: ListTombstonesInput): Promise<ListMemoryTombstonesOutput> {
  return await host.withEnv((env) => listMemoryTombstones(env, { ...input, tenant: host.tenant }));
}

export async function liftTombstone(host: MemoryHost, input: LiftTombstoneInput): Promise<LiftMemoryTombstoneOutput> {
  return await host.withEnv((env) => liftMemoryTombstone(env, { caller: input.caller, tombstoneId: input.tombstoneId, tenant: host.tenant }));
}

export async function memoryEmbeddingStatusOf(host: MemoryHost, input: MemoryEmbeddingStatusHostInput): Promise<MemoryEmbeddingStatusOutput> {
  return await host.withEnv((env) => memoryEmbeddingStatus(env, { ...input, tenant: host.tenant }));
}

export async function exportMemoriesOf(host: MemoryHost, input: ExportMemoriesHostInput): Promise<ExportMemoriesOutput> {
  return await host.withEnv((env) => exportMemories(env, { ...input, tenant: host.tenant }));
}

export async function tagMemories(host: MemoryHost, input: TagMemoriesInput): Promise<TagSessionMemoriesOutput> {
  return await host.withEnv((env) => tagSessionMemories(env, { ...input, tenant: host.tenant }));
}
