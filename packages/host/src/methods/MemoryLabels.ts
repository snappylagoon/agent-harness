
import { createMemoryLabel, deleteMemoryLabel, listMemoryLabels, updateMemoryLabel } from "@agent-harness/sessions/services";
import type {
  CreateMemoryLabelInput,
  DeleteMemoryLabelInput,
  ListMemoryLabelsInput,
  ListMemoryLabelsOutput,
  MemoryLabelUsage,
  UpdateMemoryLabelInput,
} from "@agent-harness/sessions/services";
import type { MemoryHost } from "./Memory";

export type ListLabelsInput = Omit<ListMemoryLabelsInput, "tenant">;
export type CreateLabelInput = Omit<CreateMemoryLabelInput, "tenant">;
export type UpdateLabelInput = Omit<UpdateMemoryLabelInput, "tenant">;
export type DeleteLabelInput = Omit<DeleteMemoryLabelInput, "tenant">;

export async function listLabels(host: MemoryHost, input: ListLabelsInput): Promise<ListMemoryLabelsOutput> {
  return await host.withEnv((env) => listMemoryLabels(env, { ...input, tenant: host.tenant }));
}

export async function createLabel(host: MemoryHost, input: CreateLabelInput): Promise<{ readonly label: MemoryLabelUsage }> {
  return await host.withEnv((env) => createMemoryLabel(env, { ...input, tenant: host.tenant }));
}

export async function updateLabel(host: MemoryHost, input: UpdateLabelInput): Promise<{ readonly label: MemoryLabelUsage; readonly rewritten: number }> {
  return await host.withEnv((env) => updateMemoryLabel(env, { ...input, tenant: host.tenant }));
}

export async function deleteLabel(host: MemoryHost, input: DeleteLabelInput): Promise<{ readonly removed: boolean; readonly rewritten: number }> {
  return await host.withEnv((env) => deleteMemoryLabel(env, { ...input, tenant: host.tenant }));
}
