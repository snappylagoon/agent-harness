import { createHash } from "node:crypto";

import { memoryBoundary } from "./MemoryBoundary";
import type { MemoryBoundary } from "./MemoryBoundary";
import { normalStatement } from "@agent-harness/core/MemoryText";
import { newSessionMemory, newSessionMemoryTombstone } from "./records/Memory";
import type { SessionMemory, SessionMemoryTombstone } from "./records/Memory";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import { memoryVisibility } from "./SettingsLadder";

/**
 * A statement removed everywhere stays removed in its sharing boundary (specs/session-memory-search/deduplication.md,
 * layer 4): its **tombstone**, `SessionMemoryTombstone`.
 *
 * - **What one holds:** the boundary's key (`tenant`, `agentRef`, `visibility`, `teamRef`, and `ownerId` for `owner`: what
 *   `memoryBoundaryLockKey` serialises on) and `statementHash`, the SHA-256 of the statement's `normalStatement`. Never
 *   the text: a statement removed for privacy is not kept to compare against.
 * - **Who writes one:** a removal everywhere (`removeSessionMemory({ everywhere: true })`), one per distinct statement of
 *   the cluster's active members it removed.
 * - **Who reads one:** the journal, before it keeps an extracted fact (`tombstoned`, no lock: the quick filter), and
 *   resolution, under the boundary's lock, which removes an extracted copy the journal let past while the removal was
 *   committing. A statement matches when its `normalStatement` does: the model must say it the same way, in other words is
 *   another statement.
 * - **Who clears one:** a person's add or edit of the statement in the boundary (`clear`). The person says it is true
 *   again; only extraction is held back.
 * - **Teams:** one written with a team holds in that team's boundary only. One with no team (written before teams, or for a
 *   session with none) holds in every team of its agent, so a removal before the team backfill still holds after it. A
 *   clear removes only the boundary's own team's: one team's person saying it again un-forgets it for no other team.
 */

const NONE = "00000000-0000-0000-0000-000000000000";

/** What a tombstone keeps of a statement: the SHA-256 of its `normalStatement`, hex. */
export function statementHash(statement: string): string {
  return createHash("sha256").update(normalStatement(statement), "utf8").digest("hex");
}

export function tombstoneOf(
  boundary: MemoryBoundary,
  statement: string,
  options: { readonly by: string | null; readonly at: Date },
): SessionMemoryTombstone {
  return newSessionMemoryTombstone({
    tenant: boundary.tenant,
    agentRef: boundary.agentRef,
    visibility: boundary.visibility,
    ownerId: boundary.ownerId,
    teamRef: boundary.teamRef,
    statementHash: statementHash(statement),
    createdBy: options.by,
    createdAt: options.at,
  });
}

/** The `normalStatement`s among `statements` that a tombstone of `boundary` holds. */
export async function tombstoned(
  uow: ISessionUnitOfWork,
  boundary: MemoryBoundary,
  statements: Iterable<string>,
): Promise<Set<string>> {
  const byHash = new Map<string, string>();
  for (const statement of statements) {
    byHash.set(statementHash(statement), normalStatement(statement));
  }
  if (byHash.size === 0) {
    return new Set();
  }
  const found = await uow.memories.tombstoned(boundary, [...byHash.keys()]);
  const held = new Set<string>();
  for (const digest of found) {
    const normal = byHash.get(digest);
    if (normal !== undefined) {
      held.add(normal);
    }
  }
  return held;
}

/** A tombstone in `boundary` for each distinct statement that has none yet. How many were written. */
export async function bury(
  uow: ISessionUnitOfWork,
  boundary: MemoryBoundary,
  statements: Iterable<string>,
  options: { readonly by: string | null; readonly at: Date },
): Promise<number> {
  const distinct = new Map<string, string>();
  for (const statement of statements) {
    distinct.set(normalStatement(statement), statement);
  }
  const already = await tombstoned(uow, boundary, distinct.values());
  let written = 0;
  for (const [normal, statement] of distinct) {
    if (!already.has(normal)) {
      await uow.memories.addTombstone(tombstoneOf(boundary, statement, options));
      written += 1;
    }
  }
  return written;
}

/** `statement`'s tombstones in `boundary` removed: a person said it again. How many. */
export async function clear(uow: ISessionUnitOfWork, boundary: MemoryBoundary, statement: string): Promise<number> {
  return uow.memories.clearTombstones(boundary, statementHash(statement));
}

export type BoundaryScope = {
  readonly tenant: string | null;
  readonly agentRef: string | null;
  readonly sessionType: string | null;
  readonly ownerId: string | null;
  readonly teamRef?: string | null;
};

/**
 * The sharing boundary of a fact of this scope, from its own type's visibility as its tenant sees it, read in `uow`: what
 * the journal and a person's add match tombstones on. A tombstone is keyed by tenant, agent, visibility, team and owner;
 * the other types of that visibility (`MemoryBoundary.sessionTypes`, resolution's search) are not read.
 */
export async function boundaryOfScope(uow: ISessionUnitOfWork, scope: BoundaryScope): Promise<MemoryBoundary | null> {
  const { tenant, agentRef, sessionType, ownerId } = scope;
  if (tenant === null || sessionType === null || agentRef === null || ownerId === null) {
    // a fact written before its scope was kept (migration 005's nullable columns) has no shared boundary
    return null;
  }
  const layer = await uow.sessionTypes.latestSettings(sessionType);
  if (layer === null) {
    return null;
  }
  // the rule reads a fact's scope; this one is never written
  const probe: SessionMemory = newSessionMemory({
    sessionId: NONE,
    timelineId: NONE,
    sourceTurnId: NONE,
    kind: "",
    statement: "",
    tenant,
    agentRef,
    sessionType,
    ownerId,
    teamRef: scope.teamRef ?? null,
  });
  return memoryBoundary(probe, { [sessionType]: memoryVisibility(layer.config) });
}

/** `boundaryOfScope` of `fact`'s scope. */
export async function boundaryOfSession(uow: ISessionUnitOfWork, fact: SessionMemory): Promise<MemoryBoundary | null> {
  return boundaryOfScope(uow, {
    tenant: fact.tenant,
    agentRef: fact.agentRef,
    sessionType: fact.sessionType,
    ownerId: fact.ownerId,
    teamRef: fact.teamRef,
  });
}
