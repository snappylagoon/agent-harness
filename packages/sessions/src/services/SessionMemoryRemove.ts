import type { AiCaller } from "@agent-harness/core/Authoring";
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


export type RemoveSessionMemoryInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly memoryId: string;
  readonly withHistory?: boolean;
  readonly everywhere?: boolean;
};

export type RemoveSessionMemoryOutput = {
  readonly removed: boolean;
  readonly removedIds: readonly string[];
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
  await env.uow.memories.forgetStatements(session.id, removed);
  await changed(env, session, MemoryChangeAction.Removed, removed, {
    by: input.caller,
    sourceTurnId: found.sourceTurnId,
  });
  const reinstated = await reinstate(env, removed);
  return { removed: true, removedIds: removed, reinstatedIds: reinstated };
}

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


export type SessionMemoryMembersInput = { readonly caller: AiCaller; readonly memoryId: string };

export type SessionMemoryMembersOutput = {
  readonly items: readonly SessionMemory[];
  readonly hidden: number;
};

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
