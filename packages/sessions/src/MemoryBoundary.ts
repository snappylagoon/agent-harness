import type { SessionMemory } from "./records/Memory";
import type { MemoryVisibility } from "./records/Settings";


export type MemoryBoundary = {
  readonly tenant: string;
  readonly agentRef: string;
  readonly visibility: "owner" | "tenant";
  readonly sessionTypes: readonly string[];
  readonly ownerId: string | null;
  readonly teamRef: string | null;
};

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

export function memoryBoundaryLockKey(boundary: MemoryBoundary): string {
  const key = `memory-boundary\u001f${boundary.tenant}\u001f${boundary.agentRef}\u001f${boundary.visibility}\u001f${boundary.ownerId || ""}`;
  return boundary.teamRef === null ? key : `${key}\u001fteam\u001f${boundary.teamRef}`;
}

export function memoryBoundaryHolds(boundary: MemoryBoundary, fact: SessionMemory): boolean {
  return (
    fact.tenant === boundary.tenant &&
    fact.agentRef === boundary.agentRef &&
    fact.teamRef === boundary.teamRef &&
    boundary.sessionTypes.includes(fact.sessionType) &&
    (boundary.visibility !== "owner" || fact.ownerId === boundary.ownerId)
  );
}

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
