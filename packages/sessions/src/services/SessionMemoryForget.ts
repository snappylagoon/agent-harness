/**
 * Forgetting a fact everywhere in its sharing boundary, and what any removal leaves behind
 * (specs/session-memory-search/deduplication.md, layer 4).
 *
 * - **Everywhere** (`everywhereOf`): every fact of the removed fact's cluster inside its boundary as it is now
 *   (`memoryBoundary` over the tenant's types' visibilities read now, never the cluster's past), superseded ones too,
 *   each with its edited history, and the active copies there that the embedder has not resolved yet and that say one of
 *   its active members' statements. A member outside the boundary is never taken, even though it shares the cluster.
 * - **What a removal records** (`recordRemoval`): one `removed` change per session it took facts from, with the
 *   statements that session's earlier changes keep of them blanked.
 * - **No fact is left superseded by a fact that is gone** (`reinstate`): after any removal, of the facts that named a
 *   removed one in `supersededBy`, the first in a cluster's order (`currentFirst`) becomes active again, and the rest
 *   name it instead. Grouped by boundary (a `session` fact by its session). No `SessionMemoryChange` is recorded.
 * - **Visibilities** (`visibleTypes`): every type whose facts a cross-session search may find for a tenant, with its
 *   visibility; the boundary rule and the search read the same.
 */

import { memoryBoundary, memoryBoundaryHolds, memoryBoundaryLockKey } from "../MemoryBoundary";
import type { MemoryBoundary } from "../MemoryBoundary";
import { currentFirst } from "../MemoryQuery";
import { MemoryChangeAction, MemoryOrigin, newSessionMemoryChange } from "../records";
import type { MemoryVisibility, SessionMemory } from "../records";
import { memoryVisibility } from "../SettingsLadder";
import type { SessionEnv } from "./Support";

/** Every type whose facts a cross-session search may find for `tenant`, with its visibility (`owner` or `tenant`). */
export async function visibleTypes(env: SessionEnv, tenant: string): Promise<Map<string, MemoryVisibility>> {
  const visible = new Map<string, MemoryVisibility>();
  // every type's latest settings at once: the number of statements does not grow with the number of types
  for (const [code, layer] of await env.uow.sessionTypes.latestSettingsOfAll()) {
    const visibility = memoryVisibility(layer.config);
    if (visibility !== "session") {
      visible.set(code, visibility);
    }
  }
  return visible;
}

/** The facts `memory` replaced by edits: while a fact is `edited`, the one it superseded, back to the first. */
export function historyOf(memory: SessionMemory, every: readonly SessionMemory[]): SessionMemory[] {
  const replacedBy = new Map<string, SessionMemory>();
  for (const fact of every) {
    if (fact.supersededBy !== null) {
      replacedBy.set(fact.supersededBy, fact);
    }
  }
  const chain: SessionMemory[] = [];
  let current = memory;
  while (current.origin === MemoryOrigin.Edited) {
    const earlier = replacedBy.get(current.id);
    if (earlier === undefined || chain.some((fact) => fact.id === earlier.id)) {
      break;
    }
    chain.push(earlier);
    current = earlier;
  }
  return chain;
}

/** The statements a removal everywhere buries: the active facts' (an earlier version is not the fact any more). */
export function statementsOf(facts: Iterable<SessionMemory>): string[] {
  return [...facts].filter((fact) => fact.supersededBy === null).map((fact) => fact.statement);
}

function createdOrder(left: SessionMemory, right: SessionMemory): number {
  if (left.createdAt === null || right.createdAt === null) {
    if (left.createdAt === right.createdAt) {
      return 0;
    }
    return left.createdAt === null ? 1 : -1;
  }
  return left.createdAt.getTime() - right.createdAt.getTime();
}

/** What removing `fact` everywhere takes: `fact` first, then the rest oldest first (see the module). */
export async function everywhereOf(
  env: SessionEnv,
  fact: SessionMemory,
  boundary: MemoryBoundary,
): Promise<SessionMemory[]> {
  if (fact.clusterId === null) {
    throw new Error("everywhereOf needs a fact with a cluster");
  }
  const taken = new Map<string, SessionMemory>([[fact.id, fact]]);
  for (const member of await env.uow.memories.ofCluster(boundary, fact.clusterId)) {
    if (memoryBoundaryHolds(boundary, member) && !taken.has(member.id)) {
      taken.set(member.id, member);
    }
  }
  const bySession = new Map<string, readonly SessionMemory[]>();
  for (const member of [...taken.values()]) {
    if (member.origin !== MemoryOrigin.Edited) {
      continue;
    }
    if (!bySession.has(member.sessionId)) {
      bySession.set(member.sessionId, await env.uow.memories.ofSession(member.sessionId));
    }
    for (const earlier of historyOf(member, bySession.get(member.sessionId) ?? [])) {
      if (memoryBoundaryHolds(boundary, earlier) && !taken.has(earlier.id)) {
        taken.set(earlier.id, earlier);
      }
    }
  }
  const statements = statementsOf(taken.values());
  for (const copy of await env.uow.memories.unresolvedCopies(boundary, statements)) {
    if (memoryBoundaryHolds(boundary, copy) && !taken.has(copy.id)) {
      taken.set(copy.id, copy);
    }
  }
  const rest = [...taken.values()].filter((member) => member.id !== fact.id).sort(createdOrder);
  return [fact, ...rest];
}

/**
 * One `removed` change per session `gone` took facts from, in the caller's unit, each naming that session's facts (in
 * the order of `gone`) and blanking the statements its earlier changes keep of them.
 */
export async function recordRemoval(
  env: SessionEnv,
  gone: readonly SessionMemory[],
  options: { readonly by: string | null },
): Promise<void> {
  const bySession = new Map<string, SessionMemory[]>();
  for (const memory of gone) {
    const facts = bySession.get(memory.sessionId) ?? [];
    facts.push(memory);
    bySession.set(memory.sessionId, facts);
  }
  for (const [sessionId, facts] of bySession) {
    const removed = facts.map((memory) => memory.id);
    const [first] = facts;
    if (first === undefined) {
      continue;
    }
    // before its own change, which keeps none
    await env.uow.memories.forgetStatements(sessionId, removed);
    await env.uow.memories.addChange(
      newSessionMemoryChange({
        sessionId,
        tenant: first.tenant,
        action: MemoryChangeAction.Removed,
        memoryIds: [...removed],
        at: env.clock.now(),
        sourceTurnId: first.sourceTurnId,
        by: options.by,
      }),
    );
  }
}

function compareCurrentFirst(left: SessionMemory, right: SessionMemory): number {
  const a = currentFirst(left);
  const b = currentFirst(right);
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index] as boolean | number | string;
    const y = b[index] as boolean | number | string;
    if (x < y) {
      return -1;
    }
    if (x > y) {
      return 1;
    }
  }
  return 0;
}

/**
 * Of the facts that named a removed one in `supersededBy`, the first of each boundary's group (`currentFirst`) active
 * again and the rest naming it, so none is superseded by a fact that is gone. The ids made active.
 */
export async function reinstate(env: SessionEnv, removed: readonly string[]): Promise<string[]> {
  const gone = new Set(removed);
  const left = (await env.uow.memories.supersededByAny(removed)).filter((fact) => !gone.has(fact.id));
  if (left.length === 0) {
    return [];
  }
  const visibilities = new Map<string, Map<string, MemoryVisibility>>();
  const groups = new Map<string, SessionMemory[]>();
  for (const fact of left) {
    let seen = visibilities.get(fact.tenant);
    if (seen === undefined) {
      seen = await visibleTypes(env, fact.tenant);
      visibilities.set(fact.tenant, seen);
    }
    const boundary = memoryBoundary(fact, seen);
    const key = boundary !== null ? memoryBoundaryLockKey(boundary) : `session\u001f${fact.sessionId}`;
    const group = groups.get(key) ?? [];
    group.push(fact);
    groups.set(key, group);
  }
  const reactivated: string[] = [];
  for (const facts of groups.values()) {
    const [first, ...rest] = [...facts].sort(compareCurrentFirst);
    if (first === undefined) {
      continue;
    }
    // only `supersededBy`, and only while it still names what was removed: a fact another unit changed meanwhile is theirs
    if ((await env.uow.memories.setSupersededBy(first.id, null, first.supersededBy)) > 0) {
      reactivated.push(first.id);
    }
    for (const fact of rest) {
      await env.uow.memories.setSupersededBy(fact.id, first.id, fact.supersededBy);
    }
  }
  return reactivated;
}
