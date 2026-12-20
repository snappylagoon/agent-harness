import { createHash } from "node:crypto";

import { memoryBoundary } from "./MemoryBoundary";
import type { MemoryBoundary } from "./MemoryBoundary";
import { normalStatement } from "@agent-harness/core/MemoryText";
import { newSessionMemory, newSessionMemoryTombstone } from "./records/Memory";
import type { SessionMemory, SessionMemoryTombstone } from "./records/Memory";
import type { ISessionUnitOfWork } from "./repositories/UnitOfWork";
import { memoryVisibility } from "./SettingsLadder";


const NONE = "00000000-0000-0000-0000-000000000000";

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

export async function boundaryOfScope(uow: ISessionUnitOfWork, scope: BoundaryScope): Promise<MemoryBoundary | null> {
  const { tenant, agentRef, sessionType, ownerId } = scope;
  if (tenant === null || sessionType === null || agentRef === null || ownerId === null) {
    return null;
  }
  const layer = await uow.sessionTypes.latestSettings(sessionType);
  if (layer === null) {
    return null;
  }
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

export async function boundaryOfSession(uow: ISessionUnitOfWork, fact: SessionMemory): Promise<MemoryBoundary | null> {
  return boundaryOfScope(uow, {
    tenant: fact.tenant,
    agentRef: fact.agentRef,
    sessionType: fact.sessionType,
    ownerId: fact.ownerId,
    teamRef: fact.teamRef,
  });
}
