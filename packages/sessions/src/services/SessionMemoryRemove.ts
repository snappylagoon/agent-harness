/** `removeSessionMemory` (one fact, or everywhere) and `sessionMemoryMembers`. */
import type { AiCaller } from "@agent-harness/core/Caller";
import { allowed, SessionAction } from "../Access";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import { memoryBoundary } from "../MemoryBoundary";
import type { MemoryBoundary } from "../MemoryBoundary";
import { bury } from "../MemoryTombstones";
import { MemoryChangeAction, sessionMemoryBare } from "../records";
import type { Session, SessionMemory } from "../records";
import { everywhereOf, historyOf, recordRemoval, reinstate, statementsOf, visibleTypes } from "./SessionMemoryForget";
import { loadSession, sessionAccess } from "./Support";
import type { SessionEnv } from "./Support";
import { changed, memoryAndSession, memoryBoundaryKey } from "./SessionMemoryShared";

// ── remove ─────────────────────────────────────────────────────────────────────

export type RemoveSessionMemoryInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly memoryId: string;
  /** Also the chain of facts this one replaced by an edit, back to the first: text removed for privacy is not kept. */
  readonly withHistory?: boolean;
  /**
   * Every member of its cluster in its sharing boundary, each with its history, and a tombstone so extraction does not
   * keep it again there. Refused `not_resolved` before the embedder resolved the fact, and `memory_not_shared` for a fact
   * of a `session` type.
   */
  readonly everywhere?: boolean;
};

export type RemoveSessionMemoryOutput = {
  readonly removed: boolean;
  /** Every fact removed: this one, then its history when asked; everywhere, then every other fact taken, oldest first. */
  readonly removedIds: readonly string[];
  /** Facts that named a removed one in `supersededBy`, active again. */
  readonly reinstatedIds: readonly string[];
};

export async function removeSessionMemory(
  env: SessionEnv,
  input: RemoveSessionMemoryInput,
): Promise<RemoveSessionMemoryOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
  if (input.everywhere ?? false) {
    return removeEverywhere(env, input, session);
  }
  // the session, then the fact
  const found = await env.uow.memories.get(input.memoryId, { lock: true });
  if (found === null || found.sessionId !== session.id) {
    throw new SessionNotFound("memory_not_found", `no memory ${input.memoryId} in this session`);
  }
  const history = (input.withHistory ?? false) ? historyOf(found, await env.uow.memories.ofSession(session.id)) : [];
  const gone = [found, ...history];
  for (const memory of gone) {
    await env.uow.memories.remove(memory.id);
  }
  const removed = gone.map((memory) => memory.id);
  // before its own change, which keeps none
  await env.uow.memories.forgetStatements(session.id, removed);
  await changed(env, session, MemoryChangeAction.Removed, removed, {
    by: input.caller,
    sourceTurnId: found.sourceTurnId,
  });
  const reinstated = await reinstate(env, removed);
  return { removed: true, removedIds: removed, reinstatedIds: reinstated };
}

/** The boundary a removal everywhere acts in: the fact's, as its tenant's types' visibilities are now. */
async function everywhereBoundary(env: SessionEnv, found: SessionMemory): Promise<MemoryBoundary> {
  if (found.clusterId === null) {
    throw new SessionRefused(
      "not_resolved",
      "this memory is not resolved into its cluster yet: remove it here, or try again shortly",
    );
  }
  const boundary = memoryBoundary(found, await visibleTypes(env, found.tenant));
  if (boundary === null) {
    throw new SessionRefused(
      "memory_not_shared",
      "this memory is kept by its own session only: remove it here, with its history",
    );
  }
  return boundary;
}

/** How many of `facts`' sessions the caller may not administer (`Admin`); a session gone counts as one. */
async function notAdministered(env: SessionEnv, caller: AiCaller, facts: readonly SessionMemory[]): Promise<number> {
  let refused = 0;
  for (const sessionId of new Set(facts.map((fact) => fact.sessionId))) {
    const other = await env.uow.sessions.get(sessionId);
    if (other === null || !allowed(env.access, caller, other, SessionAction.Admin)) {
      refused += 1;
    }
  }
  return refused;
}

/**
 * The boundary's lock first (as resolution takes it), then the facts' rows: a resolver never links a copy into the cluster
 * while it is being removed, and one waiting reads the tombstone after this commits. A row an embedder holds (in its short write or
 * resolution unit, `skip locked`) is either a copy it is about to resolve, which reads the tombstone then and is removed, or a member it is
 * embedding: refused `memory_busy`, to try again.
 */
async function removeEverywhere(
  env: SessionEnv,
  input: RemoveSessionMemoryInput,
  session: Session,
): Promise<RemoveSessionMemoryOutput> {
  const found = await env.uow.memories.get(input.memoryId);
  if (found === null || found.sessionId !== session.id) {
    throw new SessionNotFound("memory_not_found", `no memory ${input.memoryId} in this session`);
  }
  const boundary = await everywhereBoundary(env, found);
  await env.uow.memories.lockBoundary(memoryBoundaryKey(boundary));
  const targets = await everywhereOf(env, found, boundary);
  if ((await notAdministered(env, input.caller, targets)) > 0) {
    throw new SessionForbidden(
      "memory_remove_forbidden",
      "you may not remove this memory from every session that holds it",
    );
  }
  const held = new Map(
    (await env.uow.memories.lockEach(targets.map((memory) => memory.id))).map((memory) => [memory.id, memory] as const),
  );
  const busy = targets.filter((m) => !held.has(m.id) && !(m.clusterId === null && m.supersededBy === null));
  if (busy.length > 0) {
    throw new SessionConflict("memory_busy", "a session is writing this memory right now: try again in a moment");
  }
  const gone = targets.flatMap((memory) => {
    const kept = held.get(memory.id);
    return kept !== undefined ? [kept] : [];
  });
  const buried = statementsOf(gone);
  for (const memory of gone) {
    await env.uow.memories.remove(memory.id);
  }
  await recordRemoval(env, gone, { by: input.caller.id });
  await bury(env.uow, boundary, buried, { by: input.caller.id, at: env.clock.now() });
  const removed = gone.map((memory) => memory.id);
  const reinstated = await reinstate(env, removed);
  return { removed: true, removedIds: removed, reinstatedIds: reinstated };
}

// ── members ────────────────────────────────────────────────────────────────────

export type SessionMemoryMembersInput = { readonly caller: AiCaller; readonly memoryId: string };

export type SessionMemoryMembersOutput = {
  /**
   * What removing the fact everywhere would take now, the fact first: each with its scope, so a host can check that the
   * person may remove every one before it asks to.
   */
  readonly items: readonly SessionMemory[];
  /** Of those, how many are in sessions the caller may not view: not listed, and not theirs to remove. */
  readonly hidden: number;
};

/**
 * What `removeSessionMemory({ everywhere: true })` would take (`everywhereOf`), read without locks. Refused as it would
 * be: `not_resolved`, `memory_not_shared`.
 */
export async function sessionMemoryMembers(
  env: SessionEnv,
  input: SessionMemoryMembersInput,
): Promise<SessionMemoryMembersOutput> {
  const [found] = await memoryAndSession(env, input.caller, input.memoryId, SessionAction.View);
  const boundary = await everywhereBoundary(env, found);
  const shown: SessionMemory[] = [];
  let hidden = 0;
  const viewable = new Map<string, boolean>();
  for (const memory of await everywhereOf(env, found, boundary)) {
    if (!viewable.has(memory.sessionId)) {
      const other = await env.uow.sessions.get(memory.sessionId);
      viewable.set(memory.sessionId, other !== null && (await sessionAccess(env, input.caller, other, SessionAction.View)));
    }
    if (viewable.get(memory.sessionId) === true) {
      shown.push(sessionMemoryBare(memory));
    } else {
      hidden += 1;
    }
  }
  return { items: shown, hidden };
}
