
import type { AiCaller } from "@agent-harness/core/Authoring";
import { canAdminTenant } from "../Access";
import { SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import type { MemoryPageCursor } from "../repositories/Memories";
import { VectorOwnerKind, sessionMemoryBare } from "../records";
import type { SessionMemory, SessionMemoryTombstone } from "../records";
import { historyOf } from "./SessionMemoryForget";
import { type SessionEnv, sessionEmbeddingOf } from "./Support";

function cursorOf(at: Date | null, key: string): string {
  return `${at !== null ? at.toISOString() : ""}|${key}`;
}

function after(cursor: string | null | undefined): MemoryPageCursor | null {
  if (cursor === null || cursor === undefined || cursor === "") {
    return null;
  }
  const split = cursor.indexOf("|");
  const at = new Date(split < 0 ? cursor : cursor.slice(0, split));
  const key = split < 0 ? "" : cursor.slice(split + 1);
  if (Number.isNaN(at.getTime()) || key === "") {
    throw new SessionRefused("bad_cursor", "the cursor is not one this service gave");
  }
  return [at, key];
}

export function requireTenantAdmin(env: SessionEnv, caller: AiCaller, tenant: string): void {
  if (!canAdminTenant(env.access, caller, tenant)) {
    throw new SessionForbidden("memory_admin_forbidden", "you may not administer this tenant's memory as a whole");
  }
}

function requireLimit(limit: number, max: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw new SessionRefused("invalid_input", `limit is 1 to ${max}`);
  }
}


export type ListMemoryTombstonesInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly agentRef?: string | null;
  readonly visibility?: string | null;
  readonly teamRef?: string | null;
  readonly cursor?: string | null;
  readonly limit?: number;
};

export type ListMemoryTombstonesOutput = {
  readonly items: readonly SessionMemoryTombstone[];
  readonly nextCursor: string | null;
};

export async function listMemoryTombstones(
  env: SessionEnv,
  input: ListMemoryTombstonesInput,
): Promise<ListMemoryTombstonesOutput> {
  requireTenantAdmin(env, input.caller, input.tenant);
  const limit = input.limit ?? 100;
  requireLimit(limit, 500);
  const found = await env.uow.memories.tombstones(input.tenant, {
    agentRef: input.agentRef ?? null,
    visibility: input.visibility ?? null,
    teamRef: input.teamRef ?? null,
    after: after(input.cursor),
    limit: limit + 1,
  });
  const more = found.length > limit;
  const page = found.slice(0, limit);
  const last = more ? page[page.length - 1] : undefined;
  return { items: page, nextCursor: last !== undefined ? cursorOf(last.createdAt, last.id) : null };
}

export type LiftMemoryTombstoneInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly tombstoneId: string;
};

export type LiftMemoryTombstoneOutput = { readonly tombstone: SessionMemoryTombstone; readonly lifted: boolean };

export async function liftMemoryTombstone(
  env: SessionEnv,
  input: LiftMemoryTombstoneInput,
): Promise<LiftMemoryTombstoneOutput> {
  const found = await env.uow.memories.getTombstone(input.tombstoneId);
  if (found === null || found.tenant !== input.tenant) {
    throw new SessionNotFound("tombstone_not_found", `no tombstone ${input.tombstoneId}`);
  }
  const owner = found.visibility === "owner" && found.ownerId === input.caller.id;
  if (!(canAdminTenant(env.access, input.caller, input.tenant) || owner || found.createdBy === input.caller.id)) {
    throw new SessionForbidden(
      "tombstone_lift_forbidden",
      "only who removed it everywhere, its boundary's owner, or an admin may lift it",
    );
  }
  await env.uow.memories.removeTombstone(found.id);
  return { tombstone: found, lifted: true };
}


export type MemoryEmbeddingStatusInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly maxAttempts?: number;
};

export type EmbeddingKindStatus = {
  readonly pending: number;
  readonly givenUp: number;
  readonly embedded: number;
  readonly byModel: Readonly<Record<string, number>>;
};

export type MemoryEmbeddingStatusOutput = {
  readonly pending: number;
  readonly givenUp: number;
  readonly byModel: Readonly<Record<string, number>>;
  readonly kinds: Readonly<Record<VectorOwnerKind, EmbeddingKindStatus>>;
};

export async function memoryEmbeddingStatus(
  env: SessionEnv,
  input: MemoryEmbeddingStatusInput,
): Promise<MemoryEmbeddingStatusOutput> {
  requireTenantAdmin(env, input.caller, input.tenant);
  const limit = input.maxAttempts ?? sessionEmbeddingOf(env)?.maxAttempts;
  const [pending, givenUp, byModel] = await env.uow.memories.embeddingStatus(input.tenant, limit);
  const embeddedFacts = Object.values(byModel).reduce((sum, count) => sum + count, 0);
  const jobs = async (kind: VectorOwnerKind): Promise<EmbeddingKindStatus> => {
    const counts = await env.uow.embeddingJobs.statusCounts(input.tenant, kind, limit);
    return {
      pending: counts.pending,
      givenUp: counts.given_up,
      embedded: counts.done,
      byModel: await env.uow.vectors.modelCounts(input.tenant, kind),
    };
  };
  return {
    pending,
    givenUp,
    byModel,
    kinds: {
      memory_fact: { pending, givenUp, embedded: embeddedFacts, byModel },
      edge: await jobs(VectorOwnerKind.Edge),
      turn_summary: await jobs(VectorOwnerKind.TurnSummary),
      file_unit: await jobs(VectorOwnerKind.FileUnit),
    },
  };
}


export type ExportMemoriesInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly sessionId?: string | null;
  readonly agentRef?: string | null;
  readonly withHistory?: boolean;
  readonly cursor?: string | null;
  readonly limit?: number;
};

export type ExportedMemory = {
  readonly memory: SessionMemory;
  readonly history: readonly string[];
};

export type ExportMemoriesOutput = {
  readonly items: readonly ExportedMemory[];
  readonly nextCursor: string | null;
};

export async function exportMemories(env: SessionEnv, input: ExportMemoriesInput): Promise<ExportMemoriesOutput> {
  requireTenantAdmin(env, input.caller, input.tenant);
  const limit = input.limit ?? 200;
  requireLimit(limit, 1000);
  const found = await env.uow.memories.page(input.tenant, {
    sessionId: input.sessionId ?? null,
    agentRef: input.agentRef ?? null,
    after: after(input.cursor),
    limit: limit + 1,
  });
  const more = found.length > limit;
  const page = found.slice(0, limit);
  const sessions = new Map<string, readonly SessionMemory[]>();
  const items: ExportedMemory[] = [];
  for (const fact of page) {
    let history: string[] = [];
    if (input.withHistory ?? false) {
      let held = sessions.get(fact.sessionId);
      if (held === undefined) {
        held = await env.uow.memories.ofSession(fact.sessionId);
        sessions.set(fact.sessionId, held);
      }
      history = historyOf(fact, held).map((earlier) => earlier.id);
    }
    items.push({ memory: sessionMemoryBare(fact), history });
  }
  const last = more ? page[page.length - 1] : undefined;
  return { items, nextCursor: last !== undefined ? cursorOf(last.createdAt, last.id) : null };
}
