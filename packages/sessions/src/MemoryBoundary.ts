import type { SessionMemory } from "./records/Memory";
import type { MemoryVisibility } from "./records/Settings";

/**
 * A fact's sharing boundary: the facts it may be resolved against (specs/session-memory-search/deduplication.md).
 *
 * Facts are never linked, merged or collapsed on write across a sharing boundary. If a person's private chat fact were
 * linked to a tenant-wide agent-run fact, removing, editing or collapsing one would expose or change the other. The
 * boundary is per agent, even where a search reaches several: two agents knowing the same thing are two clusters.
 *
 * | The fact's visibility | Its boundary |
 * |---|---|
 * | `session` | its own session only: resolution links nothing (`memoryBoundary` is null) |
 * | `owner` | the same tenant, `agentRef`, `teamRef` and `ownerId`, among the tenant's `owner` types |
 * | `tenant` | the same tenant, `agentRef` and `teamRef`, among the tenant's `tenant` types |
 *
 * The team is the session's (`Session.teamRef`, copied onto the fact), so one team's update never supersedes another
 * team's fact of a shared agent. A fact with no team is in the no-team boundary of its agent (null matches null).
 *
 * A fact's visibility is its session type's effective `memory.visibility` (the type's layer as its tenant sees it), as a
 * search reads it (`SessionMemoryForget.visibleTypes`). This is the one rule: the resolver's SQL is its `MemoryBoundary`,
 * and the tests ask it.
 */

/**
 * The facts one fact may be linked to: `tenant`, `agentRef`, `teamRef` (null matches null), one of `sessionTypes` (the
 * tenant's types of `visibility`), and for `owner` the same `ownerId`.
 */
export type MemoryBoundary = {
  readonly tenant: string;
  readonly agentRef: string;
  readonly visibility: "owner" | "tenant";
  readonly sessionTypes: readonly string[];
  /** `owner` only. */
  readonly ownerId: string | null;
  /** The facts' team; null: the facts with no team. */
  readonly teamRef: string | null;
};

/** The effective visibility of a tenant's types, by type code: a plain record or a map. */
export type MemoryVisibilities = Readonly<Record<string, MemoryVisibility>> | ReadonlyMap<string, MemoryVisibility>;

function visibilityEntries(visibilities: MemoryVisibilities): [string, MemoryVisibility][] {
  return visibilities instanceof Map ? [...visibilities.entries()] : Object.entries(visibilities);
}

function visibilityOfType(visibilities: MemoryVisibilities, code: string): MemoryVisibility | undefined {
  if (visibilities instanceof Map) {
    return visibilities.get(code);
  }
  const record = visibilities as Readonly<Record<string, MemoryVisibility>>;
  return Object.hasOwn(record, code) ? record[code] : undefined;
}

/**
 * What two resolvers of this boundary serialise on (a Postgres advisory lock), so neither starts a twin cluster of what
 * the other is resolving.
 */
export function memoryBoundaryLockKey(boundary: MemoryBoundary): string {
  const key = `memory-boundary\u001f${boundary.tenant}\u001f${boundary.agentRef}\u001f${boundary.visibility}\u001f${boundary.ownerId || ""}`;
  // no team keeps the key it had before teams, so an older worker mid-deploy serialises on the same lock
  return boundary.teamRef === null ? key : `${key}\u001fteam\u001f${boundary.teamRef}`;
}

/** Whether `fact` is among the facts this boundary reaches. */
export function memoryBoundaryHolds(boundary: MemoryBoundary, fact: SessionMemory): boolean {
  return (
    fact.tenant === boundary.tenant &&
    fact.agentRef === boundary.agentRef &&
    fact.teamRef === boundary.teamRef &&
    boundary.sessionTypes.includes(fact.sessionType) &&
    (boundary.visibility !== "owner" || fact.ownerId === boundary.ownerId)
  );
}

/**
 * `fact`'s boundary, given the effective visibility of its tenant's types (`visibilities`, a type missing is `session`);
 * null when it is `session` (its own session only), or the fact has no agent (or, for an owner boundary, no owner).
 */
export function memoryBoundary(fact: SessionMemory, visibilities: MemoryVisibilities): MemoryBoundary | null {
  const visibility: MemoryVisibility =
    fact.sessionType !== null && fact.sessionType !== undefined
      ? (visibilityOfType(visibilities, fact.sessionType) ?? "session")
      : "session";
  if (visibility === "session") {
    return null;
  }
  if (fact.agentRef === null || fact.agentRef === undefined) {
    return null;
  }
  if (visibility === "owner" && (fact.ownerId === null || fact.ownerId === undefined)) {
    return null;
  }
  return {
    tenant: fact.tenant,
    agentRef: fact.agentRef,
    visibility,
    sessionTypes: visibilityEntries(visibilities)
      .filter(([, seen]) => seen === visibility)
      .map(([code]) => code)
      .sort(),
    ownerId: visibility === "owner" ? fact.ownerId : null,
    teamRef: fact.teamRef ?? null,
  };
}
