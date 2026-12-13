/**
 * A tenant's facts as a whole, beyond one session: its tombstones (`listMemoryTombstones`, `liftMemoryTombstone`), its
 * vectors (`memoryEmbeddingStatus`, per kind of owner; queued again by `requeueMemories` and `requeueEmbeddings`), and every fact, a page at a time
 * (`exportMemories`). An import is `SessionMemory.importSessionMemories`: facts go into one session.
 *
 * A tombstone is what a removal everywhere leaves (`MemoryTombstones.bury`): its boundary's key and a hash of the
 * statement, never the statement. Lifting one deletes that row and nothing else: the facts it buried stay removed, and
 * extraction may keep the statement again in that boundary. Who may lift it: the caller who removed it everywhere, the
 * owner of an `owner` boundary, or a tenant administrator (`canAdminTenant`, computed here from the access port: no caller
 * can claim it).
 *
 * **Who may call these.** The tenant's tombstones and every fact of it are not one session's: the caller needs administrator
 * access to the tenant, the access port's `visibility` being every session of it (`everything`, bound to this tenant or to
 * none). Anyone else is refused (`memory_admin_forbidden`); a host whose callers see less narrows by `sessionId` or
 * `agentRef` itself, through a caller it has authorised.
 */

import type { AiCaller } from "@agent-harness/core/Caller";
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

/** The caller may administer the tenant's facts as a whole (`canAdminTenant`). */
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

// ── tombstones ─────────────────────────────────────────────────────────────────

export type ListMemoryTombstonesInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly agentRef?: string | null;
  /** `owner` or `tenant`. */
  readonly visibility?: string | null;
  readonly teamRef?: string | null;
  /** `nextCursor` of the page before. */
  readonly cursor?: string | null;
  /** 1 to 500; 100 when left out. */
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

/** Delete one tombstone (see the module): extraction may keep its statement again; nothing removed comes back. */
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

// ── vectors ────────────────────────────────────────────────────────────────────

export type MemoryEmbeddingStatusInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  /** The limit `pending` and `givenUp` are counted under; the host's own (`embedding.maxAttempts`) when left out. */
  readonly maxAttempts?: number;
};

/** One kind of owner's embedding state: the queue, what was given up on, what is embedded and by which model. */
export type EmbeddingKindStatus = {
  /** Waiting to be embedded, attempts left (a partly embedded owner included): the embedder's queue. */
  readonly pending: number;
  /** Attempts used up: queued again only by `requeueEmbeddings`. Partial vectors stay searchable. */
  readonly givenUp: number;
  /** Embedded completely (a job `done`; for facts, with a vector). */
  readonly embedded: number;
  /** Owners with a vector, by the model that made it. */
  readonly byModel: Readonly<Record<string, number>>;
};

export type MemoryEmbeddingStatusOutput = {
  /** Facts: no vector yet, attempts left: the embedder's queue. */
  readonly pending: number;
  /** Facts: no vector, attempts used up: queued again only by `requeueMemories`. */
  readonly givenUp: number;
  /** Facts with a vector, by the model that made it. */
  readonly byModel: Readonly<Record<string, number>>;
  /** The same, for each kind of owner: `memory_fact`, `edge`, `turn_summary`. */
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

// ── export ─────────────────────────────────────────────────────────────────────

export type ExportMemoriesInput = {
  readonly tenant: string;
  readonly caller: AiCaller;
  readonly sessionId?: string | null;
  readonly agentRef?: string | null;
  /** Each fact's edited history (`historyOf`): the ids of the facts its edits replaced. */
  readonly withHistory?: boolean;
  readonly cursor?: string | null;
  /** 1 to 1000; 200 when left out. */
  readonly limit?: number;
};

export type ExportedMemory = {
  /** Without its vector. */
  readonly memory: SessionMemory;
  /** With `withHistory`: the facts its edits replaced, newest first. */
  readonly history: readonly string[];
};

export type ExportMemoriesOutput = {
  readonly items: readonly ExportedMemory[];
  readonly nextCursor: string | null;
};

/**
 * Every fact of the tenant (superseded ones too), oldest first, a page at a time, with its provenance; never a vector. The
 * tenant's: a host whose callers see less narrows by `sessionId` or `agentRef` itself.
 */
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
