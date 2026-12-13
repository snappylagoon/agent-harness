/**
 * The memory label registry: seeding, the labels methods and the rules a write follows (`docs/MEMORY.md`, "Labels").
 *
 * One registry per tenant (`memory_labels`). The platform seeds today's four kinds as `system` labels, lazily and idempotently
 * (`memoryLabelsOf` seeds a tenant that has none; the host seeds at start): they cannot be removed or renamed, and only their
 * description may change. Anyone may list; creating, editing and removing a label needs the right to administer the tenant's
 * memory or to configure types (`memory_admin_forbidden`). What a fact may carry is decided here:
 *
 * - **kind**: one name, a `category` label of the registry (or one of the type's own `operations.memory.options.kinds` when it names any).
 * - **tags**: names of the registry, any purpose. A workspace's `repo:` tags are the platform's and never labels.
 * - **mode** (`operations.memory.options.labels.mode`): `create` also lets a new name become a label (`origin` `model` for the extraction
 *   model, `user` for a person's write); `existing` and `off` refuse a name that is not in the registry (a person's write is
 *   refused, the model's is dropped); `off` also gives the model no tags.
 */

import type { AiCaller } from "@agent-harness/core";
import type { FactLabels } from "@agent-harness/core";
import { REPO_PREFIX, normalTag, normalTags } from "@agent-harness/core";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import {
  MemoryLabelOrigin,
  MemoryLabelPurpose,
  MemoryLabelsMode,
  SYSTEM_MEMORY_LABELS,
  memoryLabelsMode,
  newSessionMemoryLabel,
} from "../records";
import type { Session, SessionMemoryLabel } from "../records";
import type { ISessionUnitOfWork } from "../repositories";
import { memoryKindList } from "../SettingsLadder";
import { canAdminTenant, canConfigureTypes } from "../Access";
import { sessionConfigOf } from "./SessionSettings";
import type { SessionEnv } from "./Support";

const MAX_DESCRIPTION = 300;

/**
 * Who may change the registry: whoever administers the tenant's memory (`canAdminTenant`, as `memory.admin.*`) or an operator, who also writes
 * the settings of the types that name the labels (`canConfigureTypes`: the desktop app's own token). Anyone else is `memory_admin_forbidden`.
 */
function requireLabelAdmin(env: SessionEnv, caller: AiCaller, tenant: string): void {
  if (!canAdminTenant(env.access, caller, tenant) && !canConfigureTypes(env.access, caller)) {
    throw new SessionForbidden("memory_admin_forbidden", "you may not change this tenant's memory labels");
  }
}

/** Seed the system labels of the tenant: each that is missing is added, the rest left as they are (idempotent). */
export async function seedMemoryLabels(uow: ISessionUnitOfWork, tenant: string): Promise<void> {
  for (const seed of SYSTEM_MEMORY_LABELS) {
    await uow.memoryLabels.ensure(
      newSessionMemoryLabel({ tenant, name: seed.name, purpose: seed.purpose, description: seed.description, system: true, origin: MemoryLabelOrigin.Seed }),
    );
  }
}

/** The tenant's labels by name, seeding the system labels the tenant lacks (a new tenant has none). */
export async function memoryLabelsOf(uow: ISessionUnitOfWork, tenant: string): Promise<ReadonlyMap<string, SessionMemoryLabel>> {
  let labels = await uow.memoryLabels.list(tenant);
  if (SYSTEM_MEMORY_LABELS.some((seed) => !labels.some((label) => label.name === seed.name))) {
    await seedMemoryLabels(uow, tenant);
    labels = await uow.memoryLabels.list(tenant);
  }
  return new Map(labels.map((label) => [label.name, label] as const));
}

/** Add a label a write brought (idempotent: a name already there is left as it is). */
export async function registerMemoryLabel(
  uow: ISessionUnitOfWork,
  tenant: string,
  name: string,
  purpose: MemoryLabelPurpose,
  origin: MemoryLabelOrigin,
  by: string | null,
): Promise<void> {
  await uow.memoryLabels.ensure(newSessionMemoryLabel({ tenant, name, purpose, origin, createdBy: by }));
}

/** A label name as it is kept, or `memory_label_invalid`. */
export function labelNameOf(name: string): string {
  const normal = normalTag(name);
  if (normal === null || normal.startsWith(REPO_PREFIX)) {
    throw new SessionRefused(
      "memory_label_invalid",
      `'${name}' is not a label name: at most 64 characters, a letter or digit first, then letters, digits and . _ : / -, and not ${REPO_PREFIX}`,
    );
  }
  return normal;
}

function descriptionOf(text: string | undefined): string {
  const value = (text ?? "").trim();
  if (value.length > MAX_DESCRIPTION) {
    throw new SessionRefused("memory_label_invalid", `a description is at most ${MAX_DESCRIPTION} characters`);
  }
  return value;
}

// ── the methods ───────────────────────────────────────────────────────────────────────────────────────────────────

export type ListMemoryLabelsInput = { readonly tenant: string; readonly caller: AiCaller };
/** A label and how many standing facts carry it. */
export type MemoryLabelUsage = SessionMemoryLabel & { readonly usage: number };
export type ListMemoryLabelsOutput = { readonly items: readonly MemoryLabelUsage[] };

export async function listMemoryLabels(env: SessionEnv, input: ListMemoryLabelsInput): Promise<ListMemoryLabelsOutput> {
  const labels = await memoryLabelsOf(env.uow, input.tenant);
  const counts = await env.uow.memories.labelCounts(input.tenant);
  return { items: [...labels.values()].map((label) => ({ ...label, usage: counts.get(label.name) ?? 0 })) };
}

export type CreateMemoryLabelInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly name: string;
  readonly purpose?: MemoryLabelPurpose;
  readonly description?: string;
};

export async function createMemoryLabel(env: SessionEnv, input: CreateMemoryLabelInput): Promise<{ readonly label: MemoryLabelUsage }> {
  requireLabelAdmin(env, input.caller, input.tenant);
  const name = labelNameOf(input.name);
  const held = await memoryLabelsOf(env.uow, input.tenant);
  if (held.has(name)) {
    throw new SessionConflict("memory_label_exists", `the label '${name}' exists`);
  }
  const label = newSessionMemoryLabel({
    tenant: input.tenant,
    name,
    purpose: input.purpose ?? MemoryLabelPurpose.Tag,
    description: descriptionOf(input.description),
    origin: MemoryLabelOrigin.User,
    createdBy: input.caller.id,
  });
  await env.uow.memoryLabels.add(label);
  return { label: { ...label, usage: 0 } };
}

async function labelOf(env: SessionEnv, tenant: string, labelId: string): Promise<SessionMemoryLabel> {
  const label = await env.uow.memoryLabels.getById(labelId);
  if (label === null || label.tenant !== tenant) {
    throw new SessionNotFound("memory_label_not_found", `no label ${labelId}`);
  }
  return label;
}

export type UpdateMemoryLabelInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly labelId: string;
  readonly name?: string;
  readonly purpose?: MemoryLabelPurpose;
  readonly description?: string;
};

/**
 * Rename, change the purpose, or describe a label. A system label's description only: its name and purpose are fixed
 * (`memory_label_system`). A rename rewrites the facts that carry the name (their kind, their tags). A `category` made a
 * `tag` while facts use it as their kind is refused (`memory_label_in_use`).
 */
export async function updateMemoryLabel(
  env: SessionEnv,
  input: UpdateMemoryLabelInput,
): Promise<{ readonly label: MemoryLabelUsage; readonly rewritten: number }> {
  requireLabelAdmin(env, input.caller, input.tenant);
  const label = await labelOf(env, input.tenant, input.labelId);
  const name = input.name !== undefined ? labelNameOf(input.name) : label.name;
  const purpose = input.purpose ?? label.purpose;
  const renamed = name !== label.name;
  if (label.system && (renamed || purpose !== label.purpose)) {
    throw new SessionConflict("memory_label_system", `'${label.name}' is a system label: only its description can change`);
  }
  if (renamed && (await memoryLabelsOf(env.uow, input.tenant)).has(name)) {
    throw new SessionConflict("memory_label_exists", `the label '${name}' exists`);
  }
  const carrying = renamed || purpose !== label.purpose ? await env.uow.memories.carrying(input.tenant, label.name) : [];
  if (purpose === MemoryLabelPurpose.Tag && label.purpose === MemoryLabelPurpose.Category) {
    const asKind = carrying.filter((memory) => memory.kind === label.name).length;
    if (asKind > 0) {
      throw new SessionConflict("memory_label_in_use", `${asKind} facts have '${label.name}' as their kind`, { facts: asKind });
    }
  }
  let rewritten = 0;
  if (renamed) {
    for (const memory of carrying) {
      if (memory.kind === label.name) {
        await env.uow.memories.setKind(memory.id, name);
      }
      if (memory.tags.includes(label.name)) {
        await env.uow.memories.setTags(memory.id, normalTags(memory.tags.map((tag) => (tag === label.name ? name : tag))));
      }
      rewritten += 1;
    }
  }
  const changed: SessionMemoryLabel = {
    ...label,
    name,
    purpose,
    description: input.description !== undefined ? descriptionOf(input.description) : label.description,
  };
  await env.uow.memoryLabels.save(changed);
  return { label: { ...changed, usage: (await env.uow.memories.labelCounts(input.tenant)).get(name) ?? 0 }, rewritten };
}

export type DeleteMemoryLabelInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly labelId: string;
  /** Another label the facts that carry this one take instead. */
  readonly reassignTo?: string;
  /** Take the label off the facts' tags (a fact that has it as its kind needs `reassignTo`). */
  readonly strip?: boolean;
};

/**
 * Remove a label. A system label is never removed (`memory_label_system`). While facts carry it, the call is refused
 * (`memory_label_in_use`, naming how many) unless `reassignTo` names another label of the tenant, which the facts take, or
 * `strip` takes it off their tags.
 */
export async function deleteMemoryLabel(
  env: SessionEnv,
  input: DeleteMemoryLabelInput,
): Promise<{ readonly removed: boolean; readonly rewritten: number }> {
  requireLabelAdmin(env, input.caller, input.tenant);
  const label = await labelOf(env, input.tenant, input.labelId);
  if (label.system) {
    throw new SessionConflict("memory_label_system", `'${label.name}' is a system label: it cannot be removed`);
  }
  const carrying = await env.uow.memories.carrying(input.tenant, label.name);
  const asKind = carrying.filter((memory) => memory.kind === label.name);
  let target: SessionMemoryLabel | null = null;
  if (input.reassignTo !== undefined) {
    target = (await memoryLabelsOf(env.uow, input.tenant)).get(labelNameOf(input.reassignTo)) ?? null;
    if (target === null || target.id === label.id) {
      throw new SessionNotFound("memory_label_not_found", `no label '${input.reassignTo}' to reassign to`);
    }
    if (asKind.length > 0 && target.purpose !== MemoryLabelPurpose.Category) {
      throw new SessionRefused("memory_label_invalid", `'${target.name}' is a tag: facts that have '${label.name}' as their kind need a category`);
    }
  }
  if (carrying.length > 0 && target === null && !(input.strip === true && asKind.length === 0)) {
    throw new SessionConflict(
      "memory_label_in_use",
      `${carrying.length} facts carry '${label.name}': give reassign_to${asKind.length === 0 ? " or strip" : ""}`,
      { facts: carrying.length, as_kind: asKind.length },
    );
  }
  for (const memory of carrying) {
    if (target !== null && memory.kind === label.name) {
      await env.uow.memories.setKind(memory.id, target.name);
    }
    if (memory.tags.includes(label.name)) {
      const kept = memory.tags.filter((tag) => tag !== label.name);
      await env.uow.memories.setTags(memory.id, normalTags(target !== null ? [...kept, target.name] : kept));
    }
  }
  await env.uow.memoryLabels.delete(label.id);
  return { removed: true, rewritten: carrying.length };
}

// ── the rules a write follows ─────────────────────────────────────────────────────────────────────────────────────

/** What the session's settings say about labels: the mode, and the type's own closed list of kinds when it names one. */
export async function labelRulesOf(
  env: SessionEnv,
  session: Session,
): Promise<{ readonly mode: MemoryLabelsMode; readonly kinds: readonly string[] | null }> {
  const config = await sessionConfigOf(env, session);
  return { mode: memoryLabelsMode(config), kinds: memoryKindList(config) };
}

/**
 * What the extraction operation is told about labels for a turn: the mode, and the labels it may choose from (the tenant's
 * registry). Mode `off` lists the categories only. The type's closed list of kinds, when it names one, is the operation's `kinds`.
 */
export async function extractionLabelsOf(uow: ISessionUnitOfWork, tenant: string, mode: MemoryLabelsMode): Promise<FactLabels> {
  const labels = [...(await memoryLabelsOf(uow, tenant)).values()];
  const named = (label: SessionMemoryLabel): { name: string; description: string } => ({ name: label.name, description: label.description });
  return {
    mode,
    kinds: labels.filter((label) => label.purpose === MemoryLabelPurpose.Category).map(named),
    tags: mode === MemoryLabelsMode.Off ? [] : labels.map(named),
  };
}

/**
 * The kind a person's write may use, as it is kept. The type's `operations.memory.options.kinds`, when it names any, is the closed list.
 * Otherwise a `category` label of the registry; in mode `create` a new name becomes one (origin `user`). Anything else is
 * `memory_kind_not_allowed`.
 */
export async function checkedKind(env: SessionEnv, session: Session, kind: string, by: AiCaller): Promise<string> {
  const rules = await labelRulesOf(env, session);
  if (rules.kinds !== null) {
    if (!rules.kinds.includes(kind)) {
      throw new SessionRefused("memory_kind_not_allowed", `'${kind}' is not one of this session's kinds: ${rules.kinds.join(", ")}`);
    }
    return kind;
  }
  const labels = await memoryLabelsOf(env.uow, session.tenant);
  const categories = [...labels.values()].filter((label) => label.purpose === MemoryLabelPurpose.Category).map((label) => label.name);
  const name = normalTag(kind);
  const held = name !== null ? labels.get(name) : undefined;
  if (name !== null && held !== undefined && held.purpose === MemoryLabelPurpose.Category) {
    return name;
  }
  if (name !== null && held === undefined && !name.startsWith(REPO_PREFIX) && rules.mode === MemoryLabelsMode.Create) {
    await registerMemoryLabel(env.uow, session.tenant, name, MemoryLabelPurpose.Category, MemoryLabelOrigin.User, by.id);
    return name;
  }
  throw new SessionRefused("memory_kind_not_allowed", `'${kind}' is not one of this session's kinds: ${categories.join(", ")}`);
}

/**
 * The tags a person's write may use (already normalised by `tagsChecked`). A name of the registry is kept; a new one becomes
 * a label in mode `create` (origin `user`) and is refused otherwise (`memory_label_not_found`). `repo:` tags are the
 * platform's and pass.
 */
export async function checkedLabelTags(env: SessionEnv, session: Session, tags: readonly string[], by: AiCaller): Promise<readonly string[]> {
  const own = tags.filter((tag) => !tag.startsWith(REPO_PREFIX));
  if (own.length === 0) {
    return tags;
  }
  const labels = await memoryLabelsOf(env.uow, session.tenant);
  const missing = own.filter((tag) => !labels.has(tag));
  if (missing.length > 0) {
    if ((await labelRulesOf(env, session)).mode !== MemoryLabelsMode.Create) {
      throw new SessionRefused("memory_label_invalid", `no label ${missing.map((tag) => `'${tag}'`).join(", ")}: this session may not create labels`);
    }
    for (const tag of missing) {
      await registerMemoryLabel(env.uow, session.tenant, tag, MemoryLabelPurpose.Tag, MemoryLabelOrigin.User, by.id);
    }
  }
  return tags;
}
